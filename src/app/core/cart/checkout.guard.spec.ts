import { TestBed } from '@angular/core/testing';
import { UrlTree, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProductSummary } from '@core/api/types';
import { CartPersistence } from './cart.persistence';
import { CartStore } from './cart.store';
import { CheckoutHandoff } from './checkout-handoff';
import { checkoutGuard } from './checkout.guard';

const product: ProductSummary = {
  productId: 'p1',
  name: 'Product p1',
  thumbnailUrl: null,
  amount: 10,
  currency: 'EUR',
  publishedAt: '2026-09-10T00:00:00Z',
  quantityAvailable: null,
  unit: 'C62',
  quantityStep: 1,
};

describe('checkoutGuard', () => {
  const run = () => TestBed.runInInjectionContext(() => checkoutGuard(null as never, null as never));
  const expectCart = (): void => {
    const result = run();
    expect(result).toBeInstanceOf(UrlTree);
    expect((result as UrlTree).toString()).toBe('/tabs/cart');
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        CartStore,
        { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
      ],
    });
  });

  it('sends a checkout with no currency chosen back to the cart, as after a reload', () => {
    TestBed.inject(CartStore).add(product);

    expectCart();
  });

  it('sends a checkout with nothing to order back to the cart', () => {
    TestBed.inject(CheckoutHandoff).set('GBP');

    expectCart();
  });

  it('lets a basket with its currency through', () => {
    TestBed.inject(CartStore).add(product);
    TestBed.inject(CheckoutHandoff).set('GBP');

    expect(run()).toBe(true);
  });
});
