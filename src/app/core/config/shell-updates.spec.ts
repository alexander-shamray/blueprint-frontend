import { DOCUMENT } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationStart, Router } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { OnlineStatus } from '@core/network/online-status';
import { ShellUpdates } from './shell-updates';

const CUSTOMER: CurrentUser = {
  username: 'demo',
  subject: 'subject-demo',
  permissions: [],
  expiresAt: 4_102_444_800,
};

function setup(options: { enabled: boolean; online?: boolean; signedIn?: boolean }) {
  const versions = new Subject<{ type: string }>();
  const routerEvents = new Subject<unknown>();
  const updates = {
    isEnabled: options.enabled,
    versionUpdates: versions.asObservable(),
    activateUpdate: vi.fn(() => Promise.resolve(true)),
    checkForUpdate: vi.fn(() => Promise.resolve(false)),
  };
  const online = signal(options.online ?? true);
  const assign = vi.fn();
  const user = signal<CurrentUser | null>(options.signedIn ? CUSTOMER : null);
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user: () => user.asReadonly() } },
      { provide: SwUpdate, useValue: updates },
      { provide: Router, useValue: { events: routerEvents.asObservable() } },
      { provide: OnlineStatus, useValue: { online: online.asReadonly() } },
      // The service reads `document.location`; a stand-in records the load.
      { provide: DOCUMENT, useValue: { location: { assign } } },
    ],
  });
  const shell = TestBed.inject(ShellUpdates);
  return { shell, versions, routerEvents, updates, online, assign, user };
}

const navigateTo = (url: string) => new NavigationStart(1, url);

describe('ShellUpdates', () => {
  it('does nothing without a worker', () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: false });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/products'));

    expect(updates.checkForUpdate).not.toHaveBeenCalled();
    expect(updates.activateUpdate).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('leaves the running shell alone until a navigation', () => {
    const { versions, updates, assign } = setup({ enabled: true });
    versions.next({ type: 'VERSION_READY' });

    expect(updates.activateUpdate).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('activates the newer shell when the user next goes to the products tab, and loads it fresh', async () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: true });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/products'));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/tabs/products'));
    expect(updates.activateUpdate).toHaveBeenCalledTimes(1);
  });

  it('does not take it while somebody is signed in, since the load would end the session', () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: true, signedIn: true });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/products'));

    expect(updates.activateUpdate).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps a shell it refused, and takes it at products once nobody is signed in', async () => {
    const { versions, routerEvents, updates, assign, user } = setup({
      enabled: true,
      signedIn: true,
    });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/products'));
    expect(updates.activateUpdate).not.toHaveBeenCalled();

    user.set(null);
    routerEvents.next(navigateTo('/tabs/products'));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/tabs/products'));
    expect(updates.activateUpdate).toHaveBeenCalledTimes(1);
  });

  it('does not take it on the way into checkout, where the quote lives only in memory', () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: true });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/cart/checkout'));

    expect(updates.activateUpdate).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it.each([
    '/tabs/cart',
    '/tabs/cart/placed/abc',
    '/tabs/orders',
    '/tabs/publish',
    '/tabs/account',
    '/tabs/products/p1',
    '/tabs/productsx',
  ])('does not take it at %s: only the products tab root is a safe landing', (url) => {
    const { versions, routerEvents, updates } = setup({ enabled: true });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo(url));

    expect(updates.activateUpdate).not.toHaveBeenCalled();
  });

  it.each(['/tabs/products', '/tabs/products/', '/tabs/products?q=lamp', '/tabs/products#top'])(
    'takes it at %s',
    async (url) => {
      const { versions, routerEvents, assign } = setup({ enabled: true });
      versions.next({ type: 'VERSION_READY' });
      routerEvents.next(navigateTo(url));

      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(url));
    },
  );

  it('keeps waiting through the screens that must not be reloaded, then takes it at products', async () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: true });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/cart/checkout'));
    routerEvents.next(navigateTo('/tabs/cart'));
    expect(updates.activateUpdate).not.toHaveBeenCalled();

    routerEvents.next(navigateTo('/tabs/products'));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/tabs/products'));
  });

  it('ignores a navigation when no newer shell is waiting', () => {
    const { routerEvents, updates, assign } = setup({ enabled: true });
    routerEvents.next(navigateTo('/tabs/products'));

    expect(updates.activateUpdate).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('takes a waiting shell once, not at every later visit to products', async () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: true });
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/products'));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    routerEvents.next(navigateTo('/tabs/products'));

    expect(updates.activateUpdate).toHaveBeenCalledTimes(1);
  });

  it('ignores a version event that is not a ready one', () => {
    const { versions, routerEvents, updates } = setup({ enabled: true });
    versions.next({ type: 'VERSION_DETECTED' });
    routerEvents.next(navigateTo('/tabs/products'));

    expect(updates.activateUpdate).not.toHaveBeenCalled();
  });

  it('asks for an update at start and again when the connection returns', async () => {
    const { updates, online } = setup({ enabled: true });
    TestBed.tick();
    expect(updates.checkForUpdate).toHaveBeenCalledTimes(1);

    online.set(false);
    TestBed.tick();
    expect(updates.checkForUpdate).toHaveBeenCalledTimes(1);

    online.set(true);
    TestBed.tick();
    expect(updates.checkForUpdate).toHaveBeenCalledTimes(2);
  });

  it('asks nothing while it starts offline, and once when the connection first arrives', () => {
    const { updates, online } = setup({ enabled: true, online: false });
    TestBed.tick();
    expect(updates.checkForUpdate).not.toHaveBeenCalled();

    online.set(true);
    TestBed.tick();
    expect(updates.checkForUpdate).toHaveBeenCalledTimes(1);
  });

  it('tries a shell that failed to activate again at the next visit', async () => {
    const { versions, routerEvents, updates, assign } = setup({ enabled: true });
    updates.activateUpdate.mockRejectedValueOnce(new Error('the worker is gone'));
    versions.next({ type: 'VERSION_READY' });
    routerEvents.next(navigateTo('/tabs/products'));
    await vi.waitFor(() => expect(updates.activateUpdate).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve));
    expect(assign).not.toHaveBeenCalled();

    routerEvents.next(navigateTo('/tabs/products'));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/tabs/products'));
  });
});
