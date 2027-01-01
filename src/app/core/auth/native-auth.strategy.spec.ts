import { webcrypto } from 'node:crypto';
import { TestBed } from '@angular/core/testing';
import { KeychainAccess } from '@aparajita/capacitor-secure-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '@core/config/environment';
import { RealmSessionNotEnded } from './auth.service';
import {
  adaptBrowser,
  adaptSecureStorage,
  APP_ACTIVE_EVENTS,
  CLOSE_EVENT_BOUND_MS,
  NativeAuthStrategy,
  REFRESH_TOKEN_KEY,
  SECURE_STORAGE,
  SYSTEM_BROWSER,
  URL_OPEN_EVENTS,
} from './native-auth.strategy';

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64({ alg: 'RS256' })}.${b64(payload)}.sig`;
}

/** A token that expires five minutes from the frozen clock, as the realm's does. */
function fiveMinuteToken(username = 'demo'): string {
  return jwt({
    preferred_username: username,
    sub: 's',
    permission: ['orders:write'],
    exp: Math.floor(Date.now() / 1000) + 300,
  });
}

function tokenResponse(refresh: string, username = 'demo') {
  return {
    ok: true,
    json: async () => ({ access_token: fiveMinuteToken(username), refresh_token: refresh }),
  };
}

describe('NativeAuthStrategy', () => {
  const store = new Map<string, string>();
  const secure = {
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => void store.set(k, v)),
    remove: vi.fn(async (k: string) => void store.delete(k)),
  };
  // Typed through the generic rather than through the implementation's
  // parameters, so `mock.calls[0][0]` has a type and the unused-parameter
  // rule has nothing to object to.
  const browser = {
    /** Set by onFinished; a test calls it to dismiss the browser. */
    finished: null as (() => void) | null,
    open: vi.fn<(options: { url: string }) => Promise<void>>(async () => undefined),
    close: vi.fn<() => Promise<void>>(async () => undefined),
    onFinished: vi.fn(async (h: () => void) => {
      browser.finished = h;
    }),
  };
  /** Stands in for @capacitor/app's `appUrlOpen`, and keeps the handler it is given. */
  const urlOpen = {
    handler: null as ((url: string) => void) | null,
    onUrlOpen: vi.fn(async (h: (url: string) => void) => {
      urlOpen.handler = h;
    }),
  };
  /** Stands in for `appStateChange`; a test calls the handler to bring the app back. */
  const appActive = {
    handler: null as (() => void) | null,
    onActive: vi.fn(async (h: () => void) => {
      appActive.handler = h;
    }),
  };
  let strategy: NativeAuthStrategy;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    // `clearAllMocks` keeps implementations, so a test that makes the store
    // fail would leak that failure into every test after it.
    secure.get.mockImplementation(async (k: string) => store.get(k) ?? null);
    secure.set.mockImplementation(async (k: string, v: string) => void store.set(k, v));
    secure.remove.mockImplementation(async (k: string) => void store.delete(k));
    browser.open.mockImplementation(async () => undefined);
    browser.close.mockImplementation(async () => undefined);
    urlOpen.handler = null;
    appActive.handler = null;
    browser.finished = null;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    // jsdom's Crypto has no `subtle`. Node's WebCrypto does, so the S256
    // challenge these tests assert is a real SHA-256 rather than a stand-in.
    vi.stubGlobal('crypto', webcrypto);
    // A five-minute token schedules a renewal under four minutes out. Without
    // a fake clock that timer is real, and it would fire against a torn-down
    // environment after the suite finishes.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-12T00:00:00Z'));

    TestBed.configureTestingModule({
      providers: [
        NativeAuthStrategy,
        { provide: SECURE_STORAGE, useValue: secure },
        { provide: SYSTEM_BROWSER, useValue: browser },
        { provide: URL_OPEN_EVENTS, useValue: urlOpen },
        { provide: APP_ACTIVE_EVENTS, useValue: appActive },
      ],
    });

    strategy = TestBed.inject(NativeAuthStrategy);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /**
   * Starts a sign-in and returns its promise unawaited: it settles when the
   * flow completes, on a callback the test has not sent yet.
   */
  async function startSignIn(): Promise<{ flow: Promise<void> }> {
    const flow = strategy.signIn();
    // `vi.waitFor`, not a microtask spin: `signIn` awaits the SHA-256 digest
    // first, and Node's WebCrypto runs that on the libuv threadpool, so it
    // settles on a macrotask that draining microtasks never reaches.
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalled());
    // Wrapped in an object, because `await` flattens a promise of a promise:
    // with `flow` returned bare, the caller would await the sign-in itself.
    return { flow };
  }

  /** Delivers the return leg with the pending state, as the OS would. */
  function deliverCallback(code = 'abc'): Promise<void> {
    return strategy.handleCallback(`blueprint://auth/callback?code=${code}&state=${strategy.pendingState()}`);
  }

  /** Answers token requests with a session, and sign-out requests with nothing. */
  function realm(refresh: string, username = 'demo'): void {
    fetchMock.mockImplementation(async (url: string) =>
      endsSession(url) ? { ok: true, json: async () => ({}) } : tokenResponse(refresh, username),
    );
  }

  /** The logout endpoint, or the revocation endpoint a sign-out falls back to. */
  function endsSession(url: string): boolean {
    return url.endsWith('/logout') || url.endsWith('/revoke');
  }

  it('opens the SYSTEM browser, never a web view', async () => {
    void startSignIn();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalled());

    const url = browser.open.mock.calls[0][0].url;
    // Derived, not literal: the unit-test target declares no
    // `fileReplacements` (angular.json), so a spec loads the production
    // environment.ts. A literal host would pin which config file the harness
    // loads, which is not a property of this class.
    expect(url.startsWith(`${environment.auth.issuer}/protocol/openid-connect/auth?`)).toBe(true);
    // Literal, because each pins a choice between two values that differ:
    // nativeClientId over webClientId, S256 over `plain`, and
    // nativeRedirectUri over redirectUri.
    expect(url).toContain('client_id=mobile-app');
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain(encodeURIComponent('blueprint://auth/callback'));
  });

  it('asks the realm for a login screen on every interactive sign-in (#640)', async () => {
    void startSignIn();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalled());

    // Without a prompt Keycloak answers with whatever realm session the
    // device's browser holds, which may be somebody else's.
    const url = new URL(browser.open.mock.calls[0][0].url);
    expect(url.searchParams.get('prompt')).toBe('login');
  });

  it('keeps the access token in memory and the refresh token in secure storage', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));

    const { flow } = await startSignIn();
    await deliverCallback();
    await flow;

    expect(strategy.accessToken()).not.toBeNull();
    expect(strategy.user()()?.username).toBe('demo');
    // Keycloak refuses the exchange of a public client with PKCE required when
    // it carries no verifier.
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('code_verifier=');
    expect(secure.set).toHaveBeenCalledWith(REFRESH_TOKEN_KEY, 'refresh-1');
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-1');
  });

  it('refuses a callback whose state does not match the pending one', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));

    void startSignIn();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalled());
    await strategy.handleCallback('blueprint://auth/callback?code=abc&state=not-the-pending-state');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(strategy.accessToken()).toBeNull();
    // The pending flow is untouched, so the legitimate return still works.
    expect(strategy.pendingState()).not.toBeNull();
  });

  it('does not resolve until the user has actually signed in (#3)', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
    const { flow } = await startSignIn();

    let settled = false;
    void flow.then(
      () => (settled = true),
      () => (settled = true),
    );

    // Gives everything that is not the callback its chance to run.
    await vi.advanceTimersByTimeAsync(0);

    // The tab is showing, but nobody has typed a password. Resolved here, the
    // promise would have checkout replay its order with the same expired token
    // and collect a second 401.
    expect(settled).toBe(false);
    expect(strategy.accessToken()).toBeNull();

    await deliverCallback();
    await flow;

    expect(strategy.accessToken()).not.toBeNull();
  });

  it('rejects when the exchange fails, so a caller does not replay into a refusal', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });
    const { flow } = await startSignIn();

    await deliverCallback();

    await expect(flow).rejects.toThrow(/could not be exchanged/i);
    expect(strategy.accessToken()).toBeNull();
  });

  it('rejects when the browser is dismissed without returning, rather than dangling forever', async () => {
    // `initialize` registers the dismissal listener.
    await strategy.initialize();
    const { flow } = await startSignIn();

    browser.finished?.();

    await expect(flow).rejects.toThrow(/dismissed/i);
  });

  it('refuses to open a second browser while a sign-in is pending', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
    const { flow: first } = await startSignIn();
    const pendingState = strategy.pendingState();

    const second = strategy.signIn();
    await vi.advanceTimersByTimeAsync(0);

    // An unchanged `state` says the flow was not replaced, and with it the
    // verifier of the tab the user is part-way through.
    expect(browser.open).toHaveBeenCalledOnce();
    expect(strategy.pendingState()).toBe(pendingState);

    await deliverCallback();
    await Promise.all([first, second]);

    expect(strategy.accessToken()).not.toBeNull();
  });

  it('closes the browser and clears the flow when the callback carries an OAuth error', async () => {
    const { flow } = await startSignIn();
    const state = strategy.pendingState();

    // Keycloak answers a denial by redirecting to the same redirect_uri with
    // `error`, the original `state` and no `code`.
    await strategy.handleCallback(
      `blueprint://auth/callback?error=access_denied&error_description=denied&state=${state}`,
    );

    await expect(flow).rejects.toThrow(/access_denied/);
    expect(browser.close).toHaveBeenCalledOnce();
    expect(strategy.pendingState()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the stored token when Keycloak answers 503, because a server fault is not a refusal', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });

    await strategy.renewNow();

    // Only a refusal of the grant means the token is dead. Deleting it here
    // would force an interactive sign-in.
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-1');
    expect(strategy.accessToken()).toBeNull();
  });

  it('keeps the stored token when Keycloak answers 429, for the same reason', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue({ ok: false, status: 429, json: async () => ({}) });

    await strategy.renewNow();

    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-1');
  });

  it('does not sign the user back in when a renewal lands after sign-out', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');

    // A renewal whose response is still in flight when the user signs out.
    let releaseRenewal!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (releaseRenewal = resolve)));
    const renewal = strategy.renewNow();
    // Until the request is in flight there is no response for the sign-out to
    // cross, and `releaseRenewal` is unset.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const signOut = strategy.signOut();

    releaseRenewal(tokenResponse('refresh-2'));
    await renewal;
    await signOut;

    // The renewal completes first, so the sign-out has to present the rotated
    // token. The one read before it is already retired, and presenting that
    // would leave the rotated one live at the realm.
    expect(strategy.accessToken()).toBeNull();
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(new URLSearchParams(String(fetchMock.mock.calls[1][1].body)).get('refresh_token')).toBe('refresh-2');
  });

  it('survives a renewal that throws, rather than raising an unhandled rejection', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();

    // A locked Keychain: the scheduled renewal cannot even read the token, and
    // a timer has no caller to catch the rejection.
    secure.get.mockRejectedValueOnce(new Error('keychain is locked'));

    await vi.advanceTimersByTimeAsync(225_000);

    // The other half needs no assertion: vitest fails the run on an unhandled
    // rejection.
    expect(strategy.accessToken()).toBeNull();
  });

  it('sends a code challenge that is the real S256 digest of the verifier it redeems', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
    const { flow } = await startSignIn();

    const authorizeUrl = new URL(browser.open.mock.calls[0][0].url);
    const challenge = authorizeUrl.searchParams.get('code_challenge');

    await deliverCallback();
    await flow;

    // The verifier is private, so take it from the exchange and recompute the
    // digest over it. Asserting only `code_challenge_method=S256` would pass
    // for a challenge that is truncated or in standard base64, which Keycloak
    // refuses at the exchange.
    const body = new URLSearchParams(String(fetchMock.mock.calls[0][1].body));
    const verifier = body.get('code_verifier');
    const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier!));
    const expected = Buffer.from(digest).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    expect(challenge).toBe(expected);
  });

  it('two callers racing before the digest resolves still get one browser and one outcome', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));

    // No await between them: `signIn` has to claim the slot before its S256
    // digest. Claimed after it, both callers would get through and the loser's
    // promise would never settle.
    const first = strategy.signIn();
    const second = strategy.signIn();

    await vi.waitFor(() => expect(browser.open).toHaveBeenCalled());
    expect(browser.open).toHaveBeenCalledOnce();

    await deliverCallback();
    await expect(Promise.all([first, second])).resolves.toBeDefined();
  });

  it('fails every joined caller when the browser cannot be opened at all', async () => {
    browser.open.mockRejectedValueOnce(new Error('no browser available'));

    const first = strategy.signIn();
    const second = strategy.signIn();

    await expect(first).rejects.toThrow(/no browser/);
    // The second caller joined the flow, so clearing the record without
    // settling it would leave this one waiting for the life of the app.
    await expect(second).rejects.toThrow(/no browser/);
    expect(strategy.pendingState()).toBeNull();
  });

  it('rejects the flow when the token arrives but secure storage refuses it', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
    secure.set.mockRejectedValueOnce(new Error('keychain is locked'));
    const { flow } = await startSignIn();

    await deliverCallback();

    await expect(flow).rejects.toThrow(/keychain/);
    // `adopt` puts the access token in memory before it writes the refresh
    // token, so a refused write must not leave a token that nothing renews.
    expect(strategy.accessToken()).toBeNull();
  });

  it('does not leave a refresh token behind when sign-out lands during the storage write', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');

    // Suspend adopt()'s write, sign out underneath it, then let it finish.
    let releaseWrite!: () => void;
    secure.set.mockImplementationOnce(
      (k: string, v: string) =>
        new Promise<undefined>((resolve) => {
          releaseWrite = () => {
            store.set(k, v);
            resolve(undefined);
          };
        }),
    );
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    const renewal = strategy.renewNow();
    await vi.waitFor(() => expect(secure.set).toHaveBeenCalled());

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const signOut = strategy.signOut();
    releaseWrite();
    await renewal;
    await signOut;

    // Queued behind the write, the sign-out finds the credential and removes
    // it. Run beside the write, it would clear storage that the write then
    // fills again.
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(strategy.accessToken()).toBeNull();
  });

  it('signs out locally even when the credential cannot be read', async () => {
    // A live session first, so there is something for sign-out to clear.
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();
    expect(strategy.accessToken()).not.toBeNull();

    // Unreadable for the sign-out, and not for the setup above.
    secure.get.mockRejectedValueOnce(new Error('keychain is locked'));

    await expect(strategy.signOut()).resolves.toBeUndefined();

    expect(strategy.accessToken()).toBeNull();
  });

  it('settles the flow when the S256 digest itself fails', async () => {
    // The pending record is claimed before the digest, and with no browser
    // opened no dismissal event will clear it. Left set, it would have the next
    // sign-in join a promise that never settles.
    vi.stubGlobal('crypto', {
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
      subtle: { digest: () => Promise.reject(new Error('no subtle crypto')) },
    });

    await expect(strategy.signIn()).rejects.toThrow(/no subtle crypto/);
    expect(strategy.pendingState()).toBeNull();

    // The next attempt is a fresh flow rather than a join onto a dead one.
    vi.stubGlobal('crypto', webcrypto);
    const { flow } = await startSignIn();
    expect(strategy.pendingState()).not.toBeNull();
    void flow.catch(() => undefined);
  });

  it('does not resurrect the session when sign-out crosses the code exchange', async () => {
    let releaseExchange!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (releaseExchange = resolve)));
    const { flow } = await startSignIn();
    const callback = deliverCallback();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const signOut = strategy.signOut();

    // At once, rather than when the exchange returns. Resolving would tell
    // checkout that the user has signed in, and it would replay the order with
    // no access token and collect another 401.
    await expect(flow).rejects.toThrow(/sign-out/i);

    releaseExchange(tokenResponse('refresh-1'));
    await callback;
    await signOut;

    // Nor may the exchange's tokens be written and left for the sign-out to
    // find: that stores a credential for a session nobody asked for.
    expect(strategy.accessToken()).toBeNull();
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(secure.set).not.toHaveBeenCalled();
  });

  it('a stale renewal does not tear down a session that started after it', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');

    // A renewal whose write is suspended; the user signs out, then signs in
    // again, before it resumes.
    let releaseWrite!: () => void;
    secure.set.mockImplementationOnce(
      (k: string, v: string) =>
        new Promise<undefined>((resolve) => {
          releaseWrite = () => {
            store.set(k, v);
            resolve(undefined);
          };
        }),
    );
    fetchMock.mockResolvedValue(tokenResponse('stale'));
    const stale = strategy.renewNow();
    await vi.waitFor(() => expect(secure.set).toHaveBeenCalled());

    // A different username, so that this session's token differs from the
    // stale one and the assertions below cannot pass by accident.
    realm('brand-new', 'second-session');
    const signOut = strategy.signOut();
    const flow = strategy.signIn();
    const callback = deliverCallback();

    releaseWrite();
    await stale;
    await signOut;
    await callback;
    await flow;

    // The stored credential is asserted as well as the session: a stale write
    // that landed after the sign-in would replace it and leave the session in
    // memory looking right.
    expect(strategy.user()()?.username).toBe('second-session');
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('brand-new');
  });

  it('a late exchange does not delete the credential of the session that replaced it', async () => {
    // The stale tokens never reach storage — the exchange is still in flight
    // when the session ends — and a newer session is asked for behind it.
    let releaseExchange!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (releaseExchange = resolve)));
    const { flow } = await startSignIn();
    const callback = deliverCallback();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    const signOut = strategy.signOut();
    await expect(flow).rejects.toThrow(/sign-out/i);

    const next = strategy.signIn();
    const nextCallback = deliverCallback();
    fetchMock.mockImplementation(async (url: string) =>
      endsSession(url) ? { ok: true, json: async () => ({}) } : tokenResponse('brand-new', 'second-session'),
    );

    releaseExchange(tokenResponse('stale-1'));
    await callback;
    await signOut;
    await nextCallback;
    await next;

    expect(store.get(REFRESH_TOKEN_KEY)).toBe('brand-new');
    expect(strategy.user()()?.username).toBe('second-session');
  });

  it('does not let the renewal timer fire while the revocation is in flight', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();
    fetchMock.mockClear();

    // Sign out, with the logout request parked.
    let releaseRevoke!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (releaseRevoke = resolve)));
    const signOut = strategy.signOut();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    // Long enough for the 75% renewal to come due. The call is what is watched:
    // the queue holds a renewal's request back with or without the timer.
    const renewNow = vi.spyOn(strategy, 'renewNow');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(renewNow).not.toHaveBeenCalled();

    releaseRevoke({ ok: true, json: async () => ({}) });
    await signOut;

    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('a stale empty-store renewal does not tear down a newer session', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();

    // A renewal whose storage read is suspended and comes back empty, which
    // has it end the session.
    let releaseRead!: (value: string | null) => void;
    secure.get.mockImplementationOnce(() => new Promise<string | null>((resolve) => (releaseRead = resolve)));
    const stale = strategy.renewNow();
    await vi.waitFor(() => expect(secure.get).toHaveBeenCalled());

    realm('brand-new', 'second-session');
    const signOut = strategy.signOut();
    const flow = strategy.signIn();
    const callback = deliverCallback();

    releaseRead(null);
    await stale;
    await signOut;
    await callback;
    await flow;

    expect(strategy.user()()?.username).toBe('second-session');
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('brand-new');
  });

  it('keeps a still-valid session when a renewal cannot reach Keycloak, and tries again', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();
    fetchMock.mockClear();

    // Renewal fires at 75% of a five-minute token, so 75 seconds of a token
    // that still works are ahead of it.
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(225_000);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(strategy.accessToken()).not.toBeNull();
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-2');

    // The retry falls due at 75% of the 75 seconds left.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it('does not destroy a session established while the sign-out was still in flight', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();

    let releaseRevoke!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (releaseRevoke = resolve)));
    const signOut = strategy.signOut();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    // Asked for while the sign-out's logout request is outstanding, as the
    // checkout 401 path can do. It opens no browser until the sign-out has
    // finished.
    fetchMock.mockResolvedValue(tokenResponse('after-signout', 'second-session'));
    const flow = strategy.signIn();
    const callback = deliverCallback();
    await vi.advanceTimersByTimeAsync(0);
    expect(browser.open).not.toHaveBeenCalled();

    releaseRevoke({ ok: true, json: async () => ({}) });
    await signOut;
    await callback;
    await flow;

    // The sign-out's own cleanup must not reach past the session it ended.
    expect(strategy.user()()?.username).toBe('second-session');
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('after-signout');
  });

  it('abandons a sign-in that was already in flight when the user signed out', async () => {
    await strategy.initialize();
    const { flow } = await startSignIn();
    const state = strategy.pendingState();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    await strategy.signOut();

    await expect(flow).rejects.toThrow(/sign-out/i);
    // The browser showing the login page is closed with it.
    expect(browser.close).toHaveBeenCalled();

    // The return leg, if it arrives anyway, signs nobody in: signing out is
    // the later instruction.
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(tokenResponse('sneaky'));
    await strategy.handleCallback(`blueprint://auth/callback?code=abc&state=${state}`);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(strategy.accessToken()).toBeNull();
  });

  it('settles the flow even when the browser refuses to close', async () => {
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
    browser.close.mockRejectedValue(new Error('no tab to close'));
    const { flow } = await startSignIn();

    await deliverCallback();

    // The close comes before the adoption and the settlement, so a rejection
    // let through there would skip both and leave the caller waiting.
    await expect(flow).resolves.toBeUndefined();
    expect(strategy.accessToken()).not.toBeNull();
  });

  it('reports a sign-out that could not clear the stored credential', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();

    // The realm is unreachable and the store refuses both a remove and an
    // overwrite, so the credential survives and `initialize` would restore it
    // at the next launch.
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    secure.remove.mockRejectedValue(new Error('keychain is locked'));
    secure.set.mockRejectedValue(new Error('keychain is locked'));

    await expect(strategy.signOut()).rejects.toThrow(/keychain/);

    // Memory is cleared regardless — the user asked to sign out.
    expect(strategy.accessToken()).toBeNull();
  });

  it('neutralises the stored credential when it cannot be removed', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    secure.remove.mockRejectedValueOnce(new Error('cannot remove'));

    await expect(strategy.signOut()).resolves.toBeUndefined();

    // `initialize` takes an empty value for no credential, so the next launch
    // restores nothing.
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('');
    expect(strategy.accessToken()).toBeNull();
  });

  it('does not leave a half-session when a renewal cannot write the rotated token', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    secure.set.mockRejectedValueOnce(new Error('keychain is locked'));

    await expect(strategy.renewNow()).rejects.toThrow(/keychain/);

    // `adopt` sets the access token before it writes, and `initialize`
    // swallows what `renewNow` throws, so without a rollback a locked Keychain
    // at launch would leave a token in memory that nothing renews.
    expect(strategy.accessToken()).toBeNull();
  });

  it('replaces the stored refresh token on every renewal, because rotation is on', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));

    await strategy.renewNow();

    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-2');
  });

  it('signs out when a rotated token is refused', async () => {
    store.set(REFRESH_TOKEN_KEY, 'reused');
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });

    await strategy.renewNow();

    expect(strategy.accessToken()).toBeNull();
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('keeps the stored token when Keycloak is unreachable, because refused and unreachable are not the same answer', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await strategy.renewNow();

    // Signed out, because there is no access token to attach, but a network
    // that blinked says nothing about whether the realm would still honour the
    // stored credential.
    expect(strategy.accessToken()).toBeNull();
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-1');
    expect(secure.remove).not.toHaveBeenCalled();
  });

  it('redeems the stored token once the realm is back, after a launch that could not reach it (#662)', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await strategy.initialize();
    expect(strategy.accessToken()).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();

    // Nothing in memory to time a retry by, so the backoff does: 15 s, then
    // 30 s.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000 - 1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await vi.advanceTimersByTimeAsync(1);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(strategy.accessToken()).not.toBeNull();
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-2');
  });

  it('opens no login page over a renewal of the same subject adopted after Sign in was pressed (#675)', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();
    const before = strategy.accessToken();

    // The renewal's request is out when the caller of a refused request asks
    // for a sign-in; the clock has moved, so the rotated token differs.
    let answer!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(1_000);
    const renewal = strategy.renewNow();
    const flow = strategy.signIn();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    answer(tokenResponse('refresh-3'));
    await renewal;

    await expect(flow).resolves.toBeUndefined();
    expect(browser.open).not.toHaveBeenCalled();
    expect(strategy.accessToken()).not.toBe(before);
    expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-3');
    expect(strategy.pendingState()).toBeNull();
  });

  it('opens the login page over a stored session a retry adopted after a signed-out Sign in (#694)', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await strategy.initialize();
    expect(strategy.storedSession()()).toBe(true);

    // The retry's request is out when somebody presses Sign in.
    let answer!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const flow = strategy.signIn();
    let settled = false;
    void flow.then(
      () => (settled = true),
      () => (settled = true),
    );
    answer(tokenResponse('refresh-2', 'previous'));
    // The digest settles on a macrotask, so wait as `startSignIn` does.
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalled());

    // Whoever used the device last is not who asked: the page opens, and the
    // session the retry restored is set aside rather than handed to the caller.
    expect(browser.open).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    expect(strategy.accessToken()).toBeNull();
    expect(strategy.pendingState()).not.toBeNull();

    browser.finished?.();
    await expect(flow).rejects.toThrow();
  });

  it('says whether a credential is stored, and forgets it on sign-out (#694)', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(strategy.storedSession()()).toBe(false);

    await strategy.initialize();
    expect(strategy.accessToken()).toBeNull();
    expect(strategy.storedSession()()).toBe(true);

    // Cleared, and the realm it could not reach reported.
    await expect(strategy.signOut()).rejects.toBeInstanceOf(RealmSessionNotEnded);
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(strategy.storedSession()()).toBe(false);
  });

  it('does not redeem the stored token beneath an interactive sign-in, and retries once it is dismissed', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await strategy.initialize();

    const { flow } = await startSignIn();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));

    // The retry falls due while the login page stands over the app.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(strategy.accessToken()).toBeNull();

    browser.finished?.();
    await expect(flow).rejects.toThrow();

    // The next interval, 30 s, finds no sign-in under way and redeems.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(strategy.accessToken()).not.toBeNull();
  });

  it('caps the backoff at a quarter of an hour', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await strategy.renewNow();

    // 15 s, 30 s, 1, 2, 4 and 8 minutes, then 15 minutes for good.
    await vi.advanceTimersByTimeAsync(15_000 + 30_000 + (1 + 2 + 4 + 8) * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it('stops retrying a launch that could not reach the realm once the user signs out', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await strategy.initialize();

    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 204, json: async () => ({}) });
    await strategy.signOut();
    const afterSignOut = fetchMock.mock.calls.length;

    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    expect(fetchMock.mock.calls.length).toBe(afterSignOut);
    expect(strategy.accessToken()).toBeNull();
  });

  it('ends the realm session at Keycloak before clearing storage (#640)', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    // Keycloak answers a logout with 204 and no body.
    fetchMock.mockResolvedValue({ ok: true, json: async () => Promise.reject(new SyntaxError()) });

    await strategy.signOut();

    // The logout endpoint, not the revocation endpoint: revoking the refresh
    // token leaves the realm's SSO session alive in the system browser
    // (client-architecture.md §12).
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${environment.auth.issuer}/protocol/openid-connect/logout`);
    const body = new URLSearchParams(String(init.body));
    expect(body.get('client_id')).toBe('mobile-app');
    expect(body.get('refresh_token')).toBe('refresh-1');
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    // Invocation order is what pins "before": reading the token into a local
    // and clearing storage ahead of the logout would pass every assertion
    // above.
    expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(secure.remove.mock.invocationCallOrder[0]);
  });

  it('revokes the refresh token when the realm refuses the logout', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/logout')
        ? { ok: false, status: 405, json: async () => ({}) }
        : { ok: true, json: async () => ({}) },
    );

    await strategy.signOut();

    // A refusal is an answer about the request, so the token may still be
    // live.
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['logout', 'revoke']);
    const body = new URLSearchParams(String(fetchMock.mock.calls[1][1].body));
    expect(body.get('token')).toBe('refresh-1');
    expect(body.get('token_type_hint')).toBe('refresh_token');
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('signs out locally even when the logout cannot be delivered', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    // Rejected only once the device is clear, so the account page can say
    // the realm's session may still be live.
    await expect(strategy.signOut()).rejects.toBeInstanceOf(RealmSessionNotEnded);

    // Deliberate: a credential kept so that the logout could be retried would
    // be there for whoever picks the device up (client-architecture.md §12).
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(strategy.accessToken()).toBeNull();
    expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
  });

  it('renews at 75% of the token lifetime read from exp, not at a hard-coded interval', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
    await strategy.renewNow();
    fetchMock.mockClear();

    await vi.advanceTimersByTimeAsync(225_000 - 1_000);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ['three minutes slow', 180],
    ['five minutes fast', -300],
  ])("renews at three quarters of the token's own life on a device whose clock is %s", async (_, realmAhead) => {
    const issued = Math.floor(Date.now() / 1000) + realmAhead;
    const token = jwt({ preferred_username: 'demo', sub: 's', iat: issued, exp: issued + 300 });
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: token, refresh_token: 'refresh-2' }),
    });
    await strategy.renewNow();
    fetchMock.mockClear();

    await vi.advanceTimersByTimeAsync(225_000 - 1_000);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    // The token has 75s left by its own life, so an unreachable realm does not end it.
    expect(strategy.accessToken()).toBe(token);
  });

  it('restores a session from the stored refresh token on initialize', async () => {
    store.set(REFRESH_TOKEN_KEY, 'refresh-1');
    fetchMock.mockResolvedValue(tokenResponse('refresh-2'));

    await strategy.initialize();

    expect(strategy.accessToken()).not.toBeNull();
    // Without this listener the return from the system browser never reaches
    // `handleCallback`.
    expect(urlOpen.handler).not.toBeNull();
  });

  it('resolves rather than rejects when the stored credential cannot be redeemed', async () => {
    store.set(REFRESH_TOKEN_KEY, 'expired');
    fetchMock.mockRejectedValue(new Error('offline'));

    // A rejected app initializer aborts bootstrap, and the whole application
    // renders blank (client-architecture.md §12).
    await expect(strategy.initialize()).resolves.toBeUndefined();
    expect(strategy.accessToken()).toBeNull();
  });

  describe('after the app was suspended (#980)', () => {
    /** Signs in from the stored credential, and answers the next renewal with `refresh-3`. */
    async function restore(): Promise<string | null> {
      store.set(REFRESH_TOKEN_KEY, 'refresh-1');
      fetchMock.mockResolvedValue(tokenResponse('refresh-2'));
      await strategy.initialize();
      fetchMock.mockReset();
      fetchMock.mockImplementation(async () => tokenResponse('refresh-3'));
      return strategy.accessToken();
    }

    /** Moves the wall clock and no timer, as a suspended web view does. */
    function suspendFor(ms: number): void {
      vi.setSystemTime(Date.now() + ms);
    }

    it('renews once on return when the renewal point passed while no timer ran', async () => {
      const before = await restore();
      suspendFor(10 * 60_000);

      appActive.handler?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(strategy.accessToken()).not.toBe(before);
      expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-3');

      // The overdue timer was replaced, not left to redeem the credential again.
      await vi.advanceTimersByTimeAsync(225_000 - 1_000);
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('asks the realm nothing on return while the token is short of its renewal point', async () => {
      const before = await restore();
      suspendFor(225_000 - 1_000);

      appActive.handler?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(strategy.accessToken()).toBe(before);
    });

    it('asks the realm nothing on return once signed out', async () => {
      await restore();
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
      await strategy.signOut();
      fetchMock.mockClear();
      suspendFor(10 * 60_000);

      appActive.handler?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not redeem beneath a login page the user returns from', async () => {
      await restore();
      // Unreachable for the sign-in's own attempt, so the login page opens.
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
      const { flow } = await startSignIn();
      void flow.catch(() => undefined);
      fetchMock.mockClear();
      suspendFor(10 * 60_000);

      appActive.handler?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('swallows a store that refuses the renewal on return, and ends the session', async () => {
      await restore();
      suspendFor(10 * 60_000);
      secure.get.mockRejectedValueOnce(new Error('keychain is locked'));

      appActive.handler?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(strategy.accessToken()).toBeNull();
    });

    it('settles a signed-in sign-in on the stored credential, and opens no login page', async () => {
      const before = await restore();
      suspendFor(10 * 60_000);

      const flow = strategy.signIn();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

      await expect(flow).resolves.toBeUndefined();
      expect(browser.open).not.toHaveBeenCalled();
      expect(strategy.accessToken()).not.toBe(before);
      expect(strategy.pendingState()).toBeNull();
    });

    it.each([
      ['refuses the stored credential', async () => ({ ok: false, status: 400, json: async () => ({}) })],
      ['cannot be reached', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('opens the login page when the realm %s', async (_case, answer) => {
      await restore();
      suspendFor(10 * 60_000);
      fetchMock.mockImplementation(answer);

      const { flow } = await startSignIn();
      expect(fetchMock).toHaveBeenCalledOnce();

      fetchMock.mockResolvedValue(tokenResponse('refresh-4'));
      await deliverCallback();
      await expect(flow).resolves.toBeUndefined();
      expect(store.get(REFRESH_TOKEN_KEY)).toBe('refresh-4');
    });

    it('opens the login page when the store refuses the read', async () => {
      await restore();
      secure.get.mockRejectedValueOnce(new Error('keychain is locked'));

      const { flow } = await startSignIn();
      void flow.catch(() => undefined);

      expect(browser.open).toHaveBeenCalledOnce();
      expect(strategy.accessToken()).toBeNull();
    });

    it('opens the login page over a stored credential that turns out to be somebody else’s', async () => {
      await restore();
      suspendFor(10 * 60_000);
      const other = jwt({ preferred_username: 'other', sub: 'o', exp: Math.floor(Date.now() / 1000) + 300 });
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ access_token: other, refresh_token: 'r' }) });

      const { flow } = await startSignIn();
      void flow.catch(() => undefined);

      expect(strategy.accessToken()).toBeNull();
    });

    it('opens nothing when a sign-out crosses the sign-in’s renewal', async () => {
      await restore();
      suspendFor(10 * 60_000);
      let answer!: (value: unknown) => void;
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const flow = strategy.signIn();
      const rejected = expect(flow).rejects.toThrow(/sign-out/i);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

      fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
      const signOut = strategy.signOut();
      answer(tokenResponse('refresh-3'));
      await signOut;
      await rejected;

      expect(browser.open).not.toHaveBeenCalled();
      expect(strategy.accessToken()).toBeNull();
      expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    });
  });

  it('says the session survives a reload, because the token is stored', () => {
    expect(strategy.sessionEndsOnReload).toBe(false);
  });

  /**
   * Cases for the strategy's queue, most of them two user or timer actions
   * that cross an `await` (client-architecture.md §15).
   */
  describe('one lifecycle operation at a time (#8)', () => {
    /** The refresh tokens whose realm session a sign-out ended. */
    function revoked(): string[] {
      return fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith('/logout'))
        .map(([, init]) => new URLSearchParams(String(init.body)).get('refresh_token') ?? '');
    }

    it('does not let a request that never answers hold every sign-out behind it', async () => {
      store.set(REFRESH_TOKEN_KEY, 'refresh-1');
      // A network that neither answers nor refuses: the request settles only
      // when the strategy gives up on it.
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      );
      const renewal = strategy.renewNow();
      // Settled, and with the realm it could not reach reported.
      const signedOut = expect(strategy.signOut()).rejects.toBeInstanceOf(RealmSessionNotEnded);

      await vi.advanceTimersByTimeAsync(60_000);

      await expect(renewal).resolves.toBeUndefined();
      await signedOut;
      expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    });

    it('bounds a response whose headers arrive and whose body never does', async () => {
      store.set(REFRESH_TOKEN_KEY, 'refresh-1');
      // `fetch` resolves on the headers and the body is read afterwards, so a
      // timer cleared at the headers would leave that read unbounded.
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      }));
      const renewal = strategy.renewNow();
      // Settled, and with the realm it could not reach reported.
      const signedOut = expect(strategy.signOut()).rejects.toBeInstanceOf(RealmSessionNotEnded);

      await vi.advanceTimersByTimeAsync(60_000);

      await expect(renewal).resolves.toBeUndefined();
      await signedOut;
      expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    });

    it('does not read its own close of the browser as the user dismissing it', async () => {
      // The close the callback makes fires the dismissal event here, while the
      // flow is still pending, so the listener has to tell a redeeming flow
      // from an abandoned one.
      await strategy.initialize();
      fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
      browser.close.mockImplementation(async () => browser.finished?.());
      const { flow } = await startSignIn();

      await deliverCallback();

      await expect(flow).resolves.toBeUndefined();
      expect(strategy.accessToken()).not.toBeNull();
    });

    it('the close a sign-out queued does not dismiss the sign-in asked for after it', async () => {
      await strategy.initialize();
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
      const { flow: first } = await startSignIn();
      browser.close.mockImplementation(async () => browser.finished?.());

      // The sign-out abandons the open flow at once but closes its browser
      // only at its turn in the queue. That close fires the dismissal event
      // when the pending flow is already a newer one, not yet open.
      const signOut = strategy.signOut();
      const second = strategy.signIn();
      await expect(first).rejects.toThrow(/sign-out/i);
      await signOut;
      await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(2));

      browser.close.mockImplementation(async () => undefined);
      fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
      await deliverCallback();
      await expect(second).resolves.toBeUndefined();
    });

    it('a sign-out crossing the callback’s storage write leaves no token in memory or in storage', async () => {
      fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
      let releaseWrite!: () => void;
      secure.set.mockImplementationOnce(
        (k: string, v: string) =>
          new Promise<undefined>((resolve) => {
            releaseWrite = () => {
              store.set(k, v);
              resolve(undefined);
            };
          }),
      );
      const { flow } = await startSignIn();
      const callback = deliverCallback();
      await vi.waitFor(() => expect(secure.set).toHaveBeenCalled());

      const signOut = strategy.signOut();
      await expect(flow).rejects.toThrow(/sign-out/i);
      // The caller has been told the sign-in did not happen, so nothing may
      // act on the token `adopt` has already put in memory.
      releaseWrite();
      await callback;
      expect(strategy.accessToken()).toBeNull();

      realm('unused');
      await signOut;
      expect(revoked()).toEqual(['refresh-1']);
      expect(store.has(REFRESH_TOKEN_KEY)).toBe(false);
    });

    it('a sign-in abandoned inside its digest window opens no browser over the next one', async () => {
      realm('refresh-1');

      // No await between them: the first flow has not reached `browser.open`
      // when the sign-out abandons it and a second flow claims the slot.
      // Carrying on would put a dead flow's login page over the live one.
      const first = strategy.signIn();
      void first.catch(() => undefined);
      const signOut = strategy.signOut();
      const { flow: second } = await startSignIn();
      await signOut;

      await expect(first).rejects.toThrow(/sign-out/i);
      await vi.advanceTimersByTimeAsync(0);
      expect(browser.open).toHaveBeenCalledOnce();

      await deliverCallback();
      await expect(second).resolves.toBeUndefined();
      expect(strategy.accessToken()).not.toBeNull();
    });

    it('a renewal that began before an interactive sign-in cannot end the session it produced', async () => {
      store.set(REFRESH_TOKEN_KEY, 'refresh-1');
      let refuse!: (value: unknown) => void;
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (refuse = resolve)));
      const renewal = strategy.renewNow();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

      // A whole interactive sign-in asked for while that renewal is on the
      // wire. Its refusal drops the stored credential, so it has to be handled
      // before the new session writes one.
      realm('after-sign-in', 'second-session');
      const flow = strategy.signIn();
      const callback = deliverCallback();
      await vi.advanceTimersByTimeAsync(0);

      refuse({ ok: false, status: 400, json: async () => ({}) });
      await renewal;
      await callback;
      await flow;

      expect(strategy.user()()?.username).toBe('second-session');
      expect(store.get(REFRESH_TOKEN_KEY)).toBe('after-sign-in');
    });

    it('a sign-in completed while sign-out waits on the browser survives the sign-out', async () => {
      store.set(REFRESH_TOKEN_KEY, 'refresh-1');
      realm('refresh-2');
      await strategy.renewNow();

      let releaseClose!: () => void;
      browser.close.mockImplementationOnce(() => new Promise<void>((resolve) => (releaseClose = resolve)));
      const signOut = strategy.signOut();
      await vi.waitFor(() => expect(browser.close).toHaveBeenCalled());

      // Asked for while the sign-out is still closing the browser, and before
      // it reads the stored token. Completed there, this session would be the
      // one whose token the sign-out reads, revokes and clears.
      realm('after-sign-in', 'second-session');
      const flow = strategy.signIn();
      const callback = deliverCallback();
      await vi.advanceTimersByTimeAsync(0);

      releaseClose();
      await signOut;
      await callback;
      await flow;

      expect(strategy.user()()?.username).toBe('second-session');
      expect(store.get(REFRESH_TOKEN_KEY)).toBe('after-sign-in');
      expect(revoked()).toEqual(['refresh-2']);
    });

    it('a second sign-in during the code exchange joins the flow rather than opening another browser', async () => {
      let releaseExchange!: (value: unknown) => void;
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (releaseExchange = resolve)));
      const { flow: first } = await startSignIn();
      const state = strategy.pendingState();
      const callback = deliverCallback();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

      // The flow has to keep its slot through the exchange, or this call starts
      // a second flow while `first` is still unsettled.
      const second = strategy.signIn();
      expect(strategy.pendingState()).toBe(state);

      releaseExchange(tokenResponse('refresh-1'));
      await callback;

      await expect(first).resolves.toBeUndefined();
      await expect(second).resolves.toBeUndefined();
      expect(browser.open).toHaveBeenCalledOnce();
      expect(strategy.accessToken()).not.toBeNull();
    });
  });
});

/** Stands in for `@capacitor/browser`; a test fires `browserFinished` with `emit`. */
function fakeBrowserPlugin() {
  const plugin = {
    emit: null as (() => void) | null,
    open: vi.fn<(options: { url: string }) => Promise<void>>(async () => undefined),
    close: vi.fn<() => Promise<void>>(async () => undefined),
    addListener: vi.fn(async (_event: 'browserFinished', handler: () => void) => {
      plugin.emit = handler;
    }),
  };
  return plugin;
}

/** Android's order: `close()` resolves first, and the event follows it. */
function finishLaterOnClose(plugin: ReturnType<typeof fakeBrowserPlugin>, delayMs = 500): void {
  plugin.close.mockImplementation(async () => {
    setTimeout(() => plugin.emit?.(), delayMs);
  });
}

/** Stands in for the plugin: `set` stores JSON under the access named, as the real one does. */
function fakeSecureStoragePlugin() {
  const entries = new Map<string, { data: string; access: KeychainAccess }>();
  return {
    entries,
    getItem: vi.fn(async (key: string) => entries.get(key)?.data ?? null),
    set: vi.fn(async (key: string, data: string, _convertDate: boolean, _sync: boolean, access: KeychainAccess) => {
      entries.set(key, { data: JSON.stringify(data), access });
    }),
    removeItem: vi.fn(async (key: string) => void entries.delete(key)),
  };
}

describe('adaptSecureStorage', () => {
  const moved = { data: '"refresh-1"', access: KeychainAccess.whenUnlockedThisDeviceOnly };
  let plugin: ReturnType<typeof fakeSecureStoragePlugin>;

  beforeEach(() => {
    plugin = fakeSecureStoragePlugin();
  });

  /** An entry as `setItem` left it: the bare token under the plugin's default access. */
  function storeOldForm(token: string): void {
    plugin.entries.set(REFRESH_TOKEN_KEY, { data: token, access: KeychainAccess.whenUnlocked });
  }

  it('writes under a this-device-only access, outside iCloud, and reads the same string back', async () => {
    const store = adaptSecureStorage(plugin);

    await store.set(REFRESH_TOKEN_KEY, 'refresh-1');

    expect(plugin.set).toHaveBeenCalledExactlyOnceWith(
      REFRESH_TOKEN_KEY,
      'refresh-1',
      false,
      false,
      KeychainAccess.whenUnlockedThisDeviceOnly,
    );
    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBe('refresh-1');
    expect(plugin.set).toHaveBeenCalledOnce();
  });

  it('reads a token in the old form as it is, and moves it once', async () => {
    storeOldForm('refresh-1');
    const store = adaptSecureStorage(plugin);

    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBe('refresh-1');
    expect(plugin.entries.get(REFRESH_TOKEN_KEY)).toEqual(moved);

    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBe('refresh-1');
    expect(plugin.set).toHaveBeenCalledOnce();
  });

  it('takes an old token that happens to parse as JSON, but not as a string, for the token', async () => {
    storeOldForm('12345');

    await expect(adaptSecureStorage(plugin).get(REFRESH_TOKEN_KEY)).resolves.toBe('12345');
  });

  it('still returns an old token whose move fails, and moves it on the next read', async () => {
    storeOldForm('refresh-1');
    plugin.set.mockRejectedValueOnce(new Error('keychain is locked'));
    const store = adaptSecureStorage(plugin);

    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBe('refresh-1');
    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBe('refresh-1');

    expect(plugin.entries.get(REFRESH_TOKEN_KEY)).toEqual(moved);
  });

  it('writes nothing for a missing entry or an emptied one', async () => {
    const store = adaptSecureStorage(plugin);
    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBeNull();
    storeOldForm('');
    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBe('');

    expect(plugin.set).not.toHaveBeenCalled();
  });

  it('removes the entry', async () => {
    const store = adaptSecureStorage(plugin);
    await store.set(REFRESH_TOKEN_KEY, 'refresh-1');

    await store.remove(REFRESH_TOKEN_KEY);

    await expect(store.get(REFRESH_TOKEN_KEY)).resolves.toBeNull();
  });
});

describe('adaptBrowser', () => {
  let plugin: ReturnType<typeof fakeBrowserPlugin>;
  let dismissed: ReturnType<typeof vi.fn<() => void>>;
  let comeBack: (() => void) | null;

  beforeEach(() => {
    vi.useFakeTimers();
    plugin = fakeBrowserPlugin();
    dismissed = vi.fn<() => void>();
    comeBack = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function openOn(platform: string) {
    const adapter = adaptBrowser(plugin, platform, {
      onUrlOpen: async (handler) => void (comeBack = () => handler('blueprint://auth/callback')),
    });
    await adapter.onFinished(dismissed);
    await adapter.open({ url: 'https://idp/auth' });
    return adapter;
  }

  it('forwards the user dismissing an open browser', async () => {
    await openOn('android');

    plugin.emit?.();

    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('on Android, holds a close until its own late event arrives and consumes it', async () => {
    const adapter = await openOn('android');
    finishLaterOnClose(plugin);
    let closed = false;

    const closing = adapter.close().then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(closed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await closing;
    expect(dismissed).not.toHaveBeenCalled();
  });

  it('on Android, gives up at the bound, and an event later than that is a dismissal again', async () => {
    const adapter = await openOn('android');
    let closed = false;

    const closing = adapter.close().then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(CLOSE_EVENT_BOUND_MS - 1);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await closing;

    // Nothing is waiting past the bound, so nothing absorbs the event.
    plugin.emit?.();
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('on Android, does not wait when the browser already finished', async () => {
    const adapter = await openOn('android');
    plugin.emit?.();

    await adapter.close();

    expect(plugin.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('on Android, does not wait once the return has cleared the tab, which sends no event', async () => {
    const adapter = await openOn('android');
    comeBack?.();

    await adapter.close();

    expect(plugin.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('on Android, ends a wait already begun when the return reaches the adapter', async () => {
    const adapter = await openOn('android');

    const closing = adapter.close();
    await vi.advanceTimersByTimeAsync(0);
    comeBack?.();
    await closing;

    expect(vi.getTimerCount()).toBe(0);
  });

  it('on Android, waits again for the tab opened after a return', async () => {
    const adapter = await openOn('android');
    comeBack?.();
    await adapter.open({ url: 'https://idp/auth' });
    finishLaterOnClose(plugin);

    const closing = adapter.close();
    await vi.advanceTimersByTimeAsync(CLOSE_EVENT_BOUND_MS);
    await closing;

    expect(dismissed).not.toHaveBeenCalled();
  });

  it('on iOS, never waits: a programmatic close sends no event there', async () => {
    const adapter = await openOn('ios');

    await adapter.close();
    expect(vi.getTimerCount()).toBe(0);

    // On iOS `browserFinished` is only ever the user's own dismissal.
    plugin.emit?.();
    expect(dismissed).toHaveBeenCalledOnce();
  });
});

describe('NativeAuthStrategy over the secure storage adapter', () => {
  it('a sign-out during the launch read does not get the old token written back after it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    const plugin = fakeSecureStoragePlugin();
    plugin.entries.set(REFRESH_TOKEN_KEY, { data: 'refresh-1', access: KeychainAccess.whenUnlocked });
    let releaseRead!: (raw: string) => void;
    plugin.getItem.mockImplementationOnce(() => new Promise((resolve) => (releaseRead = resolve)));
    TestBed.configureTestingModule({
      providers: [
        NativeAuthStrategy,
        { provide: SECURE_STORAGE, useValue: adaptSecureStorage(plugin) },
        {
          provide: SYSTEM_BROWSER,
          useValue: adaptBrowser(fakeBrowserPlugin(), 'ios', { onUrlOpen: async () => undefined }),
        },
        { provide: URL_OPEN_EVENTS, useValue: { onUrlOpen: async () => undefined } },
        { provide: APP_ACTIVE_EVENTS, useValue: { onActive: async () => undefined } },
      ],
    });
    const strategy = TestBed.inject(NativeAuthStrategy);

    const launch = strategy.initialize();
    await vi.waitFor(() => expect(plugin.getItem).toHaveBeenCalledOnce());
    const signOut = strategy.signOut();
    // A macrotask, so a sign-out that did not wait for the read would be done.
    await new Promise((resolve) => setTimeout(resolve));
    releaseRead('refresh-1');
    await Promise.all([launch, signOut]);

    expect(plugin.entries.has(REFRESH_TOKEN_KEY)).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('NativeAuthStrategy over the Android browser adapter', () => {
  let plugin: ReturnType<typeof fakeBrowserPlugin>;
  let strategy: NativeAuthStrategy;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-12T00:00:00Z'));
    plugin = fakeBrowserPlugin();
    const store = new Map<string, string>();

    TestBed.configureTestingModule({
      providers: [
        NativeAuthStrategy,
        {
          provide: SECURE_STORAGE,
          useValue: {
            get: async (k: string) => store.get(k) ?? null,
            set: async (k: string, v: string) => void store.set(k, v),
            remove: async (k: string) => void store.delete(k),
          },
        },
        { provide: SYSTEM_BROWSER, useValue: adaptBrowser(plugin, 'android', { onUrlOpen: async () => undefined }) },
        { provide: URL_OPEN_EVENTS, useValue: { onUrlOpen: async () => undefined } },
        { provide: APP_ACTIVE_EVENTS, useValue: { onActive: async () => undefined } },
      ],
    });
    strategy = TestBed.inject(NativeAuthStrategy);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('the late event from a sign-out’s close does not dismiss the sign-in opened after it (#28)', async () => {
    await strategy.initialize();
    const first = strategy.signIn();
    await vi.waitFor(() => expect(plugin.open).toHaveBeenCalledOnce());
    finishLaterOnClose(plugin);

    const signOut = strategy.signOut();
    const second = strategy.signIn();
    await expect(first).rejects.toThrow(/sign-out/i);
    // Waited for before the clock is moved: without the adapter's wait, the
    // second tab opens while the old tab's event is still to come. `waitFor`
    // advances the fake clock as it polls, which is what lets the waiting
    // close see its event.
    await vi.waitFor(() => expect(plugin.open).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(CLOSE_EVENT_BOUND_MS * 2);
    await signOut;

    // The redeem's own close, finishing at once so its wait costs no clock.
    plugin.close.mockImplementation(async () => plugin.emit?.());
    fetchMock.mockResolvedValue(tokenResponse('refresh-1'));
    await strategy.handleCallback(`blueprint://auth/callback?code=abc&state=${strategy.pendingState()}`);
    await expect(second).resolves.toBeUndefined();
    expect(strategy.accessToken()).not.toBeNull();
  });
});
