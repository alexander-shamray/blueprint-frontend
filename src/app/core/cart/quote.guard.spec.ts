import { TestBed } from '@angular/core/testing';
import { UrlTree, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProductSummary } from '@core/api/types';
import { CartPersistence } from './cart.persistence';
import { CartStore } from './cart.store';
import { CheckoutHandoff } from './checkout-handoff';
import { quoteGuard } from './quote.guard';

const product = (id: string): ProductSummary => ({
  productId: id, name: `Product ${id}`, thumbnailUrl: null,
  amount: 10, currency: 'EUR', publishedAt: '2026-09-10T00:00:00Z', quantityAvailable: null,
  unit: 'C62', quantityStep: 1,
});

describe('quoteGuard', () => {
  const run = () =>
    TestBed.runInInjectionContext(() => quoteGuard(null as never, null as never));

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        CartStore,
        { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
      ],
    });
  });

  it('sends a checkout with no quote back to the cart', () => {
    const result = run();

    expect(result).toBeInstanceOf(UrlTree);
    expect((result as UrlTree).toString()).toBe('/tabs/cart');
  });

  it('lets a checkout with a quote through', () => {
    TestBed.inject(CheckoutHandoff).set({
      currency: 'GBP',
      lines: [{
        productId: 'p1', name: 'Widget', amount: 10, quantity: 1, lineTotal: 10,
        unit: 'C62', quantityStep: 1,
      }],
      total: 10, authorisationAmount: 10, unpriced: [],
    });

    expect(run()).toBe(true);
  });

  it('refuses a quote whose basket was changed from another screen', () => {
    const store = TestBed.inject(CartStore);
    store.add(product('p1'));

    TestBed.inject(CheckoutHandoff).set({
      currency: 'GBP',
      lines: [{
        productId: 'p1', name: 'Product p1', amount: 10, quantity: 1, lineTotal: 10,
        unit: 'C62', quantityStep: 1,
      }],
      total: 10, authorisationAmount: 10, unpriced: [],
    });
    expect(run()).toBe(true);

    // The call `ProductsPage.addToCart()` makes, which touches nothing on the
    // cart page. A guard that missed it would show the customer a total priced
    // for a basket they do not have.
    store.add(product('p2'));

    const result = run();
    expect(result).toBeInstanceOf(UrlTree);
    expect((result as UrlTree).toString()).toBe('/tabs/cart');
  });
});
