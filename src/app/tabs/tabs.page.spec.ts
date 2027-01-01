import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from '@core/auth/auth.service';
import { CartPersistence } from '@core/cart/cart.persistence';
import { AssistantStore } from '@features/assistant/assistant.store';
import { hydrated, ionicHosts } from '@shared/testing/hydrated';
import { TabsPage } from './tabs.page';

// Each `ion-*` host is a lazy Stencil component, still loading its chunk when
// `detectChanges` returns. A chunk that lands after a short file has ended makes
// Vitest exit 1 on a teardown error with every test passing, so `mount` waits.
// `hydrated()` only warns of a host it gives up on, and asserting the class is
// what fails the test.
async function mount(
  permissions: readonly string[],
  signedIn = false,
  assistant = false,
): Promise<ComponentFixture<TabsPage>> {
  TestBed.resetTestingModule();
  const user = signedIn ? signal({ username: 'demo', subject: 's', permissions, expiresAt: 0 }) : signal(null);
  TestBed.configureTestingModule({
    imports: [TabsPage],
    providers: [
      provideRouter([]),
      {
        provide: AuthService,
        useValue: {
          hasPermission: (n: string) => permissions.includes(n),
          user: () => user,
        },
      },
      // `TabsPage` injects `CartStore` for its badge. The store's own persistence
      // is Capacitor Preferences, which here is a localStorage every case shares.
      // Nothing in this file calls `restore()`, and the stub keeps a case that
      // does from reading what another one left.
      { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
      // The real store reads the BFF. What the shell asks of it is only whether
      // the entry point renders, which is `available`.
      {
        provide: AssistantStore,
        useValue: {
          available: signal(assistant),
          navigated: signal(0),
          setVisible: () => undefined,
        },
      },
    ],
  });

  const fixture = TestBed.createComponent(TabsPage);
  fixture.detectChanges();
  await hydrated(fixture.nativeElement);
  expect(ionicHosts(fixture.nativeElement).filter((host) => !host.classList.contains('hydrated'))).toEqual([]);
  return fixture;
}

describe('TabsPage', () => {
  // The subject is `mount`. Its own check passes over a page where `ionicHosts`
  // finds nothing to wait for, so this case asks that there are hosts.
  it('finishes hydrating every Ionic host before a test asserts', async () => {
    const hosts = ionicHosts((await mount([])).nativeElement);

    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.filter((host) => !host.classList.contains('hydrated'))).toEqual([]);
  });

  it('shows three tabs to a signed-out visitor', async () => {
    const tabs = (await mount([])).nativeElement.querySelectorAll('ion-tab-button');

    expect([...tabs].map((t: Element) => t.getAttribute('tab'))).toEqual(['products', 'cart', 'account']);
  });

  it('adds History for anyone signed in, permissions or none — the read asks for a session only', async () => {
    const tabs = (await mount([], true)).nativeElement.querySelectorAll('ion-tab-button');

    expect([...tabs].map((t: Element) => t.getAttribute('tab'))).toEqual(['products', 'cart', 'orders', 'account']);
  });

  it('adds Packing for whoever holds orders:fulfil, and for nobody else', async () => {
    const tabsOf = async (permission: string) => {
      const root: HTMLElement = (await mount([permission], true)).nativeElement;
      return [...root.querySelectorAll('ion-tab-button')].map((t) => t.getAttribute('tab'));
    };

    expect(await tabsOf('orders:fulfil')).toContain('packing');
    expect(await tabsOf('orders:write')).not.toContain('packing');
  });

  it('offers the assistant only while the store says it is available (#326)', async () => {
    const off = (await mount([], true)).nativeElement as HTMLElement;
    expect(off.querySelector('[data-testid="assistant-open"]')).toBeNull();

    const on = (await mount([], true, true)).nativeElement as HTMLElement;
    expect(on.querySelector('app-assistant-entry [data-testid="assistant-open"]')).not.toBeNull();
  });

  it('carries the offline banner above the pages, in the top slot (#99)', async () => {
    const banner = (await mount([])).nativeElement.querySelector('app-offline-banner');

    expect(banner).not.toBeNull();
    expect(banner?.getAttribute('slot')).toBe('top');
  });

  it('answers the hardware back button before Ionic does', async () => {
    await mount([]);
    const priorities: number[] = [];
    const register = (priority: number) => priorities.push(priority);

    document.dispatchEvent(new CustomEvent('ionBackButton', { detail: { register } }));

    // Ionic's own pop is at 0, and what it finds to pop is `hardware-back.spec.ts`'s.
    expect(priorities.some((priority) => priority > 0)).toBe(true);
  });

  describe('focus on entering a page (#240)', () => {
    // Dispatched as Ionic does it, on the page element with `bubbles: false`. A
    // bubbling event, or a direct call of the function, would pass over a
    // listener that never hears the event in a browser.
    function enter(page: HTMLElement) {
      page.dispatchEvent(new CustomEvent('ionViewDidEnter', { bubbles: false }));
    }

    function mountPage(): HTMLElement {
      const page = document.createElement('div');
      page.className = 'ion-page';
      const header = document.createElement('ion-header');
      header.append(document.createElement('ion-title'));
      page.append(header);
      document.body.append(page);
      return page;
    }

    afterEach(() => {
      document.body.querySelectorAll('div.ion-page').forEach((page) => page.remove());
    });

    it('focuses the title of the second page entered, and leaves the first alone', async () => {
      await mount([]);
      const first = mountPage();
      const second = mountPage();

      enter(first);
      expect(document.activeElement).not.toBe(first.querySelector('ion-title'));

      enter(second);
      expect(document.activeElement).toBe(second.querySelector('ion-title'));
    });

    it('stops listening once the shell is destroyed', async () => {
      const fixture = await mount([]);
      const page = mountPage();
      enter(page);
      fixture.destroy();

      enter(page);

      expect(document.activeElement).not.toBe(page.querySelector('ion-title'));
    });
  });

  it('adds the publish tab for a holder of catalog:write', async () => {
    const tabs = (await mount(['catalog:write'], true)).nativeElement.querySelectorAll('ion-tab-button');

    expect([...tabs].map((t: Element) => t.getAttribute('tab'))).toEqual([
      'products',
      'cart',
      'orders',
      'publish',
      'account',
    ]);
  });
});
