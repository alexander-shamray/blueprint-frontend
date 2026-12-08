import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@core/auth/auth.service';
import { CartPersistence } from '@core/cart/cart.persistence';
import { CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { CatalogAvailability } from '@core/catalog/catalog-availability';
import { CartPage } from './cart.page';

const product = (id: string) => ({
  productId: id, name: `Product ${id}`, thumbnailUrl: null,
  amount: 10, currency: 'EUR', publishedAt: '2026-09-10T00:00:00Z', quantityAvailable: null,
});

/**
 * A priced line as the BFF sends one. `lineTotal` is passed in and not derived
 * from the other two: a fixture that multiplied could not tell a page that
 * renders it from one that computes it again.
 */
const quoted = (id: string, amount: number, quantity: number, lineTotal: number) => ({
  productId: id, name: `Product ${id}`, amount, quantity, lineTotal,
});

describe('CartPage', () => {
  let fixture: ComponentFixture<CartPage>;
  let controller: HttpTestingController;
  let store: CartStore;
  const signIn = vi.fn(async () => undefined);
  // Writable, so a test can start a session or hand it to somebody else.
  const session = signal<{ username: string; subject: string } | null>(null);

  beforeEach(async () => {
    session.set({ username: 'demo', subject: 'a' });
    TestBed.configureTestingModule({
      imports: [CartPage],
      providers: [
        // A stub for the route `checkout()` navigates to, so that the navigation
        // does not reject with NG04002 (no route matches).
        provideRouter([{ path: 'tabs/cart/checkout', children: [] }]),
        // The real interceptor, because it opens the 429 window and the page does
        // not: without it nothing here could set the page's rate-limit binding.
        provideHttpClient(withInterceptors([rateLimitInterceptor])),
        provideHttpClientTesting(),
        CartStore,
        { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
        { provide: AuthService, useValue: { signIn, user: () => session, accessToken: () => 't' } },
      ],
    });

    store = TestBed.inject(CartStore);
    store.add(product('p1'));
    store.add(product('p2'));

    fixture = TestBed.createComponent(CartPage);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => controller.verify());

  it('POSTs the lines the cart holds, quantities included, in the selected currency', () => {
    fixture.componentInstance.setQuantity('p1', 3);
    fixture.componentInstance.setCurrency('GBP');
    fixture.componentInstance.getQuote();

    const request = controller.expectOne((r) => r.url.includes('/bff/v1/checkout/quote'));

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      currency: 'GBP',
      lines: [
        { productId: 'p1', quantity: 3 },
        { productId: 'p2', quantity: 1 },
      ],
    });

    request.flush({ currency: 'GBP', lines: [], total: 0, unpriced: [] });
  });

  it('sends only the members the request has, not the listing price the cart holds', () => {
    fixture.componentInstance.getQuote();

    const request = controller.expectOne((r) => r.url.includes('/quote'));

    for (const line of request.request.body.lines) {
      expect(Object.keys(line).sort()).toEqual(['productId', 'quantity']);
    }

    request.flush({ currency: 'EUR', lines: [], total: 0, unpriced: [] });
  });

  it('renders the basket total the BFF sent, never a client-side sum', async () => {
    fixture.componentInstance.setQuantity('p1', 2);
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 2, 8), quoted('p2', 4, 1, 4)],
      // Neither the sum of the amounts (8) nor that of the line totals (12),
      // one of which a page that added up for itself would show.
      total: 99,
      unpriced: [],
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.quote()?.total).toBe(99);
    // The signal alone would pass with the total gone from the template, or
    // labelled as something else.
    expect(fixture.nativeElement.textContent).toContain('Total: €99.00');
  });

  it('renders each line total as the BFF computed it, rather than multiplying', async () => {
    fixture.componentInstance.setQuantity('p1', 2);
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      // 2 × 12.50 is 25 and the fixture says 7, so a page that multiplies for
      // itself fails here.
      lines: [quoted('p1', 12.5, 2, 7), quoted('p2', 4, 1, 4)],
      total: 11,
      unpriced: [],
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent.replace(/\s+/g, ' ');

    expect(text).toContain('2 × €12.50 = €7.00');
    expect(text).not.toContain('= €25.00');
  });

  it('shows a quoted line whose price is zero', async () => {
    // `PublishProductValidator.cs` allows a price of zero, and a truthiness test
    // on it would hide the line as though it had never been quoted.
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 0, 1, 0), quoted('p2', 4, 1, 4)],
      total: 4,
      unpriced: [],
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.quotedLines()['p1']).toBeDefined();
    expect(fixture.nativeElement.textContent.replace(/\s+/g, ' ')).toContain('1 × €0.00 = €0.00');
  });

  it('marks unpriced lines rather than hiding them, and blocks checkout', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4)],
      total: 4,
      unpriced: ['p2'],
    });
    await fixture.whenStable();

    expect(fixture.componentInstance.isUnpriced('p2')).toBe(true);
    expect(fixture.componentInstance.lines()).toHaveLength(2);
    expect(fixture.componentInstance.canCheckout()).toBe(false);
  });

  it('enables checkout when a quote exists with no unpriced lines', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4), quoted('p2', 4, 1, 4)],
      total: 8,
      unpriced: [],
    });
    await fixture.whenStable();

    expect(fixture.componentInstance.canCheckout()).toBe(true);
  });

  it('prompts for sign-in on a 401 instead of showing a raw error', async () => {
    fixture.componentInstance.getQuote();
    controller
      .expectOne((r) => r.url.includes('/quote'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
  });

  it('clears the sign-in banner once the sign-in resolves (#597)', async () => {
    fixture.componentInstance.getQuote();
    controller
      .expectOne((r) => r.url.includes('/quote'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(fixture.componentInstance.error()).toBeNull();
  });

  it('keeps the banner when the sign-in itself fails (#597)', async () => {
    signIn.mockRejectedValueOnce('discovery failed');
    fixture.componentInstance.getQuote();
    controller
      .expectOne((r) => r.url.includes('/quote'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(fixture.componentInstance.error()).not.toBeNull();
  });

  it('clears a refusal banner when another buyer signs in (#597)', async () => {
    fixture.componentInstance.getQuote();
    controller
      .expectOne((r) => r.url.includes('/quote'))
      .flush({ title: 'Unprocessable', status: 422 }, { status: 422, statusText: 'Unprocessable' });
    await fixture.whenStable();
    expect(fixture.componentInstance.error()).not.toBeNull();

    session.set({ username: 'other', subject: 'b' });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.componentInstance.error()).toBeNull();
  });

  it('drops a quote reply that was out when another buyer signed in (#597)', async () => {
    fixture.componentInstance.getQuote();
    const request = controller.expectOne((r) => r.url.includes('/quote'));

    session.set({ username: 'other', subject: 'b' });
    fixture.detectChanges();
    await fixture.whenStable();
    request.flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });

    expect(fixture.componentInstance.error()).toBeNull();
  });

  it('drops a quote reply that lands after another screen changed the basket', async () => {
    fixture.componentInstance.getQuote();
    const request = controller.expectOne((r) => r.url.includes('/quote'));

    // What `ProductsPage.addToCart()` does. The page's generation does not move,
    // so the reply is applied, and only the cart version its request was sent
    // under says that it is stale.
    store.add(product('p3'));

    request.flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4), quoted('p2', 4, 1, 4)],
      total: 8,
      unpriced: [],
    });
    await fixture.whenStable();

    expect(fixture.componentInstance.quote()).toBeNull();
    expect(fixture.componentInstance.canCheckout()).toBe(false);
  });

  it('refuses to hand a stale quote to checkout even if checkout() is called directly', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4), quoted('p2', 4, 1, 4)],
      total: 8,
      unpriced: [],
    });
    await fixture.whenStable();

    // The quote goes stale with no call to this page, and the button's
    // `[disabled]` has not been rendered again when `checkout()` runs.
    store.add(product('p3'));

    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    fixture.componentInstance.checkout();

    expect(TestBed.inject(CheckoutHandoff).quote()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses to hand an unpriced quote to checkout even if checkout() is called directly', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4)],
      total: 4,
      unpriced: ['p2'],
    });
    await fixture.whenStable();

    // The quote is current, so only its unpriced line stands between it and
    // the handoff the guard reads.
    expect(fixture.componentInstance.quote()).not.toBeNull();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    fixture.componentInstance.checkout();

    expect(TestBed.inject(CheckoutHandoff).quote()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('disables Get quote while a 429 window is open', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush(
      { title: 'Too many requests', status: 429 },
      { status: 429, statusText: 'Too Many Requests' },
    );
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.rateLimit.blocked()).toBe(true);

    const getQuote = [...fixture.nativeElement.querySelectorAll('ion-button')].find(
      (el: HTMLElement) => el.textContent?.trim() === 'Get quote',
    );
    expect(getQuote.disabled).toBe(true);
  });

  it('discards a stale quote when a quantity changes', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR', lines: [], total: 8, unpriced: [],
    });
    await fixture.whenStable();

    fixture.componentInstance.setQuantity('p1', 5);

    expect(fixture.componentInstance.quote()).toBeNull();
    expect(fixture.componentInstance.canCheckout()).toBe(false);
  });

  it('drops a getQuote() response that lands after a quantity change already invalidated it', async () => {
    fixture.componentInstance.getQuote();
    const request = controller.expectOne((r) => r.url.includes('/quote'));

    fixture.componentInstance.setQuantity('p1', 5);

    request.flush({ currency: 'EUR', lines: [], total: 8, unpriced: [] });
    await fixture.whenStable();

    expect(fixture.componentInstance.quote()).toBeNull();
    expect(fixture.componentInstance.canCheckout()).toBe(false);
  });

  it('keeps the newer quote when a reply to an older getQuote() lands after it', async () => {
    const page = fixture.componentInstance;
    page.getQuote();
    page.getQuote();
    const [older, newer] = controller.match((r) => r.url.includes('/quote'));

    newer.flush({ currency: 'EUR', lines: [], total: 20, unpriced: [] });
    older.flush({ currency: 'EUR', lines: [], total: 8, unpriced: [] });
    await fixture.whenStable();

    expect(page.quote()?.total).toBe(20);
  });

  it('keeps the newer quote when an older getQuote() fails after it', async () => {
    const page = fixture.componentInstance;
    page.getQuote();
    page.getQuote();
    const [older, newer] = controller.match((r) => r.url.includes('/quote'));

    newer.flush({ currency: 'EUR', lines: [], total: 20, unpriced: [] });
    older.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();

    expect(page.quote()?.total).toBe(20);
    expect(page.error()).toBeNull();
  });

  it('discards a quote when the basket is changed from another screen', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4), quoted('p2', 4, 1, 4)],
      total: 8,
      unpriced: [],
    });
    await fixture.whenStable();

    fixture.componentInstance.checkout();
    const handoff = TestBed.inject(CheckoutHandoff);
    expect(fixture.componentInstance.canCheckout()).toBe(true);
    expect(handoff.quote()).not.toBeNull();

    // What `ProductsPage.addToCart()` does. No method of this page is called, so
    // an invalidation hung off its controls would leave the quote standing, here
    // and in the handoff `quoteGuard` reads.
    store.add(product('p3'));
    fixture.detectChanges();

    expect(fixture.componentInstance.quote()).toBeNull();
    expect(fixture.componentInstance.canCheckout()).toBe(false);
    expect(handoff.quote()).toBeNull();
  });

  it('clears the checkout handoff when a quantity changes after checkout()', async () => {
    fixture.componentInstance.getQuote();
    controller.expectOne((r) => r.url.includes('/quote')).flush({
      currency: 'EUR',
      lines: [quoted('p1', 4, 1, 4), quoted('p2', 4, 1, 4)],
      total: 8,
      unpriced: [],
    });
    await fixture.whenStable();

    fixture.componentInstance.checkout();
    const handoff = TestBed.inject(CheckoutHandoff);
    expect(handoff.quote()).not.toBeNull();

    // `quoteGuard` reads the handoff and not this page.
    fixture.componentInstance.setQuantity('p1', 5);
    expect(handoff.quote()).toBeNull();
  });

  describe('removing, the floor and the empty cart', () => {
    const buttons = (label: string): (HTMLElement & { disabled: boolean })[] =>
      [...fixture.nativeElement.querySelectorAll('ion-button')].filter(
        (el: HTMLElement) => el.textContent?.trim() === label,
      );

    it('removes a line, and the quote with it', async () => {
      fixture.componentInstance.getQuote();
      controller.expectOne((r) => r.url.includes('/quote')).flush({
        currency: 'EUR',
        lines: [quoted('p1', 4, 1, 4), quoted('p2', 4, 1, 4)],
        total: 8,
        unpriced: [],
      });
      await fixture.whenStable();

      fixture.componentInstance.remove('p1');

      expect(store.lines().map((l) => l.productId)).toEqual(['p2']);
      expect(fixture.componentInstance.quote()).toBeNull();
    });

    it('renders both a swipe option and a button per line, whatever the platform', async () => {
      fixture.detectChanges();

      // Which of the two shows is the stylesheet's pointer query, not a
      // platform check: spec §1 property 3 keeps that question out of screens.
      expect(buttons('Remove')).toHaveLength(2);
      expect(fixture.nativeElement.querySelectorAll('ion-item-option')).toHaveLength(2);

      (fixture.nativeElement.querySelector('ion-item-option') as HTMLElement).click();
      expect(store.lines().map((l) => l.productId)).toEqual(['p2']);
    });

    it('floors the quantity at one: − is disabled there and below one changes nothing', async () => {
      fixture.detectChanges();

      expect(buttons('−')[0].disabled).toBe(true);

      fixture.componentInstance.setQuantity('p1', 0);
      expect(store.lines()).toHaveLength(2);
      expect(store.lines()[0].quantity).toBe(1);
    });

    it('shows an empty cart with a way back to Products', async () => {
      store.clear();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(fixture.nativeElement.querySelector('app-empty-state')).not.toBeNull();
      // A click and a navigation, not the attribute: the literal routerLink
      // stays in the DOM even when RouterLink is not imported to act on it.
      const router = TestBed.inject(Router);
      const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
      buttons('Browse products')[0].click();

      expect(navigateByUrl).toHaveBeenCalledTimes(1);
      const target = navigateByUrl.mock.calls[0][0];
      const url = typeof target === 'string' ? target : router.serializeUrl(target);
      expect(url).toBe('/tabs/products');
      expect(buttons('Get quote')).toHaveLength(0);
    });
  });

  describe('availability the listing last showed', () => {
    const level = (productId: string, quantityAvailable: number | null) => ({
      ...product(productId),
      quantityAvailable,
    });
    const warnings = (): string[] =>
      [...fixture.nativeElement.querySelectorAll('[data-testid="availability-warning"]')].map(
        (el: HTMLElement) => el.textContent?.trim() ?? '',
      );

    it('warns on a line that asks for more than the listing showed, and blocks nothing', async () => {
      TestBed.inject(CatalogAvailability).record([level('p1', 1), level('p2', 0)]);
      fixture.componentInstance.setQuantity('p1', 2);
      fixture.detectChanges();

      expect(warnings()).toEqual([
        'Only 1 listed as available. The order may be refused for the rest.',
        'Listed as out of stock. The order may be refused.',
      ]);

      fixture.componentInstance.getQuote();
      controller.expectOne((r) => r.url.includes('/quote')).flush({
        currency: 'EUR',
        lines: [quoted('p1', 4, 2, 8), quoted('p2', 4, 1, 4)],
        total: 12,
        unpriced: [],
      });
      await fixture.whenStable();
      expect(fixture.componentInstance.canCheckout()).toBe(true);
    });

    it('says nothing when the level was never reported or never seen', async () => {
      TestBed.inject(CatalogAvailability).record([level('p1', null)]);
      fixture.componentInstance.setQuantity('p1', 50);
      fixture.detectChanges();

      expect(warnings()).toEqual([]);
    });
  });
});
