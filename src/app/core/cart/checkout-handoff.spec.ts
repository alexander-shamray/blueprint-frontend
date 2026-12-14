import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProductSummary, QuoteResponse } from '@core/api/types';
import { CartPersistence } from './cart.persistence';
import { CartStore } from './cart.store';
import { CheckoutHandoff } from './checkout-handoff';

const product = (id: string): ProductSummary => ({
  productId: id, name: `Product ${id}`, thumbnailUrl: null,
  amount: 10, currency: 'EUR', publishedAt: '2026-09-10T00:00:00Z', quantityAvailable: null,
  unit: 'C62', quantityStep: 1,
});

const quote: QuoteResponse = {
  currency: 'EUR',
  lines: [{
    productId: 'p1', name: 'Product p1', amount: 10, quantity: 1, lineTotal: 10,
    unit: 'C62', quantityStep: 1,
  }],
  total: 10,
  authorisationAmount: 10,
  unpriced: [],
};

describe('CheckoutHandoff', () => {
  let handoff: CheckoutHandoff;
  let store: CartStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        CartStore,
        { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
      ],
    });

    store = TestBed.inject(CartStore);
    handoff = TestBed.inject(CheckoutHandoff);
    store.add(product('p1'));
  });

  it('hands back the quote it was given', () => {
    handoff.set(quote);

    expect(handoff.quote()).toBe(quote);
  });

  it('does not invalidate a quote the moment it is set', () => {
    // The version has moved since the handoff was built, so a stamp of any
    // version but the current one reads as stale at once.
    store.add(product('p2'));
    handoff.set(quote);

    expect(handoff.quote()).toBe(quote);
  });

  it('reports no quote once the basket has been mutated from anywhere', () => {
    handoff.set(quote);

    // The call `ProductsPage.addToCart()` makes, from a screen that knows
    // nothing about quotes.
    store.add(product('p2'));

    expect(handoff.quote()).toBeNull();
  });

  it('reports no quote after the basket is emptied', () => {
    handoff.set(quote);

    store.clear();

    expect(handoff.quote()).toBeNull();
  });

  it('leaves a quote alone when a mutator changed nothing', () => {
    handoff.set(quote);

    store.setQuantity('not-in-the-cart', 4);

    expect(handoff.quote()).toBe(quote);
  });

  it('clear() still works on its own, for the currency change the store cannot see', () => {
    handoff.set(quote);

    handoff.clear();

    expect(handoff.quote()).toBeNull();
  });
});
