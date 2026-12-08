import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisplayError } from './error-mapper';
import { RateLimitWindows } from './rate-limit';

const rateLimited = (seconds: number): DisplayError => ({
  kind: 'rateLimited',
  title: 'Too many requests',
  detail: null,
  retryAfterSeconds: seconds,
});

describe('RateLimitWindows', () => {
  let windows: RateLimitWindows;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({});
    windows = TestBed.inject(RateLimitWindows);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('the window itself', () => {
    it('ticks down once a second and blocks the action until the window closes', () => {
      windows.forPartition('authenticated').open(rateLimited(3));

      expect(windows.authenticated.remaining()).toBe(3);
      expect(windows.authenticated.blocked()).toBe(true);

      vi.advanceTimersByTime(1000);
      expect(windows.authenticated.remaining()).toBe(2);

      vi.advanceTimersByTime(2000);
      expect(windows.authenticated.remaining()).toBe(0);
      // Spec §6's 429 row disables the action for the length of the window, so
      // it is released at the end of it with nothing else happening.
      expect(windows.authenticated.blocked()).toBe(false);

      // Nothing counts on past zero into negative seconds.
      vi.advanceTimersByTime(5000);
      expect(windows.authenticated.remaining()).toBe(0);
    });

    it('counts wall clock, not ticks, so a suspended app does not resume a dead window', () => {
      windows.forPartition('authenticated').open(rateLimited(30));

      // In the background a throttled browser tab fires its interval roughly
      // once a minute, and a suspended Capacitor WebView not at all, so the
      // clock moves 30 seconds here and only one tick follows it.
      vi.setSystemTime(Date.now() + 30_000);
      vi.advanceTimersByTime(1000);

      // Decrementing by one per tick would have this at 29 with the buttons
      // still dead, half a minute after the platform stopped refusing.
      expect(windows.authenticated.remaining()).toBe(0);
      expect(windows.authenticated.blocked()).toBe(false);
    });

    it('opens no window for a Retry-After of zero, and nothing to explain either', () => {
      windows.forPartition('authenticated').open(rateLimited(0));

      expect(windows.authenticated.blocked()).toBe(false);
      // The page that made the request still renders its own mapped error, and
      // no other page has a wait to explain.
      expect(windows.authenticated.refusal()).toBeNull();
    });

    it('ends the window on close, without waiting for the clock', () => {
      windows.forPartition('authenticated').open(rateLimited(30));
      expect(windows.authenticated.blocked()).toBe(true);

      windows.forPartition('authenticated').close();

      expect(windows.authenticated.remaining()).toBe(0);
      expect(windows.authenticated.blocked()).toBe(false);
    });

    it('restarts the window when a second refusal arrives', () => {
      windows.forPartition('authenticated').open(rateLimited(10));
      vi.advanceTimersByTime(4000);
      expect(windows.authenticated.remaining()).toBe(6);

      // The platform's latest word replaces the remainder of the first one.
      windows.forPartition('authenticated').open(rateLimited(20));

      expect(windows.authenticated.remaining()).toBe(20);
    });

    it('ignores a close from before the refusal that is standing', () => {
      const window = windows.forPartition('authenticated');
      // What a request reads as it goes out, before anything is refused.
      const epoch = window.epoch;

      window.open(rateLimited(30));
      // That request's 200 lands. It was admitted before the refusal that is
      // standing, so it is no evidence about the bucket since.
      window.close(epoch);

      expect(windows.authenticated.blocked()).toBe(true);
    });

    it('carries the refusal that opened it, and drops it when the window closes', () => {
      // The countdown can be running because of something the customer did on
      // another tab. Without the refusal, a page with no error of its own would
      // show a disabled button and no reason for it.
      const refusal = rateLimited(30);
      windows.forPartition('authenticated').open(refusal);

      expect(windows.authenticated.refusal()).toBe(refusal);

      vi.advanceTimersByTime(30_000);
      expect(windows.authenticated.refusal()).toBeNull();
    });
  });

  describe('the two partitions', () => {
    it('keeps the catalogue window out of an authenticated refusal', () => {
      // The gateway keeps a bucket per policy (`client-architecture.md` §10), so
      // emptying one says nothing about the other.
      windows.forPartition('authenticated').open(rateLimited(30));

      expect(windows.catalogue.blocked()).toBe(false);
      expect(windows.catalogue.refusal()).toBeNull();
    });

    it('keeps the authenticated window out of a catalogue refusal', () => {
      windows.forPartition('catalogue').open(rateLimited(30));

      expect(windows.authenticated.blocked()).toBe(false);
    });
  });

  it('stops its interval when the injector that owns it is destroyed', () => {
    // Provided in the child and not inherited, so the instance under test takes
    // its `DestroyRef` from the injector this test destroys.
    const injector = createEnvironmentInjector(
      [RateLimitWindows],
      TestBed.inject(EnvironmentInjector),
    );
    const owned = injector.get(RateLimitWindows).forPartition('authenticated');
    owned.open(rateLimited(30));

    injector.destroy();

    vi.advanceTimersByTime(5000);
    expect(owned.remaining()).toBe(0);
    expect(owned.blocked()).toBe(false);
  });
});
