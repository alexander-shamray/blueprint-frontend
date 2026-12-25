import { webcrypto } from 'node:crypto';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import {
  APP_ACTIVE_EVENTS,
  NativeAuthStrategy,
  REFRESH_TOKEN_KEY,
  SECURE_STORAGE,
  SYSTEM_BROWSER,
  URL_OPEN_EVENTS,
} from '@core/auth/native-auth.strategy';
import { DisplayError } from '@core/errors/error-mapper';
import { Refused, ReplayOnce } from './replay-once';

const SIGN_IN: DisplayError = { kind: 'signIn', title: 'Sign in to continue.', detail: null };
const UNSENT: DisplayError = { kind: 'retry', title: 'That was not sent.', detail: null };

function buyer(subject: string): CurrentUser {
  return { username: subject, subject, permissions: [], expiresAt: 0 };
}

describe('ReplayOnce', () => {
  const user = signal<CurrentUser | null>(null);
  const blocked = signal(false);
  const error = signal<DisplayError | null>(null);
  let finish: { resolve: () => void; reject: (reason: unknown) => void }[];
  let send: ReturnType<typeof vi.fn<() => boolean>>;
  let replay: ReplayOnce;

  beforeEach(() => {
    user.set(buyer('a'));
    blocked.set(false);
    error.set(SIGN_IN);
    finish = [];
    send = vi.fn(() => true);
    const auth = {
      user: () => user,
      signIn: () =>
        new Promise<void>((resolve, reject) => {
          finish.push({ resolve, reject });
        }),
    } as unknown as AuthService;
    replay = new ReplayOnce(auth, {
      blocked,
      remaining: signal(0),
      refusal: signal<DisplayError | null>(null),
    });
  });

  const refuse = (overrides: Partial<Refused> = {}): void =>
    replay.signInAndReplay({
      error,
      still: () => true,
      send,
      unsent: () => UNSENT,
      ...overrides,
    });

  /** Completes the nth sign-in, and lets its continuation run. */
  const signedIn = async (n = 0): Promise<void> => {
    finish[n].resolve();
    await Promise.resolve();
  };

  it('sends again once the sign-in completes, and not before', async () => {
    refuse();
    expect(send).not.toHaveBeenCalled();

    await signedIn();
    expect(send).toHaveBeenCalledOnce();
    // The banner is the new send's to replace, by its own reply.
    expect(error()).toBe(SIGN_IN);
  });

  it.each([
    ['somebody else completes the sign-in', 'a', 'b'],
    ['nobody is signed in after it', 'a', null],
    ['nobody was signed in when it was refused', null, 'a'],
    ['nobody is signed in on either side', null, null],
  ])('sends nothing and leaves the banner when %s', async (_case, before, after) => {
    user.set(before === null ? null : buyer(before));
    refuse();
    user.set(after === null ? null : buyer(after));

    await signedIn();

    expect(send).not.toHaveBeenCalled();
    expect(error()).toBe(SIGN_IN);
  });

  it('sends nothing once the page has moved past what was refused', async () => {
    let current = true;
    refuse({ still: () => current });
    current = false;

    await signedIn();

    expect(send).not.toHaveBeenCalled();
    expect(error()).toBe(SIGN_IN);
  });

  it('replays once when two sign-ins are pending, and says the second sent nothing', async () => {
    refuse();
    refuse();

    await signedIn(0);
    await signedIn(1);

    expect(send).toHaveBeenCalledOnce();
    expect(error()).toBe(UNSENT);
  });

  it('replays again once re-armed', async () => {
    refuse();
    await signedIn(0);
    replay.rearm();
    refuse();
    await signedIn(1);

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('leaves a re-arm made while the replay was being sent standing', async () => {
    send.mockImplementationOnce(() => {
      replay.rearm();
      return true;
    });
    refuse();
    await signedIn(0);
    refuse();
    await signedIn(1);

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('holds each key to its own replay, and re-arms them together', async () => {
    refuse({ key: 'x' });
    refuse({ key: 'y' });
    await signedIn(0);
    await signedIn(1);
    expect(send).toHaveBeenCalledTimes(2);

    refuse({ key: 'x' });
    await signedIn(2);
    expect(send).toHaveBeenCalledTimes(2);

    replay.rearmAll();
    refuse({ key: 'x' });
    refuse({ key: 'y' });
    await signedIn(3);
    await signedIn(4);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('keeps the replay owed, and says so, when the page refused to send', async () => {
    send.mockReturnValueOnce(false);
    refuse();
    await signedIn(0);
    expect(error()).toBe(UNSENT);

    error.set(SIGN_IN);
    refuse();
    await signedIn(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('asks nothing of an open window, drops the banner for its countdown, and keeps the replay', async () => {
    refuse();
    blocked.set(true);
    await signedIn(0);
    expect(send).not.toHaveBeenCalled();
    expect(error()).toBeNull();

    blocked.set(false);
    refuse();
    await signedIn(1);
    expect(send).toHaveBeenCalledOnce();
  });

  it('leaves a banner that is no longer the 401 own', async () => {
    const newer: DisplayError = { kind: 'validation', title: 'Not valid.', detail: null };
    send.mockReturnValue(false);
    refuse();
    error.set(newer);

    await signedIn();

    expect(error()).toBe(newer);
  });

  it('shows a sign-in that failed, a bare string included, and keeps the replay', async () => {
    refuse();
    finish[0].reject('discovery failed');
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    expect(error()?.kind).toBe('retry');

    refuse();
    await signedIn(1);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe('ReplayOnce over the native strategy', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-12T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('replays a command refused on an expired token with no login page, from the stored credential (#980)', async () => {
    const store = new Map([[REFRESH_TOKEN_KEY, 'refresh-1']]);
    const open = vi.fn(async () => undefined);
    const accessToken = (): string =>
      ['{}', JSON.stringify({ sub: 'a', exp: Math.floor(Date.now() / 1000) + 300 }), ''].map(btoa).join('.');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ access_token: accessToken(), refresh_token: 'next' }) })),
    );
    TestBed.configureTestingModule({
      providers: [
        NativeAuthStrategy,
        {
          provide: SECURE_STORAGE,
          useValue: {
            get: async (key: string) => store.get(key) ?? null,
            set: async (key: string, value: string) => void store.set(key, value),
            remove: async (key: string) => void store.delete(key),
          },
        },
        {
          provide: SYSTEM_BROWSER,
          useValue: { open, close: async () => undefined, onFinished: async () => undefined },
        },
        { provide: URL_OPEN_EVENTS, useValue: { onUrlOpen: async () => undefined } },
        { provide: APP_ACTIVE_EVENTS, useValue: { onActive: async () => undefined } },
      ],
    });
    const auth = TestBed.inject(NativeAuthStrategy);
    await auth.initialize();
    const refusedToken = auth.accessToken();
    // The clock moves and no timer runs, as over a suspended web view.
    vi.setSystemTime(Date.now() + 10 * 60_000);

    const sent: (string | null)[] = [];
    new ReplayOnce(auth, {
      blocked: signal(false),
      remaining: signal(0),
      refusal: signal<DisplayError | null>(null),
    }).signInAndReplay({
      error: signal<DisplayError | null>(SIGN_IN),
      still: () => true,
      send: () => sent.push(auth.accessToken()) > 0,
      unsent: () => UNSENT,
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    expect(open).not.toHaveBeenCalled();
    expect(sent[0]).not.toBeNull();
    expect(sent[0]).not.toBe(refusedToken);
  });
});
