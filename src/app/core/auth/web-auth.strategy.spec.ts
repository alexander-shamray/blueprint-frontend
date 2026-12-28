import { TestBed } from '@angular/core/testing';
import { OAuthErrorEvent, OAuthService } from 'angular-oauth2-oidc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HybridOAuthStorage, SIGN_OUT_CHANNEL, TRANSIENT_STORAGE_KEYS, WebAuthStrategy } from './web-auth.strategy';

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`;
}

class FakeOAuth {
  token: string | null = null;
  // As in the library: set once the discovery document is read, never cleared.
  discoveryDocumentLoaded = false;
  silentRefresh = vi.fn(async () => undefined);
  // The real logOut() drops the stored token, so a case can assert its effect
  // and not only the call.
  logOut = vi.fn(() => {
    this.token = null;
  });
  initCodeFlow = vi.fn();
  configure = vi.fn();
  setStorage = vi.fn();
  loadDiscoveryDocument = vi.fn(async () => {
    this.discoveryDocumentLoaded = true;
    return {} as unknown;
  });
  loadDiscoveryDocumentAndTryLogin = vi.fn(async () => {
    this.discoveryDocumentLoaded = true;
    return true;
  });
  getAccessToken = () => this.token;
}

describe('WebAuthStrategy', () => {
  let oauth: FakeOAuth;
  let strategy: WebAuthStrategy;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T00:00:00Z'));
    oauth = new FakeOAuth();

    TestBed.configureTestingModule({
      providers: [WebAuthStrategy, { provide: OAuthService, useValue: oauth }],
    });

    strategy = TestBed.inject(WebAuthStrategy);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    // Drops the strategy's page listeners, which would answer the next case's events.
    TestBed.resetTestingModule();
  });

  const tokenFor = (sub: string, life = 300) => {
    const iat = Math.floor(Date.now() / 1000);
    return jwt({ preferred_username: sub, sub, iat, exp: iat + life });
  };

  /** Signs `a` in, then moves the clock and fires no timer, as over a laptop's sleep. */
  const asleepFor = async (ms: number) => {
    oauth.token = tokenFor('a');
    await strategy.initialize();
    vi.setSystemTime(Date.now() + ms);
  };

  const renewsAs = (sub: string) =>
    oauth.silentRefresh.mockImplementationOnce(async () => {
      oauth.token = tokenFor(sub);
      return undefined;
    });

  it('adopts the token and exposes its claims', async () => {
    oauth.token = jwt({
      preferred_username: 'demo',
      sub: 's',
      permission: ['catalog:write'],
      exp: Math.floor(Date.now() / 1000) + 300,
    });

    await strategy.initialize();

    expect(strategy.user()()?.username).toBe('demo');
    expect(strategy.hasPermission('catalog:write')).toBe(true);
    expect(strategy.hasPermission('orders:write')).toBe(false);
  });

  it('renews at 75% of the token lifetime read from exp, not at a hard-coded interval', async () => {
    oauth.token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });
    await strategy.initialize();

    // 75% of 300s. One tick short, nothing has fired.
    await vi.advanceTimersByTimeAsync(225_000 - 1_000);
    expect(oauth.silentRefresh).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
  });

  it('renews at 75% of a different token lifetime, proving the fraction is read from exp rather than fixed at 225s', async () => {
    // 75% of 120s is 90s. A hard-coded 225s passes the case above and fails here.
    oauth.token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 120 });
    await strategy.initialize();

    await vi.advanceTimersByTimeAsync(90_000 - 1_000);
    expect(oauth.silentRefresh).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['three minutes slow', 180],
    ['five minutes fast', -300],
  ])("renews at three quarters of the token's own life on a device whose clock is %s", async (_, realmAhead) => {
    const issued = Math.floor(Date.now() / 1000) + realmAhead;
    const token = jwt({ preferred_username: 'demo', sub: 's', iat: issued, exp: issued + 300 });
    oauth.token = token;
    await strategy.initialize();

    await vi.advanceTimersByTimeAsync(225_000 - 1_000);
    expect(oauth.silentRefresh).not.toHaveBeenCalled();

    oauth.silentRefresh.mockRejectedValueOnce(new OAuthErrorEvent('silent_refresh_timeout', {}));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
    // The token has 75s left by its own life, so the failed renewal keeps it.
    expect(strategy.accessToken()).toBe(token);
  });

  it('keeps a message from another origin from the listeners that come after, and passes its own on', () => {
    const heard = vi.fn();
    window.addEventListener('message', heard);
    const post = (origin: string) =>
      window.dispatchEvent(new MessageEvent('message', { data: '#error=login_required', origin }));

    post('https://opener.test');
    expect(heard).not.toHaveBeenCalled();
    post(location.origin);
    expect(heard).toHaveBeenCalledOnce();

    // The guard goes with the strategy, or each test's would outlive it.
    TestBed.resetTestingModule();
    post('https://opener.test');
    expect(heard).toHaveBeenCalledTimes(2);
    window.removeEventListener('message', heard);
  });

  // What silentRefresh() rejects with: the callback's own error event, wrapped.
  const answered = (error: string) =>
    new OAuthErrorEvent('silent_refresh_error', new OAuthErrorEvent('code_error', {}, { error }));

  it('signs the user out when Keycloak answers login_required', async () => {
    oauth.token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });
    await strategy.initialize();

    oauth.silentRefresh.mockRejectedValueOnce(answered('login_required'));
    await vi.advanceTimersByTimeAsync(225_000);

    expect(strategy.accessToken()).toBeNull();
    expect(strategy.user()()).toBeNull();
  });

  it('signs the user out when Keycloak answers interaction_required', async () => {
    oauth.token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });
    await strategy.initialize();

    oauth.silentRefresh.mockRejectedValueOnce(answered('interaction_required'));
    await vi.advanceTimersByTimeAsync(225_000);

    expect(strategy.accessToken()).toBeNull();
  });

  it('keeps a still-valid token through a renewal that timed out, and tries again (#661)', async () => {
    const token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });
    oauth.token = token;
    await strategy.initialize();

    oauth.silentRefresh.mockRejectedValueOnce(new OAuthErrorEvent('silent_refresh_timeout', {}));
    await vi.advanceTimersByTimeAsync(225_000);

    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
    expect(strategy.accessToken()).toBe(token);
    expect(strategy.user()()?.username).toBe('demo');

    // 75% of the 75s left.
    await vi.advanceTimersByTimeAsync(56_250);
    expect(oauth.silentRefresh).toHaveBeenCalledTimes(2);
  });

  it('keeps a still-valid token through a failed code exchange', async () => {
    const token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });
    oauth.token = token;
    await strategy.initialize();

    oauth.silentRefresh.mockRejectedValueOnce(
      new OAuthErrorEvent('silent_refresh_error', new OAuthErrorEvent('token_error', new Error('offline'))),
    );
    await vi.advanceTimersByTimeAsync(225_000);

    expect(strategy.accessToken()).toBe(token);
  });

  it('drops the token once a renewal fails with no life left to keep', async () => {
    oauth.token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });
    await strategy.initialize();

    // The round trip outlives the token: by the time it fails, exp has passed.
    oauth.silentRefresh.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 100_000);
      throw new OAuthErrorEvent('silent_refresh_timeout', {});
    });
    await vi.advanceTimersByTimeAsync(225_000);

    expect(strategy.accessToken()).toBeNull();
  });

  it('renews on becoming visible once the renewal point has passed with the timer not fired', async () => {
    await asleepFor(10 * 60_000);
    renewsAs('a');

    document.dispatchEvent(new Event('visibilitychange'));
    await strategy.renewal();

    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
    expect(strategy.accessToken()).toBe(oauth.token);
    // The late timer went with the renewal that overtook it.
    await vi.advanceTimersByTimeAsync(225_000 - 1_000);
    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
  });

  it('renews nothing on becoming visible before the renewal point', async () => {
    await asleepFor(60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(oauth.silentRefresh).not.toHaveBeenCalled();
  });

  it('keeps the session while offline, and renews when the network returns', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await asleepFor(10 * 60_000);

    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(225_000);
    expect(strategy.renewal()).toBeNull();
    expect(oauth.silentRefresh).not.toHaveBeenCalled();
    expect(strategy.user()()?.subject).toBe('a');

    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
  });

  it('has a request wait for the renewal of an expired token, one renewal for all of them', async () => {
    await asleepFor(10 * 60_000);
    renewsAs('a');

    await Promise.all([strategy.renewal(), strategy.renewal()]);

    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
    expect(strategy.accessToken()).toBe(oauth.token);
    expect(strategy.renewal()).toBeNull();
  });

  it('starts an overdue renewal at a request, which does not wait while its token still lives', async () => {
    await asleepFor(250_000);
    expect(strategy.renewal()).toBeNull();
    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
  });

  it('ends the session when the realm renews it as somebody else', async () => {
    await asleepFor(10 * 60_000);
    renewsAs('b');

    await strategy.renewal();

    expect(strategy.accessToken()).toBeNull();
  });

  it('settles a sign-in by a silent renewal, with no sign-in page, when somebody is signed in', async () => {
    await asleepFor(10 * 60_000);
    renewsAs('a');

    await strategy.signIn();

    expect(strategy.accessToken()).toBe(oauth.token);
    expect(oauth.initCodeFlow).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses the renewal', () => oauth.silentRefresh.mockRejectedValueOnce(answered('login_required'))],
    ['cannot be reached', () => oauth.silentRefresh.mockRejectedValueOnce(new Error('offline'))],
    ['answers for somebody else', () => renewsAs('b')],
  ])('opens the sign-in page, holding no token, when the realm %s', async (_, realm) => {
    oauth.token = tokenFor('a');
    await strategy.initialize();
    realm();

    await strategy.signIn();

    expect(oauth.silentRefresh).toHaveBeenCalledOnce();
    expect(oauth.initCodeFlow).toHaveBeenCalledOnce();
    // `ReplayOnce` sends again for the subject refused, and the page is leaving.
    expect(strategy.user()()).toBeNull();
  });

  it('asks for the password on an interactive sign-in, and leaves the silent renewal its own prompt', async () => {
    await strategy.initialize();
    await strategy.signIn();

    expect(oauth.initCodeFlow).toHaveBeenCalledWith('', { prompt: 'login' });
    expect(oauth.silentRefresh).not.toHaveBeenCalled();
    // `customQueryParams` would reach the renewal's URL too, beside its `prompt=none`.
    expect(oauth.configure).toHaveBeenCalledWith(expect.not.objectContaining({ customQueryParams: expect.anything() }));
  });

  it('ends the Keycloak session on sign-out, not just the local one', async () => {
    await strategy.signOut();
    expect(oauth.logOut).toHaveBeenCalledOnce();
  });

  describe('in another tab', () => {
    const heard = async () => {
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 20));
    };

    it('ends this one’s session too, with no redirect of its own', async () => {
      oauth.token = tokenFor('a');
      await strategy.initialize();
      const otherTab = new BroadcastChannel(SIGN_OUT_CHANNEL);
      otherTab.postMessage(null);
      await heard();
      otherTab.close();

      expect(strategy.user()()).toBeNull();
      expect(strategy.accessToken()).toBeNull();
      expect(oauth.logOut).toHaveBeenCalledExactlyOnceWith(true);
    });

    it('is told of a sign-out here, without the token', async () => {
      const told = vi.fn();
      const otherTab = new BroadcastChannel(SIGN_OUT_CHANNEL);
      otherTab.onmessage = (event) => told(event.data);
      await strategy.signOut();
      await heard();
      otherTab.close();

      expect(told).toHaveBeenCalledExactlyOnceWith(null);
    });
  });

  it('adopts nothing from a renewal that was out when the user signed out', async () => {
    oauth.token = tokenFor('a');
    await strategy.initialize();
    let renewed = (): void => undefined;
    oauth.silentRefresh.mockReturnValueOnce(new Promise((resolve) => (renewed = () => resolve(undefined))));
    await vi.advanceTimersByTimeAsync(225_000);

    await strategy.signOut();
    oauth.token = tokenFor('a');
    renewed();
    await vi.advanceTimersByTimeAsync(0);

    expect(strategy.user()()).toBeNull();
    expect(strategy.accessToken()).toBeNull();
    expect(oauth.token).toBeNull();
  });

  it('says the session ends on reload, because the realm issues no refresh token', () => {
    expect(strategy.sessionEndsOnReload).toBe(true);
  });

  it('resolves rather than rejecting when the identity provider is unreachable, leaving the user signed out', async () => {
    // `provideAuth()` runs this as an app initialiser, and a rejected one
    // aborts bootstrap, the anonymous catalogue included.
    oauth.loadDiscoveryDocumentAndTryLogin.mockRejectedValueOnce(new Error('ERR_CONNECTION_REFUSED'));

    await expect(strategy.initialize()).resolves.toBeUndefined();

    expect(strategy.accessToken()).toBeNull();
    expect(strategy.user()()).toBeNull();
  });

  it('clears a token the library already stored when tryLogin rejects after fetchAndProcessToken wrote it', async () => {
    // The library stores the access token before it validates the ID token,
    // so an invalid ID token rejects with discovery loaded and a token stored.
    // Here and below, the `catch` leaves an initialize() that rejects to the
    // case above, so that this one fails only for what it names.
    oauth.loadDiscoveryDocumentAndTryLogin.mockImplementationOnce(async () => {
      oauth.discoveryDocumentLoaded = true;
      oauth.token = 'stored-by-fetchAndProcessToken-but-never-adopted';
      throw new Error('token_validation_error');
    });

    await strategy.initialize().catch(() => undefined);

    expect(strategy.accessToken()).toBeNull();
    expect(oauth.getAccessToken()).toBeNull();
    expect(oauth.logOut).toHaveBeenCalledWith(true);
  });

  it('retries discovery on signIn() after a failed initialize(), and only then starts the code flow', async () => {
    // The fake records initCodeFlow() even with no discovery document, where the
    // real one would not navigate, so the retry is asserted as well as the call.
    oauth.loadDiscoveryDocumentAndTryLogin.mockRejectedValueOnce(new Error('ERR_CONNECTION_REFUSED'));
    await strategy.initialize().catch(() => undefined);

    await strategy.signIn();

    expect(oauth.loadDiscoveryDocument).toHaveBeenCalledOnce();
    expect(oauth.initCodeFlow).toHaveBeenCalledOnce();
  });

  it('surfaces a second discovery failure from signIn() instead of swallowing it', async () => {
    oauth.loadDiscoveryDocumentAndTryLogin.mockRejectedValueOnce(new Error('ERR_CONNECTION_REFUSED'));
    await strategy.initialize().catch(() => undefined);
    oauth.loadDiscoveryDocument.mockRejectedValueOnce(new Error('ERR_CONNECTION_REFUSED'));

    await expect(strategy.signIn()).rejects.toThrow('ERR_CONNECTION_REFUSED');

    expect(oauth.initCodeFlow).not.toHaveBeenCalled();
  });

  it('does not retry discovery on signIn() when initialize() succeeded, even signed out', async () => {
    await strategy.initialize();

    await strategy.signIn();

    expect(oauth.loadDiscoveryDocument).not.toHaveBeenCalled();
    expect(oauth.initCodeFlow).toHaveBeenCalledOnce();
  });
});

/**
 * Driven directly, because the fake `OAuthService` never calls the storage: a
 * case through `WebAuthStrategy` would pass wherever the keys were written.
 */
describe('HybridOAuthStorage', () => {
  const TOKEN_KEYS = [
    'access_token',
    'refresh_token',
    'id_token',
    'id_token_claims_obj',
    'expires_at',
    'access_token_stored_at',
    'id_token_stored_at',
    'id_token_expires_at',
    'granted_scopes',
    'session_state',
  ];

  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  it('writes exactly the flow-transient keys to sessionStorage and keeps every token key out of it', () => {
    const storage = new HybridOAuthStorage();

    for (const key of TRANSIENT_STORAGE_KEYS) storage.setItem(key, `${key}-value`);
    for (const key of TOKEN_KEYS) storage.setItem(key, `${key}-value`);

    for (const key of TRANSIENT_STORAGE_KEYS) {
      expect(sessionStorage.getItem(key)).toBe(`${key}-value`);
    }
    for (const key of TOKEN_KEYS) {
      expect(sessionStorage.getItem(key)).toBeNull();
      // Still readable — it went to the in-memory branch, not nowhere.
      expect(storage.getItem(key)).toBe(`${key}-value`);
    }
  });

  it('keeps a PKCE verifier across a simulated redirect reload, and drops an access token across the same reload', () => {
    // The sign-in redirect destroys the heap, and the application that starts
    // on the way back builds a second storage. Only `sessionStorage` is shared.
    const beforeReload = new HybridOAuthStorage();
    beforeReload.setItem('PKCE_verifier', 'verifier-123');
    beforeReload.setItem('access_token', 'should-not-survive-a-reload');

    const afterReload = new HybridOAuthStorage();

    expect(afterReload.getItem('PKCE_verifier')).toBe('verifier-123');
    expect(afterReload.getItem('access_token')).toBeNull();
  });

  it('removeItem clears a transient key from sessionStorage and a token key from memory', () => {
    const storage = new HybridOAuthStorage();
    storage.setItem('PKCE_verifier', 'verifier-123');
    storage.setItem('access_token', 'a-token');

    storage.removeItem('PKCE_verifier');
    storage.removeItem('access_token');

    expect(sessionStorage.getItem('PKCE_verifier')).toBeNull();
    expect(storage.getItem('PKCE_verifier')).toBeNull();
    expect(storage.getItem('access_token')).toBeNull();
  });
});

describe('WebAuthStrategy transient-key cleanup', () => {
  let oauth: FakeOAuth;
  let strategy: WebAuthStrategy;

  beforeEach(() => {
    // Adopting a token schedules a renewal, and a real timer would outlive the test.
    vi.useFakeTimers();
    sessionStorage.clear();
    oauth = new FakeOAuth();

    TestBed.configureTestingModule({
      providers: [WebAuthStrategy, { provide: OAuthService, useValue: oauth }],
    });

    strategy = TestBed.inject(WebAuthStrategy);
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.useRealTimers();
  });

  it('clears the transient sessionStorage keys once a token is adopted', async () => {
    // The library itself only clears PKCE_verifier/nonce on logOut(), so a
    // spent verifier would otherwise sit in sessionStorage until sign-out.
    sessionStorage.setItem('PKCE_verifier', 'verifier-123');
    sessionStorage.setItem('nonce', 'nonce-123');
    oauth.token = jwt({ preferred_username: 'demo', sub: 's', exp: Math.floor(Date.now() / 1000) + 300 });

    await strategy.initialize();

    expect(sessionStorage.getItem('PKCE_verifier')).toBeNull();
    expect(sessionStorage.getItem('nonce')).toBeNull();
  });
});
