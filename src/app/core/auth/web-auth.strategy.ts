import { DestroyRef, Injectable, Signal, computed, inject, signal } from '@angular/core';
import { AuthConfig, OAuthErrorEvent, OAuthService, OAuthStorage } from 'angular-oauth2-oidc';
import { ENVIRONMENT } from '@alexander-shamray/blueprint-core';
import { AuthService, CurrentUser } from './auth.service';
import { decodeUser, tokenEndsAt } from './current-user';

/**
 * What the library reads back after the redirect to Keycloak has destroyed the
 * heap. An allowlist, so that a key a later version adds stays in memory rather
 * than reaching web storage unreviewed (client-architecture.md §2).
 */
export const TRANSIENT_STORAGE_KEYS: ReadonlySet<string> = new Set(['PKCE_verifier', 'nonce', 'requested_route']);

/**
 * Keeps the transient keys in `sessionStorage` and every token in memory. The
 * library's own `MemoryStorage` loses the PKCE verifier to the sign-in redirect,
 * and Keycloak refuses the code exchange without it (client-architecture.md §2).
 */
export class HybridOAuthStorage implements OAuthStorage {
  private readonly memory = new Map<string, string>();

  getItem(key: string): string | null {
    if (TRANSIENT_STORAGE_KEYS.has(key)) return sessionStorage.getItem(key);
    return this.memory.get(key) ?? null;
  }

  setItem(key: string, data: string): void {
    if (TRANSIENT_STORAGE_KEYS.has(key)) {
      sessionStorage.setItem(key, data);
      return;
    }
    this.memory.set(key, data);
  }

  removeItem(key: string): void {
    if (TRANSIENT_STORAGE_KEYS.has(key)) {
      sessionStorage.removeItem(key);
      return;
    }
    this.memory.delete(key);
  }
}

/** Between this origin's tabs. Its one message carries nothing: that it came is what it says. */
export const SIGN_OUT_CHANNEL = 'blueprint.sign-out';

function dropForeignMessage(event: MessageEvent): void {
  if (event.origin !== location.origin) event.stopImmediatePropagation();
}

/**
 * The browser half of spec §4.1. The realm issues `web-app` no refresh token, so
 * tokens live in memory, a reload signs the user out, and renewal is a silent
 * code flow in a hidden iframe (client-architecture.md §2).
 */
@Injectable()
export class WebAuthStrategy extends AuthService {
  readonly sessionEndsOnReload = true;
  private static readonly nothingStored = signal(false).asReadonly();

  private readonly environment = inject(ENVIRONMENT);
  private readonly oauth = inject(OAuthService);
  private readonly token = signal<string | null>(null);
  private readonly currentUser = computed<CurrentUser | null>(() => {
    const raw = this.token();
    return raw ? decodeUser(raw) : null;
  });

  private renewalTimer: ReturnType<typeof setTimeout> | null = null;

  /** When the held token ends by this device's clock; null when it does not say. */
  private endsAt: number | null = null;

  /** When the renewal falls due by the wall clock, which runs on while a sleeping machine's timer may not. */
  private renewalDueAt: number | null = null;

  /** The silent renewal in flight, which every caller joins: a second would replace its nonce and verifier. */
  private renewing: Promise<void> | null = null;

  private readonly signOuts = new BroadcastChannel(SIGN_OUT_CHANNEL);

  /** Startup found no authorization endpoint, so `signIn()` has to load discovery first. */
  private discoveryFailed = false;

  /** Fraction of the token's life at which the silent renewal fires (spec §4.1). */
  private static readonly RENEW_AT = 0.75;

  constructor() {
    super();
    // The library's own listener takes a renewal's answer from any origin, so a page
    // that opened this one could post `login_required` and end the session. Capturing,
    // and here before any renewal, this one runs first (client-architecture.md §2).
    window.addEventListener('message', dropForeignMessage, { capture: true });
    const onReturn = () => {
      if (document.visibilityState === 'visible') this.renewIfDue();
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onReturn);
    // Another tab ended the realm's session, which this one's token would outlive.
    this.signOuts.onmessage = () => this.dropSession();
    inject(DestroyRef).onDestroy(() => {
      this.signOuts.close();
      window.removeEventListener('message', dropForeignMessage, { capture: true });
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onReturn);
    });
  }

  async initialize(): Promise<void> {
    const config: AuthConfig = {
      issuer: this.environment.auth.issuer,
      clientId: this.environment.auth.webClientId,
      redirectUri: this.environment.auth.redirectUri,
      silentRefreshRedirectUri: `${this.environment.auth.redirectUri}silent-refresh.html`,
      responseType: 'code',
      scope: this.environment.auth.scope,
      requireHttps: this.environment.production,
      showDebugInformation: !this.environment.production,
      // `renew()` does not depend on this. It keeps the library's own automatic
      // refresh, should anything turn that on, off the refresh_token grant,
      // which this client has no token for.
      useSilentRefresh: true,
      // The realm requires PKCE S256 of `web-app`.
      disablePKCE: false,
    };

    this.oauth.configure(config);
    this.oauth.setStorage(new HybridOAuthStorage());

    try {
      await this.oauth.loadDiscoveryDocumentAndTryLogin();
    } catch {
      // A rejected app initialiser aborts bootstrap, and the anonymous catalogue
      // goes blank with it, so this resolves signed out (client-architecture.md
      // §12). The library sets `discoveryDocumentLoaded` once it knows the
      // authorization endpoint, without which `signIn()` has nowhere to go.
      const discoverySucceeded = this.oauth.discoveryDocumentLoaded;
      this.discoveryFailed = !discoverySucceeded;

      if (discoverySucceeded) {
        // The library stores the access token before it validates the ID token,
        // so a login that fails there leaves one this class never adopted.
        // `true` clears the library's storage without navigating to Keycloak.
        this.oauth.logOut(true);
      }
      return;
    }

    const token = this.oauth.getAccessToken();
    if (token) this.adopt(token);
  }

  async signIn(): Promise<void> {
    if (this.discoveryFailed) {
      // With no authorization endpoint `initCodeFlow()` only subscribes to an
      // event that nothing would fire, so Sign in would silently do nothing
      // (client-architecture.md §12). A second failure is left to reject: the
      // caller has a banner to show it in, and this class does not.
      await this.oauth.loadDiscoveryDocument();
      this.discoveryFailed = false;
    }

    const refused = this.token();
    if (refused !== null) {
      // The redirect loses whatever the page holds, so a session the realm still
      // knows is renewed in place and the caller sends again.
      await this.renew();
      const renewed = this.token();
      if (renewed !== null && renewed !== refused) return;
      this.endInMemory();
    }

    // Without a prompt Keycloak answers from its cookie, and whoever pressed Sign in
    // is signed in as the browser's last customer (client-architecture.md §12). On
    // this call alone: the silent renewal needs its own `prompt=none`.
    this.oauth.initCodeFlow('', { prompt: 'login' });
  }

  async signOut(): Promise<void> {
    this.endInMemory();
    this.signOuts.postMessage(null);
    // Ends the Keycloak session too. With only the local one ended, the next
    // sign-in succeeds without a prompt, as if the sign-out had not worked.
    this.oauth.logOut();
  }

  accessToken(): string | null {
    return this.token();
  }

  override renewal(): Promise<void> | null {
    this.renewIfDue();
    // A token with life left goes out as it is, while its renewal runs beside it.
    return this.lifeLeftMs() > 0 ? null : this.renewing;
  }

  user(): Signal<CurrentUser | null> {
    return this.currentUser;
  }

  /** Always false: the realm issues the web no refresh token, and nothing is stored (spec §5.6). */
  storedSession(): Signal<boolean> {
    return WebAuthStrategy.nothingStored;
  }

  hasPermission(name: string): boolean {
    return this.currentUser()?.permissions.includes(name) ?? false;
  }

  private adopt(token: string): void {
    this.token.set(token);
    this.endsAt = tokenEndsAt(token, Date.now());
    this.scheduleRenewal();
    // The library clears the verifier and the nonce only on `logOut()`, so a
    // spent pair would otherwise sit in `sessionStorage` until sign-out.
    for (const key of TRANSIENT_STORAGE_KEYS) sessionStorage.removeItem(key);
  }

  private scheduleRenewal(): void {
    this.clearRenewal();

    const lifeLeftMs = this.lifeLeftMs();
    if (lifeLeftMs <= 0) return;

    const delayMs = lifeLeftMs * WebAuthStrategy.RENEW_AT;
    this.renewalDueAt = Date.now() + delayMs;
    this.renewalTimer = setTimeout(() => this.renewOnline(), delayMs);
  }

  private renewIfDue(): void {
    if (this.renewalDueAt !== null && Date.now() >= this.renewalDueAt) this.renewOnline();
  }

  /** Offline, a renewal could only time out and end the session, so it stays due until the network returns. */
  private renewOnline(): void {
    if (navigator.onLine) void this.renew();
  }

  private lifeLeftMs(): number {
    return this.token() === null || this.endsAt === null ? 0 : this.endsAt - Date.now();
  }

  private renew(): Promise<void> {
    this.clearRenewal();
    this.renewing ??= this.renewSilently().finally(() => (this.renewing = null));
    return this.renewing;
  }

  private async renewSilently(): Promise<void> {
    try {
      // Not `refreshToken()`, which needs a refresh token this realm never
      // issues the web. The library documents `silentRefresh()` as being for
      // the implicit flow, but with `responseType: 'code'` it runs the code
      // flow, PKCE included.
      await this.oauth.silentRefresh();
      const token = this.oauth.getAccessToken();
      // The realm's session may be somebody else's by now, signed in from another
      // tab, and a request waiting on this renewal would go out as theirs.
      if (token && decodeUser(token)?.subject === this.currentUser()?.subject) this.adopt(token);
      else this.dropSession();
    } catch (failure: unknown) {
      if (WebAuthStrategy.refusedByRealm(failure)) {
        // A retry would be refused as well. With the token dropped, the next
        // protected action prompts an interactive sign-in.
        this.endInMemory();
        return;
      }
      // A timeout or a failed exchange says nothing against the token still in
      // memory, so it is kept while it lasts, and `scheduleRenewal` retries at
      // 75% of the life that remains.
      if (this.lifeLeftMs() > 0) {
        this.scheduleRenewal();
        return;
      }
      this.endInMemory();
    }
  }

  /**
   * The `prompt=none` answers that only an interactive sign-in can resolve
   * (OpenID Connect Core 1.0 §3.1.2.6). `silentRefresh()` rejects with an event
   * whose `reason` holds Keycloak's answer in `params`; a timeout has none.
   */
  private static readonly REFUSALS: ReadonlySet<string> = new Set([
    'login_required',
    'interaction_required',
    'consent_required',
    'account_selection_required',
  ]);

  private static refusedByRealm(failure: unknown): boolean {
    if (!(failure instanceof OAuthErrorEvent)) return false;
    const answer = failure.reason instanceof OAuthErrorEvent ? failure.reason : failure;
    const error = (answer.params as { error?: unknown } | null)?.error;
    return typeof error === 'string' && WebAuthStrategy.REFUSALS.has(error);
  }

  /** Ends the session here alone: the library's own copy of the tokens goes too, with no navigation. */
  private dropSession(): void {
    this.endInMemory();
    this.oauth.logOut(true);
  }

  private endInMemory(): void {
    this.clearRenewal();
    this.token.set(null);
  }

  private clearRenewal(): void {
    if (this.renewalTimer !== null) clearTimeout(this.renewalTimer);
    this.renewalTimer = null;
    this.renewalDueAt = null;
  }
}
