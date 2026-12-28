import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductSummary } from '@core/api/types';
import { CartPersistence } from './cart.persistence';
import { CartStore } from './cart.store';

const product = (id: string, name = 'Thing', amount = 10): ProductSummary => ({
  productId: id,
  name,
  thumbnailUrl: null,
  amount,
  currency: 'EUR',
  publishedAt: '2026-09-10T00:00:00Z',
  quantityAvailable: null,
  unit: 'C62',
  quantityStep: 1,
});

const RESTORED = {
  productId: 'p9',
  name: 'Restored',
  amount: 3,
  currency: 'GBP',
  quantity: 4,
  unit: 'C62',
  quantityStep: 1,
};

describe('CartStore', () => {
  let store: CartStore;
  let write: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    write = vi.fn(async () => undefined);
    TestBed.configureTestingModule({
      providers: [CartStore, { provide: CartPersistence, useValue: { read: async () => [], write } }],
    });
    store = TestBed.inject(CartStore);
  });

  it('starts empty', () => {
    expect(store.isEmpty()).toBe(true);
    expect(store.count()).toBe(0);
  });

  describe('version', () => {
    // The counter checkout compares its quote against.
    it('moves on every mutation that changes the basket', () => {
      const versions = [store.version()];

      store.add(product('p1'));
      versions.push(store.version());
      store.add(product('p1'));
      versions.push(store.version());
      store.setQuantity('p1', 5);
      versions.push(store.version());
      store.remove('p1');
      versions.push(store.version());
      store.add(product('p2'));
      versions.push(store.version());
      store.clear();
      versions.push(store.version());

      // That it moved, and not by how much: callers compare versions, they do
      // not count them.
      expect(versions.every((v, i) => i === 0 || v > versions[i - 1])).toBe(true);
    });

    it('moves when a restore replaces the basket wholesale', async () => {
      // When another tab's write brings the restore, this is what drops a quote
      // standing in this tab.
      const before = store.version();

      await store.restore();

      expect(store.version()).toBeGreaterThan(before);
    });

    it('does not move when a mutator changed nothing', () => {
      store.add(product('p1'));
      const before = store.version();

      // A product the cart does not hold, as a UI with a stale reference asks.
      store.setQuantity('p2', 3);

      expect(store.version()).toBe(before);
    });
  });

  it('adds a product as a line of quantity one', () => {
    store.add(product('p1', 'Widget', 12.5));

    expect(store.lines()).toEqual([
      {
        productId: 'p1',
        name: 'Widget',
        amount: 12.5,
        currency: 'EUR',
        quantity: 1,
        unit: 'C62',
        quantityStep: 1,
      },
    ]);
  });

  it('adding the same product again raises the quantity rather than duplicating the line', () => {
    store.add(product('p1'));
    store.add(product('p1'));

    expect(store.lines()).toHaveLength(1);
    expect(store.lines()[0].quantity).toBe(2);
    expect(store.count()).toBe(2);
  });

  it('adds several at once when asked, onto a line that already exists', () => {
    store.add(product('p1'));
    store.add(product('p1'), 3);

    expect(store.lines()).toHaveLength(1);
    expect(store.lines()[0].quantity).toBe(4);
  });

  it('adds nothing for a quantity below one, and moves no version', () => {
    store.add(product('p1'));
    const before = store.version();

    store.add(product('p1'), 0);
    store.add(product('p2'), -1);

    expect(store.lines()).toHaveLength(1);
    expect(store.lines()[0].quantity).toBe(1);
    expect(store.version()).toBe(before);
  });

  it('setting a quantity of zero removes the line', () => {
    store.add(product('p1'));
    store.setQuantity('p1', 0);

    expect(store.lines()).toEqual([]);
  });

  it('refuses a negative quantity', () => {
    store.add(product('p1'));
    store.setQuantity('p1', -3);

    expect(store.lines()).toEqual([]);
  });

  it('setQuantity for a productId not in the cart is a no-op and does not persist', () => {
    // `map` allocates a new array even when nothing matches, so without an
    // early return this call would write unchanged lines.
    store.add(product('p1'));
    TestBed.tick();
    write.mockClear();

    store.setQuantity('missing', 5);
    TestBed.tick();

    expect(store.lines()).toEqual([
      {
        productId: 'p1',
        name: 'Thing',
        amount: 10,
        currency: 'EUR',
        quantity: 1,
        unit: 'C62',
        quantityStep: 1,
      },
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it('persists on every change', () => {
    store.add(product('p1'));
    // The effect is scheduled, not run on the signal write, and a bare
    // `await Promise.resolve()` flushes it only by luck. `TestBed.tick()` runs
    // it synchronously, and there is no fixture here to wait on.
    TestBed.tick();

    expect(write).toHaveBeenCalledWith([
      {
        productId: 'p1',
        name: 'Thing',
        amount: 10,
        currency: 'EUR',
        quantity: 1,
        unit: 'C62',
        quantityStep: 1,
      },
    ]);
  });

  it('restores what was persisted', async () => {
    const stored = [RESTORED];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [CartStore, { provide: CartPersistence, useValue: { read: async () => stored, write } }],
    });

    const restored = TestBed.inject(CartStore);
    await restored.restore();

    expect(restored.lines()).toEqual(stored);
    expect(restored.count()).toBe(4);
  });

  it('restores an empty cart, and boots, when storage refuses the read (#660)', async () => {
    // `restore()` is an app initializer, so a rejection here would abandon
    // bootstrap. The real persistence, over a storage that throws.
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [CartStore, CartPersistence] });
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('unavailable');
    });

    const restored = TestBed.inject(CartStore);
    try {
      await expect(restored.restore()).resolves.toBeUndefined();
    } finally {
      getItem.mockRestore();
    }

    expect(restored.lines()).toEqual([]);
  });

  it('restoring does not write back what it just read', async () => {
    const stored = [RESTORED];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [CartStore, { provide: CartPersistence, useValue: { read: async () => stored, write } }],
    });

    const restored = TestBed.inject(CartStore);
    await restored.restore();
    TestBed.tick();

    expect(write).not.toHaveBeenCalled();
  });

  it('a genuine change made after restore but before the effect flushes still persists', async () => {
    // The guard may suppress only the restore's own echo. A flag saying that a
    // restore is pending would swallow this change with it.
    const stored = [RESTORED];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [CartStore, { provide: CartPersistence, useValue: { read: async () => stored, write } }],
    });

    const restored = TestBed.inject(CartStore);
    await restored.restore();
    // No `TestBed.tick()` here: the effect the restore scheduled must still be
    // pending when the change below is made.
    restored.setQuantity('p9', 7);
    TestBed.tick();

    expect(write).toHaveBeenCalledWith([{ ...stored[0], quantity: 7 }]);
  });

  it("reads back another tab's cart, so this tab's next write keeps its lines", async () => {
    // Two tabs are two stores over one storage; the `storage` event is what
    // the browser fires in the tab that did not write.
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [CartStore, CartPersistence] });
    const persistence = TestBed.inject(CartPersistence);
    const here = TestBed.inject(CartStore);
    const before = here.version();

    await persistence.write([
      {
        productId: 'p1',
        name: 'Thing',
        amount: 10,
        currency: 'EUR',
        quantity: 1,
        unit: 'C62',
        quantityStep: 1,
      },
    ]);
    window.dispatchEvent(new StorageEvent('storage', { key: localStorage.key(0) }));

    await vi.waitFor(() => expect(here.count()).toBe(1));
    // A quote standing here was priced for the basket just replaced.
    expect(here.version()).toBeGreaterThan(before);
    localStorage.clear();
  });

  it('leaves the cart alone when another entry changes in another tab', async () => {
    const before = store.version();

    window.dispatchEvent(new StorageEvent('storage', { key: 'somebody.else' }));
    await Promise.resolve();

    expect(store.version()).toBe(before);
  });

  it('clear empties the cart and persists the emptiness', () => {
    store.add(product('p1'));
    store.clear();
    TestBed.tick();

    expect(store.lines()).toEqual([]);
    expect(write).toHaveBeenLastCalledWith([]);
  });

  describe('take (#1001)', () => {
    it('takes what an order held by product and quantity, and persists what is left', () => {
      store.add(product('p1'));
      store.add(product('p2'), 3);
      store.add(product('p3'));

      store.take([
        { productId: 'p1', quantity: 1 },
        { productId: 'p2', quantity: 2 },
      ]);
      TestBed.tick();

      expect(store.lines().map(({ productId, quantity }) => [productId, quantity])).toEqual([
        ['p2', 1],
        ['p3', 1],
      ]);
      expect(write).toHaveBeenLastCalledWith(store.lines());
    });

    it('drops a line that now holds less than was ordered', () => {
      store.add(product('p1'), 3);
      store.setQuantity('p1', 1);

      store.take([{ productId: 'p1', quantity: 3 }]);

      expect(store.isEmpty()).toBe(true);
    });

    it('leaves a measured remainder on the step', () => {
      store.add({ ...product('p1'), unit: 'KGM', quantityStep: 0.1 }, 0.3);

      store.take([{ productId: 'p1', quantity: 0.1 }]);

      expect(store.lines()[0].quantity).toBe(0.2);
    });

    it('changes nothing when the cart holds none of it', () => {
      store.add(product('p1'));
      const before = store.version();

      store.take([{ productId: 'p2', quantity: 1 }]);

      expect(store.version()).toBe(before);
    });
  });

  it('a bare flush with no restore() and no mutation must not persist', () => {
    // The effect is scheduled at construction, so its first flush can land
    // while a slow `restore()` is still reading. Anything it writes then
    // replaces the stored cart, while the one on screen comes out right.
    TestBed.tick();

    expect(write).not.toHaveBeenCalled();
  });

  it('a cart the user emptied via clear() still persists, even though it is value-identical to the state the store was born with', () => {
    // The first flush is forced and the spy not cleared after it, so both
    // writes are counted: with no guard there are two. A guard on emptiness
    // would silence the second as well, and an emptied cart would come back
    // full on the next reload.
    TestBed.tick();

    store.add(product('p1'));
    store.clear();
    TestBed.tick();

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith([]);
  });

  describe('hold (#728)', () => {
    const stored = [{ productId: 'p9', name: 'Theirs', amount: 5, currency: 'EUR', quantity: 2 }];
    let read: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      TestBed.resetTestingModule();
      write = vi.fn(async () => undefined);
      read = vi.fn(async () => stored);
      TestBed.configureTestingModule({
        providers: [CartStore, { provide: CartPersistence, useValue: { read, write } }],
      });
      store = TestBed.inject(CartStore);
    });

    it('empties the screen without writing, and drops a standing quote', async () => {
      await store.restore();
      const before = store.version();

      store.hold();
      TestBed.tick();

      expect(store.held()).toBe(true);
      expect(store.isEmpty()).toBe(true);
      expect(store.version()).toBeGreaterThan(before);
      expect(write).not.toHaveBeenCalled();
    });

    it('changes nothing for a mutator or a restore while held', async () => {
      store.hold();
      const before = store.version();

      store.add(product('p1'));
      store.setQuantity('p9', 7);
      store.clear();
      // An order placed here that lands after the hold: CheckoutPage.spendQuote.
      store.take([{ productId: 'p9', quantity: 2 }]);
      await store.restore();
      TestBed.tick();

      expect(store.isEmpty()).toBe(true);
      expect(store.version()).toBe(before);
      expect(write).not.toHaveBeenCalled();
    });

    it('reads the stored basket back on release, writing nothing', async () => {
      store.hold();

      await store.release();
      TestBed.tick();

      expect(store.held()).toBe(false);
      expect(store.lines()).toEqual(stored);
      expect(write).not.toHaveBeenCalled();
    });

    it('lets a hold taken while a release reads win', async () => {
      store.hold();

      const release = store.release();
      store.hold();
      await release;

      expect(store.held()).toBe(true);
      expect(store.isEmpty()).toBe(true);
    });

    it('ends a hold on discard, writing the emptied basket, and no release refills it', async () => {
      store.hold();

      const release = store.release();
      store.discard();
      await release;
      TestBed.tick();

      expect(store.held()).toBe(false);
      expect(store.isEmpty()).toBe(true);
      expect(write).toHaveBeenLastCalledWith([]);
    });

    it('does nothing on release when not held', async () => {
      store.add(product('p1'));

      await store.release();

      expect(read).not.toHaveBeenCalled();
      expect(store.count()).toBe(1);
    });
  });

  describe('a product sold by measure', () => {
    const apples = { ...product('p1', 'Apples', 3), unit: 'KGM', quantityStep: 0.1 };

    it('is added by one of its steps, with its unit and step on the line', () => {
      store.add(apples);

      expect(store.lines()[0]).toMatchObject({ quantity: 0.1, unit: 'KGM', quantityStep: 0.1 });
    });

    it('stays an exact multiple of the step as it is added to', () => {
      store.add(apples);
      store.add(apples, 0.2);

      // Binary addition makes this 0.30000000000000004, which the platform refuses.
      expect(store.lines()[0].quantity).toBe(0.3);
    });

    it('counts as one thing whatever it weighs, beside pieces counted each', () => {
      store.add(apples, 0.1);
      store.add({ ...apples, productId: 'p2' }, 0.2);
      expect(store.count()).toBe(2);

      store.add(product('p3', 'Widget', 5), 3);
      expect(store.count()).toBe(5);
    });

    it('adds nothing below one step', () => {
      store.add(apples, 0.05);

      expect(store.lines()).toEqual([]);
    });

    it("takes the product's own unit and step onto a line stored before lines had them", () => {
      store.add(product('p1', 'Apples', 3));
      store.add(apples);

      expect(store.lines()).toHaveLength(1);
      expect(store.lines()[0]).toMatchObject({ quantity: 1.1, unit: 'KGM', quantityStep: 0.1 });
    });
  });

  it('takes the price and name a product has now onto the line already there', () => {
    store.add(product('p1', 'Widget', 10));
    store.add({ ...product('p1', 'Widget, new', 12), currency: 'GBP' });

    expect(store.lines()).toMatchObject([{ name: 'Widget, new', amount: 12, currency: 'GBP', quantity: 2 }]);
  });

  it('answers whether anything was added, which a held basket refuses', () => {
    expect(store.add(product('p1'))).toBe(true);
    expect(store.add(product('p1'), 0)).toBe(false);

    store.hold();
    expect(store.add(product('p1'))).toBe(false);
  });
});
