import { Component, inject, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Route, RouteReuseStrategy, Router, provideRouter } from '@angular/router';
import { IonTabs, IonicRouteStrategy, provideIonicAngular } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hydrated } from '@shared/testing/hydrated';
import { App } from '../app';
import { MINIMIZE_APP, answerHardwareBack } from './hardware-back';

@Component({ selector: 'app-stand-in', template: '' })
class StandInPage {}

@Component({ selector: 'app-shell', imports: [IonTabs], template: '<ion-tabs />' })
class ShellPage {
  private readonly tabs = viewChild(IonTabs);

  constructor() {
    answerHardwareBack(this.tabs);
  }
}

/** Checkout's guard turns a visitor away once the basket is spent. */
let basket = true;

const page = (path: string): Route => ({ path, component: StandInPage });
const children: Route[] = [
  page('products'),
  page('products/:id'),
  page('cart'),
  {
    ...page('cart/checkout'),
    canActivate: [() => basket || inject(Router).createUrlTree(['/tabs/cart'])],
  },
  page('cart/placed/:id'),
  page('orders'),
  page('orders/:id'),
];

type Handler = (next: () => void) => unknown;

/** One press as Ionic answers it: the highest priority, and a lower one only when that passes it on. */
function press(): void {
  const handlers: { priority: number; handler: Handler }[] = [];
  const register = (priority: number, handler: Handler) => handlers.push({ priority, handler });
  document.dispatchEvent(new CustomEvent('ionBackButton', { detail: { register } }));
  handlers.sort((a, b) => a.priority - b.priority);
  const next = (): void => void handlers.pop()?.handler(next);
  next();
}

describe('the hardware back button', () => {
  const minimize = vi.fn(async () => undefined);
  let app: ComponentFixture<App>;

  const url = (): string => TestBed.inject(Router).url;
  const pages = (): number => app.nativeElement.querySelectorAll('app-stand-in').length;

  async function visit(...addresses: string[]): Promise<void> {
    for (const address of addresses) {
      await TestBed.inject(Router).navigateByUrl(address);
      await app.whenStable();
    }
    await hydrated(app.nativeElement);
  }

  async function backTo(address: string): Promise<void> {
    press();
    await vi.waitFor(() => expect(url()).toBe(address));
    await app.whenStable();
  }

  beforeEach(() => {
    basket = true;
    minimize.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideIonicAngular(),
        provideRouter([{ path: 'tabs', component: ShellPage, children }]),
        { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
        { provide: MINIMIZE_APP, useValue: minimize },
      ],
    });
    app = TestBed.createComponent(App);
    app.autoDetectChanges();
  });

  it('pops checkout to the cart, and destroys it', async () => {
    await visit('/tabs/cart', '/tabs/cart/checkout');
    expect(pages()).toBe(2);

    await backTo('/tabs/cart');

    await vi.waitFor(() => expect(pages()).toBe(1));
  });

  it('takes an order placed past the spent checkout to the cart', async () => {
    await visit('/tabs/cart', '/tabs/cart/checkout');
    basket = false;
    await visit('/tabs/cart/placed/1');

    await backTo('/tabs/cart');
  });

  it('goes to the tab root from a page opened with nothing beneath it', async () => {
    await visit('/tabs/cart', '/tabs/orders/1');

    await backTo('/tabs/orders');
  });

  it('goes to the first tab from the root of another', async () => {
    await visit('/tabs/products', '/tabs/cart');

    await backTo('/tabs/products');
    expect(minimize).not.toHaveBeenCalled();
  });

  it('leaves the app from the first tab, and stays on its page', async () => {
    await visit('/tabs/cart', '/tabs/products');

    press();

    expect(minimize).toHaveBeenCalledOnce();
    expect(url()).toBe('/tabs/products');
  });

  it('pops a product to the list before it leaves the app', async () => {
    await visit('/tabs/products', '/tabs/products/1');

    await backTo('/tabs/products');
    expect(minimize).not.toHaveBeenCalled();
  });

  it('leaves the press to an open sheet', async () => {
    await visit('/tabs/products');
    const dismiss = vi.fn();
    const sheet = (event: Event) => (event as CustomEvent).detail.register(100, dismiss);
    document.addEventListener('ionBackButton', sheet, { once: true });

    press();

    expect(dismiss).toHaveBeenCalledOnce();
    expect(minimize).not.toHaveBeenCalled();
  });

  it('stops answering once the shell is gone', async () => {
    await visit('/tabs/products');
    app.destroy();

    press();

    expect(minimize).not.toHaveBeenCalled();
  });
});
