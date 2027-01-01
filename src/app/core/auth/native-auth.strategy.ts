import { Injectable, InjectionToken, Signal, computed, inject, signal } from '@angular/core';
import { KeychainAccess, SecureStorage } from '@aparajita/capacitor-secure-storage';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { ENVIRONMENT } from '@alexander-shamray/blueprint-core';
import { AuthService, CurrentUser, RealmSessionNotEnded } from './auth.service';
import { decodeUser, tokenEndsAt } from './current-user';

/**
 * The one key this strategy writes. Shared, because a sign-out that removed a
 * differently spelt key would silently leave the credential behind.
 */
export const REFRESH_TOKEN_KEY = 'blueprint.refresh';

/**
 * A port, so a test runs with no device. It leaves out what the strategy must
 * not reach for: `keys()` and `clear()` act on more than its one entry, and
 * `setSynchronize()` would send the refresh token to iCloud.
 */
export interface SecureStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface SystemBrowser {
  open(options: { url: string }): Promise<void>;
  close(): Promise<void>;
  /**
   * Fires when the user dismisses the browser. A sign-in backed out of that
   * way produces no callback, so without this its promise never settles.
   */
  onFinished(handler: () => void): Promise<void>;
}

export interface UrlOpenEvents {
  onUrlOpen(handler: (url: string) => void): Promise<void>;
}

/** The app coming back to the foreground, where a suspended web view's timers have not run. */
export interface AppActiveEvents {
  onActive(handler: () => void): Promise<void>;
}

export const SECURE_STORAGE = new InjectionToken<SecureStore>('SECURE_STORAGE', {
  factory: (): SecureStore => adaptSecureStorage(SecureStorage),
});

/** The three members of `@aparajita/capacitor-secure-storage` the adapter drives. */
export interface SecureStoragePlugin {
  getItem(key: string): Promise<string | null>;
  set(key: string, data: string, convertDate: boolean, sync: boolean, access: KeychainAccess): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * The plugin's default Keychain access lets an encrypted backup carry the session to another device, so every write
 * names one that stays on this device. `set` rather than `setItem` under a changed default, because its JSON form
 * marks the entries already moved (client-architecture.md §15).
 */
export function adaptSecureStorage(plugin: SecureStoragePlugin): SecureStore {
  const write = (key: string, value: string): Promise<void> =>
    plugin.set(key, value, false, false, KeychainAccess.whenUnlockedThisDeviceOnly);

  return {
    get: async (key) => {
      // `getItem`, because `get` throws on an entry that is not JSON, which is
      // what an entry under the default access is.
      const raw = await plugin.getItem(key);
      if (!raw) return raw;
      const value = parseJsonString(raw);
      if (value !== null) return value;

      try {
        await write(key, raw);
      } catch {
        // The token read is still good, so the read does not fail. On iOS the
        // write deletes before it adds, so a failed one can lose the entry, and
        // a renewal that then finds none asks for a sign-in.
      }
      return raw;
    },
    set: write,
    remove: (key) => plugin.removeItem(key),
  };
}

/** The string `raw` encodes, or null where it is not a JSON string. */
function parseJsonString(raw: string): string | null {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

export const SYSTEM_BROWSER = new InjectionToken<SystemBrowser>('SYSTEM_BROWSER', {
  factory: (): SystemBrowser => adaptBrowser(Browser, Capacitor.getPlatform(), inject(URL_OPEN_EVENTS)),
});

/** The three members of `@capacitor/browser` the adapter drives. */
export interface BrowserPlugin {
  open(options: { url: string }): Promise<void>;
  close(): Promise<void>;
  addListener(eventName: 'browserFinished', handler: () => void): Promise<unknown>;
}

/**
 * How long an Android `close()` waits for the `browserFinished` of the tab it
 * closes. A later event is forwarded as a dismissal like any other.
 */
export const CLOSE_EVENT_BOUND_MS = 3_000;

/**
 * On Android a closed tab's `browserFinished` can arrive after `close()` has
 * resolved, and would dismiss the sign-in opened next. So a close waits for
 * that event, bounded, and consumes it (client-architecture.md §15).
 */
export function adaptBrowser(
  plugin: BrowserPlugin,
  platform: string,
  urlOpen: UrlOpenEvents,
  boundMs = CLOSE_EVENT_BOUND_MS,
): SystemBrowser {
  let forward: (() => void) | null = null;
  // A tab opened through this adapter that nothing has shown to be gone.
  let showing = false;
  // Set while a close waits for its own event; the event resolves it instead
  // of being forwarded.
  let absorb: (() => void) | null = null;

  return {
    open: async (options) => {
      await plugin.open(options);
      showing = true;
    },
    close: async () => {
      // iOS sends no event for a programmatic close, so waiting there would
      // spend the whole bound on every one.
      if (platform !== 'android' || !forward || !showing) return plugin.close();

      let timer: ReturnType<typeof setTimeout> | undefined;
      const consumed = new Promise<void>((resolve) => (absorb = resolve));
      const bound = new Promise<void>((resolve) => (timer = setTimeout(resolve, boundMs)));
      try {
        await plugin.close();
        await Promise.race([consumed, bound]);
      } finally {
        clearTimeout(timer);
        absorb = null;
      }
    },
    onFinished: async (handler) => {
      forward = handler;
      // The intent that brings the return clears the tab from above the app, and
      // no event follows: a close waiting for one would spend the whole bound.
      // The strategy hears the return first, so its close may have begun.
      await urlOpen.onUrlOpen(() => {
        showing = false;
        absorb?.();
      });
      await plugin.addListener('browserFinished', () => {
        showing = false;
        if (absorb) {
          absorb();
          absorb = null;
          return;
        }
        forward?.();
      });
    },
  };
}

export const URL_OPEN_EVENTS = new InjectionToken<UrlOpenEvents>('URL_OPEN_EVENTS', {
  factory: (): UrlOpenEvents => ({
    onUrlOpen: async (handler) => {
      await App.addListener('appUrlOpen', (event) => handler(event.url));
    },
  }),
});

export const APP_ACTIVE_EVENTS = new InjectionToken<AppActiveEvents>('APP_ACTIVE_EVENTS', {
  factory: (): AppActiveEvents => ({
    onActive: async (handler) => {
      await App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) handler();
      });
    },
  }),
});

interface TokenResponse {
  readonly access_token?: string;
  readonly refresh_token?: string;
}

/**
 * The two failures call for opposite handling: a refused refresh token is dead
 * and no retry revives it, while an unreachable realm says nothing about the
 * token (client-architecture.md §12).
 */
type PostResult =
  | { readonly outcome: 'ok'; readonly body: TokenResponse }
  | { readonly outcome: 'refused' }
  | { readonly outcome: 'unreachable' };

/**
 * The native strategy of spec §4.2. The system browser, never a web view, keeps
 * what the user types out of this app's reach. The refresh token mints access
 * tokens, so it is kept in secure storage and not in Preferences with the cart.
 */
@Injectable()
export class NativeAuthStrategy extends AuthService {
  readonly sessionEndsOnReload = false;

  private readonly auth = inject(ENVIRONMENT).auth;
  private readonly secure = inject(SECURE_STORAGE);
  private readonly browser = inject(SYSTEM_BROWSER);
  private readonly urlOpen = inject(URL_OPEN_EVENTS);
  private readonly appActive = inject(APP_ACTIVE_EVENTS);

  private readonly token = signal<string | null>(null);
  private readonly currentUser = computed<CurrentUser | null>(() => {
    const raw = this.token();
    return raw ? decodeUser(raw) : null;
  });

  /**
   * The sign-in in flight. It outlives its turn in the queue, which cannot be
   * held while the user is at the login page, so a step that resumes after a
   * gap checks `this.pending === flow` before it acts.
   */
  private pending: Flow | null = null;

  /**
   * The tail of the queue that runs opening a sign-in, redemption, renewal and
   * sign-out one at a time, so that none of them changes what another has read
   * before an `await` (client-architecture.md §15).
   */
  private lifecycle: Promise<unknown> = Promise.resolve();

  private renewalTimer: ReturnType<typeof setTimeout> | null = null;

  /** When the held token ends by this device's clock; null when it does not say. */
  private endsAt: number | null = null;

  /** When the held token's renewal falls due by the wall clock, which runs on while a suspended timer does not. */
  private renewalDueAt: number | null = null;

  /**
   * Whether secure storage holds a refresh token, as last read or written.
   * Signed out with one held, the account page offers to forget it, since a
   * retry restores its owner unasked (client-architecture.md §12).
   */
  private readonly held = signal(false);
  private readonly heldView = this.held.asReadonly();

  /** The fraction of a token's life at which it is renewed (spec §4.2). */
  private static readonly RENEW_AT = 0.75;

  /**
   * How long one request to Keycloak may hold the queue. Without a bound, a
   * network that neither answers nor refuses would leave every sign-out behind
   * it waiting for the life of the app.
   */
  private static readonly REQUEST_TIMEOUT_MS = 15_000;

  /**
   * The backoff for an unreachable realm when no live token is left to time a
   * retry by, as at launch (client-architecture.md §12). It doubles from one
   * request's own bound to the ceiling.
   */
  private static readonly RETRY_FIRST_MS = NativeAuthStrategy.REQUEST_TIMEOUT_MS;
  private static readonly RETRY_CEILING_MS = 15 * 60_000;
  private retryDelayMs = 0;

  async initialize(): Promise<void> {
    try {
      // Registered before the stored credential is read, so a callback that
      // arrives while the restore is still in flight is not dropped.
      await this.urlOpen.onUrlOpen((url) => void this.handleCallback(url));
      // Only a flow whose browser is showing can be dismissed. While one is
      // redeeming, the event can be this strategy's own close; while one is
      // still opening, it is the close of the flow before it. Once the next
      // flow is open the stage cannot tell its dismissal from the old tab's
      // late event, which is why `adaptBrowser` absorbs that inside the close.
      await this.browser.onFinished(() => {
        if (this.pending?.stage === 'open') this.abandonPendingSignIn();
      });

      await this.appActive.onActive(() => this.renewIfDue());

      // Queued, because the read may write the entry back, and must not put it
      // over a token rotated or removed meanwhile.
      const stored = await this.serialize(() => this.secure.get(REFRESH_TOKEN_KEY));
      if (stored) {
        this.held.set(true);
        await this.renewNow();
      }
    } catch {
      // A rejected initializer aborts bootstrap and the whole application
      // renders blank, so an unreadable store leaves the user signed out on a
      // working catalogue instead (client-architecture.md §12).
    }
  }

  /**
   * Resolves when the user has signed in, not when the browser opens: callers
   * replay a refused command on it. A failed exchange, a dismissal or a
   * sign-out has to reject it, or its callers wait for the life of the app.
   */
  async signIn(): Promise<void> {
    // A second flow would open a second browser and replace the verifier the
    // first is waiting to redeem, so both callers settle on one outcome.
    if (this.pending) return this.pending.promise;

    // Claimed synchronously, so the guard above holds from the first call, and
    // the caller holds the promise before anything can reject it.
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const flow: Flow = {
      promise,
      resolve,
      reject,
      verifier: randomUrlSafe(32),
      state: randomUrlSafe(16),
      stage: 'opening',
    };
    this.pending = flow;
    const tokenAtCall = this.token();

    void this.serialize(async () => {
      try {
        const challenge = await s256(flow.verifier);
        // Abandoned while it waited its turn or its digest. Opening it would
        // put a dead flow's login page over whatever comes after it.
        if (this.pending !== flow) return;
        // Signed in at the call, so the caller's token was refused: expired over
        // a suspension, most likely, with a stored credential that still renews.
        if (tokenAtCall !== null && this.token() === tokenAtCall) {
          await this.renewOrEnd().catch(() => undefined);
          if (this.pending !== flow) return;
        }
        // A renewal of the session at the call, made above or adopted while this
        // waited its turn, is the sign-in asked for. Opening the login page over it would
        // fail the caller on a dismissal, or overwrite the token it holds.
        const now = this.token();
        if (now !== null && now !== tokenAtCall && sameSubject(now, tokenAtCall)) {
          this.release(flow);
          resolve();
          return;
        }
        // Begun signed out, a session that a retry restored meanwhile belongs
        // to whoever used the device last, not to who pressed Sign in. Set it
        // aside and ask; the retry resumes if the page is dismissed
        // (client-architecture.md §12).
        if (now !== null && now !== tokenAtCall) {
          this.endInMemory();
          this.scheduleRetry();
        }

        const params = new URLSearchParams({
          client_id: this.auth.nativeClientId,
          response_type: 'code',
          redirect_uri: this.auth.nativeRedirectUri,
          scope: this.auth.scope,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state: flow.state,
          // The system browser's cookies are the device's, so a realm session
          // found there may be somebody else's. Without a prompt Keycloak
          // answers with it, and whoever tapped Sign in is signed in as its
          // owner (client-architecture.md §12).
          prompt: 'login',
        });
        await this.browser.open({ url: `${endpoint(this.auth.issuer, 'auth')}?${params}` });
        if (flow.stage === 'opening') flow.stage = 'open';
      } catch (failure) {
        // No browser opened, so no callback and no dismissal event will come.
        // Unsettled, every caller that joined would wait for the life of the
        // app.
        this.release(flow);
        reject(failure);
      }
    });

    return promise;
  }

  /**
   * The return leg, delivered by @capacitor/app's `appUrlOpen` — which fires
   * because AndroidManifest.xml and Info.plist claim the `blueprint` scheme.
   */
  async handleCallback(url: string): Promise<void> {
    const flow = this.pending;
    const params = new URL(url).searchParams;

    // Not this flow's callback, or its callback a second time. The flow stays
    // in place: clearing it would let anyone able to fire an intent at this
    // app cancel a sign-in in progress with one wrong `state`.
    if (!flow || flow.stage === 'redeeming' || params.get('state') !== flow.state) return;

    // Marked, not cleared: the flow keeps its slot until its caller settles, or
    // a `signIn` during the exchange would start a second flow.
    flow.stage = 'redeeming';
    return this.serialize(() => this.redeem(flow, params));
  }

  /**
   * Renews from the stored refresh token: when a renewal falls due, and from
   * `initialize`, to turn the stored credential back into a session at launch.
   */
  async renewNow(): Promise<void> {
    return this.serialize(() => this.renewOrEnd());
  }

  async signOut(): Promise<void> {
    // Both at the moment of asking, not at this call's turn in the queue. The
    // timer stops so that no renewal queues behind the sign-out. A sign-in
    // begun before it must not sign the user back in after it, and the
    // sign-in's caller hears so without waiting for the queue.
    this.clearRenewal();
    this.abandonPendingSignIn('Sign-in was abandoned by a sign-out.');

    return this.serialize(async () => {
      // An abandoned sign-in's login page is still in front of the app. With
      // no browser open this is harmless.
      await this.closeBrowserQuietly();

      let stored: string | null = null;
      let realmUnreached = false;
      try {
        stored = await this.secure.get(REFRESH_TOKEN_KEY);
      } catch {
        // There is nothing to revoke with, so carry on and clear locally.
        // Rejecting here would leave the user signed in because the Keychain
        // was briefly busy.
      }

      if (stored) {
        // Before clearing, which would leave a live session at the realm and
        // nothing on the device to end it with. The logout endpoint, not the
        // revocation endpoint: revoking the refresh token leaves the realm's
        // SSO session alive in the system browser (client-architecture.md §12).
        const ended = await this.post(
          endpoint(this.auth.issuer, 'logout'),
          new URLSearchParams({
            client_id: this.auth.nativeClientId,
            refresh_token: stored,
          }),
        );

        // The device is cleared whatever the realm answers: a credential kept
        // for a retry is there for whoever picks the device up. A refusal is no
        // proof that the token is dead, so revoke at least that. An unreachable
        // realm is not asked twice, which would hold the queue for a second
        // timeout; the caller hears of it once the device is clear.
        realmUnreached = ended.outcome === 'unreachable';
        if (ended.outcome === 'refused') {
          await this.post(
            endpoint(this.auth.issuer, 'revoke'),
            new URLSearchParams({
              client_id: this.auth.nativeClientId,
              token: stored,
              token_type_hint: 'refresh_token',
            }),
          );
        }
      }

      await this.abandonSession();
      if (realmUnreached) throw new RealmSessionNotEnded();
    });
  }

  accessToken(): string | null {
    return this.token();
  }

  user(): Signal<CurrentUser | null> {
    return this.currentUser;
  }

  storedSession(): Signal<boolean> {
    return this.heldView;
  }

  hasPermission(name: string): boolean {
    return this.currentUser()?.permissions.includes(name) ?? false;
  }

  /** The pending flow's `state`, for a test to build a matching callback from. */
  pendingState(): string | null {
    return this.pending?.state ?? null;
  }

  /**
   * Runs one operation once every earlier one has settled, whichever way. An
   * operation that awaits another queued one waits for itself, which is why
   * `retryStored` calls `renew` and not `renewNow`.
   */
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.lifecycle.then(operation, operation);
    this.lifecycle = run.catch(() => undefined);
    return run;
  }

  /** `handleCallback`'s turn in the queue. Every path must leave `flow` settled. */
  private async redeem(flow: Flow, params: URLSearchParams): Promise<void> {
    // A sign-out abandoned it while this waited, and rejected its caller.
    if (this.pending !== flow) return;

    const code = params.get('code');
    if (!code) {
      // A denial or a cancellation at the Keycloak login screen comes back to
      // the same redirect_uri with `error`, the original `state` and no `code`
      // (RFC 6749 §4.1.2.1). Left pending, the flow would keep the tab over the
      // app and allow no clean retry.
      this.release(flow);
      await this.closeBrowserQuietly();
      const reason = params.get('error');
      flow.reject(
        new Error(reason ? `Sign-in failed: ${reason}` : 'The authorization server returned no code and no error.'),
      );
      return;
    }

    const result = await this.post(
      endpoint(this.auth.issuer, 'token'),
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: this.auth.nativeClientId,
        redirect_uri: this.auth.nativeRedirectUri,
        code,
        code_verifier: flow.verifier,
      }),
    );

    // Closed on every outcome: the browser shows a page that has already
    // redirected, and a failed exchange would strand the user on it.
    await this.closeBrowserQuietly();

    // A sign-out during the exchange abandoned the flow. These tokens belong
    // to a session the user has already left, so they are never stored.
    if (this.pending !== flow) return;

    if (result.outcome !== 'ok' || !result.body.access_token) {
      // Reject, so the caller's failure path runs: replaying an order here
      // would send it with no new token and collect the same 401.
      this.release(flow);
      flow.reject(new Error('The authorization code could not be exchanged for a token.'));
      return;
    }

    try {
      await this.adopt(result.body);
    } catch (failure) {
      // `adopt` puts the access token in memory before it writes the refresh
      // token, so a store that refuses the write leaves a half session.
      this.release(flow);
      this.endInMemory();
      flow.reject(failure);
      return;
    }

    // A sign-out crossed the write and has rejected the flow. Its own turn in
    // the queue ends the session that was written; what is left here is the
    // token in memory, which no caller should use.
    if (this.pending !== flow) {
      this.endInMemory();
      return;
    }

    this.release(flow);
    flow.resolve();
  }

  /** `renewNow`'s body, and a signed-in `signIn`'s first attempt. Call it only from inside a queued operation. */
  private async renewOrEnd(): Promise<void> {
    try {
      await this.renew();
    } catch (failure) {
      // A store that refuses the read or the rotated token's write leaves a
      // token in memory that nothing will renew, and the callers inside the app
      // swallow this. End the in-memory session before reporting.
      this.endInMemory();
      throw failure;
    }
  }

  private async renew(): Promise<void> {
    const stored = await this.secure.get(REFRESH_TOKEN_KEY);
    if (!stored) {
      await this.abandonSession();
      return;
    }

    const result = await this.post(
      endpoint(this.auth.issuer, 'token'),
      new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.auth.nativeClientId,
        refresh_token: stored,
      }),
    );

    if (result.outcome === 'ok' && result.body.access_token) {
      await this.adopt(result.body);
      return;
    }

    if (result.outcome === 'refused') {
      // Under rotation there is no second chance: the token was already
      // redeemed or the realm retired it, and a retry would present the same
      // dead string. Drop it and require an interactive sign-in.
      await this.abandonSession();
      return;
    }

    // Unreachable, not refused, so neither credential is known to be bad, and
    // ending the session would force a login the realm never asked for
    // (client-architecture.md §12). While the access token lives, keep both:
    // `scheduleRenewal` retries at 75% of whatever life remains.
    if (this.lifeLeftMs() > 0) {
      this.scheduleRenewal();
      return;
    }

    // No life left to time a retry by: at launch nothing is in memory, and
    // later the token may have expired while the realm was away. Sign out in
    // memory, and try the stored credential again on a backoff.
    this.endInMemory();
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    this.retryDelayMs = this.retryDelayMs
      ? Math.min(this.retryDelayMs * 2, NativeAuthStrategy.RETRY_CEILING_MS)
      : NativeAuthStrategy.RETRY_FIRST_MS;
    this.renewalTimer = setTimeout(() => void this.retryStored(), this.retryDelayMs);
  }

  /**
   * Leaves an interactive sign-in alone: redeeming beneath it would sign the
   * user in with the login page still over the app, and the sign-in's own
   * outcome would then overwrite or contradict this one.
   */
  private retryStored(): Promise<void> {
    return this.serialize(async () => {
      if (this.pending) {
        this.scheduleRetry();
        return;
      }
      try {
        await this.renew();
      } catch {
        // `renewNow`'s catch, without its rethrow: nothing awaits a timer, so
        // a rejection here would be unhandled.
        this.endInMemory();
      }
    });
  }

  /**
   * Takes a token set into the session. Call it only from inside a queued
   * operation, so that no sign-out clears storage between its steps.
   */
  private async adopt(tokens: TokenResponse): Promise<void> {
    const token = tokens.access_token ?? null;
    this.token.set(token);
    this.endsAt = token === null ? null : tokenEndsAt(token, Date.now());
    this.retryDelayMs = 0;

    // The realm rotates (`revokeRefreshToken`, with `refreshTokenMaxReuse: 0`):
    // the token just redeemed is dead, and keeping it would break the next
    // renewal. This realm is not expected to omit the new one; if it does, the
    // stored credential is kept rather than overwritten with nothing.
    if (tokens.refresh_token) {
      await this.secure.set(REFRESH_TOKEN_KEY, tokens.refresh_token);
      this.held.set(true);
    }

    this.scheduleRenewal();
  }

  /** Clears `pending`, unless another flow has taken the slot. */
  private release(flow: Flow): void {
    if (this.pending === flow) this.pending = null;
  }

  /**
   * Never rejects: every caller is part-way through settling a flow or ending
   * a session, and a rejection from here would skip the rest of it.
   */
  private async closeBrowserQuietly(): Promise<void> {
    try {
      await this.browser.close();
    } catch {
      // The tab stays up. Nothing downstream depends on it having gone.
    }
  }

  /**
   * Settles a flow that a dismissal or a sign-out has ended. A rejection,
   * because a caller's success path means "signed in" and nobody is.
   */
  private abandonPendingSignIn(reason = 'Sign-in was dismissed before it completed.'): void {
    const flow = this.pending;
    if (!flow) return;
    this.pending = null;
    flow.reject(new Error(reason));
  }

  /**
   * Ends the session in memory and in storage. It throws if the stored
   * credential survives, because `initialize` may restore it at the next
   * launch and the sign-out must not be reported as complete.
   */
  private async abandonSession(): Promise<void> {
    this.endInMemory();

    try {
      await this.secure.remove(REFRESH_TOKEN_KEY);
      this.held.set(false);
      return;
    } catch (removeFailure) {
      // A store that refuses a delete may still accept an overwrite, and every
      // reader here takes an empty value for no credential.
      try {
        await this.secure.set(REFRESH_TOKEN_KEY, '');
      } catch {
        throw removeFailure;
      }
      this.held.set(false);
    }
  }

  private endInMemory(): void {
    this.clearRenewal();
    this.token.set(null);
  }

  private scheduleRenewal(): void {
    this.clearRenewal();

    const lifeLeftMs = this.lifeLeftMs();
    if (lifeLeftMs <= 0) return;

    const delayMs = lifeLeftMs * NativeAuthStrategy.RENEW_AT;
    this.renewalDueAt = Date.now() + delayMs;
    this.renewalTimer = setTimeout(() => this.renewDue(), delayMs);
  }

  private lifeLeftMs(): number {
    return this.token() === null || this.endsAt === null ? 0 : this.endsAt - Date.now();
  }

  /**
   * The app came back: a timer that was suspended with it may be minutes late.
   * Under an interactive sign-in the timer is left to it, since coming back is
   * also how the user returns from the login page.
   */
  private renewIfDue(): void {
    if (this.pending || this.renewalDueAt === null || Date.now() < this.renewalDueAt) return;
    this.renewDue();
  }

  private renewDue(): void {
    // Whichever of the timer and the return comes first cancels the other, or
    // the credential would be redeemed twice.
    this.clearRenewal();
    // Nothing awaits this call, so a rejection, such as a locked Keychain's,
    // would be unhandled. `renewNow` has already ended the in-memory session,
    // and the next protected action prompts an interactive sign-in.
    void this.renewNow().catch(() => undefined);
  }

  private clearRenewal(): void {
    if (this.renewalTimer !== null) clearTimeout(this.renewalTimer);
    this.renewalTimer = null;
    this.renewalDueAt = null;
  }

  private async post(url: string, body: URLSearchParams): Promise<PostResult> {
    // The bound covers the body as well as the headers: `fetch` resolves once
    // the headers arrive, and a server that then stalls the body would hold
    // the queue from inside `response.json()` instead.
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), NativeAuthStrategy.REQUEST_TIMEOUT_MS);
    try {
      return await this.send(url, body, abort.signal);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async send(url: string, body: URLSearchParams, signal: AbortSignal): Promise<PostResult> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal,
      });
    } catch {
      return { outcome: 'unreachable' };
    }

    if (!response.ok) {
      // A 5xx or a 429 is the identity provider having a bad minute, not a
      // verdict on the grant. `renew` deletes the refresh token on a refusal,
      // so counting these as one would force an interactive sign-in.
      const retryable = response.status >= 500 || response.status === 429;
      return { outcome: retryable ? 'unreachable' : 'refused' };
    }

    try {
      return { outcome: 'ok', body: (await response.json()) as TokenResponse };
    } catch {
      // A body abandoned at the bound is not an answer, so it is not read as
      // the empty one below.
      if (signal.aborted) return { outcome: 'unreachable' };
      // A success with no JSON is how the logout and revocation endpoints
      // answer, and not a failure. A caller that wants tokens checks
      // `body.access_token` before it adopts anything.
      return { outcome: 'ok', body: {} };
    }
  }
}

/**
 * A sign-in from `signIn` until it settles. One object, because its parts move
 * together: a second verifier minted under a promise that waits on the first
 * would leave the first one's code impossible to redeem.
 */
interface Flow {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
  readonly verifier: string;
  readonly state: string;
  /**
   * `opening` until its browser shows, `open` while the user is at the login
   * screen and the only stage a dismissal can end, `redeeming` once its
   * callback has arrived and the code is spent.
   */
  stage: 'opening' | 'open' | 'redeeming';
}

/** Whether both tokens name one subject; a missing or unreadable one names nobody. */
function sameSubject(one: string | null, other: string | null): boolean {
  const subject = one === null ? '' : (decodeUser(one)?.subject ?? '');
  return subject !== '' && subject === (other === null ? '' : decodeUser(other)?.subject);
}

/**
 * Keycloak fixes these paths, so they are built from the issuer rather than
 * discovered: discovery would put one more request between a stored credential
 * and a restored session at launch.
 */
function endpoint(issuer: string, name: 'auth' | 'token' | 'logout' | 'revoke'): string {
  return `${issuer}/protocol/openid-connect/${name}`;
}

/**
 * `crypto.subtle` exists only in a secure context, which the origin the bundle
 * is served from is on both platforms (client-architecture.md §15).
 */
async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function randomUrlSafe(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64Url(buffer);
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
