import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductSummary } from '@core/api/types';
import { CartPersistence } from './cart.persistence';
import { CartStore } from './cart.store';

const WIDGET: ProductSummary = {
  productId: 'p1',
  name: 'Widget',
  thumbnailUrl: null,
  amount: 10,
  currency: 'EUR',
  publishedAt: '2026-09-10T00:00:00Z',
  quantityAvailable: null,
  unit: 'C62',
  quantityStep: 1,
};

describe('CartStore: a write that storage refuses', () => {
  let store: CartStore;
  let write: ReturnType<typeof vi.fn<() => Promise<void>>>;

  beforeEach(() => {
    write = vi.fn(async () => undefined);
    TestBed.configureTestingModule({
      providers: [CartStore, { provide: CartPersistence, useValue: { read: async () => [], write } }],
    });
    store = TestBed.inject(CartStore);
  });

  const flush = async () => {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
  };

  it('is said, until a later write is taken', async () => {
    write.mockRejectedValueOnce(new Error('quota'));
    store.add(WIDGET);
    await flush();
    expect(store.unsaved()).toBe(true);
    expect(store.count()).toBe(1);

    store.add(WIDGET);
    await flush();
    expect(store.unsaved()).toBe(false);
  });

  it('says nothing once a newer write was taken, though its refusal lands last', async () => {
    let refuse = (): void => undefined;
    write.mockReturnValueOnce(new Promise<void>((_resolve, reject) => (refuse = () => reject(new Error('quota')))));
    store.add(WIDGET);
    await flush();
    store.add(WIDGET);
    await flush();

    refuse();
    await flush();
    expect(store.unsaved()).toBe(false);
  });

  it('is forgotten with the basket it was about', async () => {
    write.mockRejectedValueOnce(new Error('quota'));
    store.add(WIDGET);
    await flush();

    store.hold();
    expect(store.unsaved()).toBe(false);
  });
});
