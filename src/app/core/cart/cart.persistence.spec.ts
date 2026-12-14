import { TestBed } from '@angular/core/testing';
import { Preferences } from '@capacitor/preferences';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CartLine } from './cart.store';
import { CartPersistence } from './cart.persistence';

// The real plugin over jsdom's `localStorage`, not a mock: whether `vi.mock`
// intercepts `@capacitor/preferences` depends on how the bundler resolved it on
// the platform, and one that does not raises no error. `vi.spyOn` cannot take
// on the plugin's Proxy. Seeding goes through `Preferences` too, so that no
// case pins the prefix the plugin gives its keys.
const STORED_KEY = 'blueprint.cart';

const line = (productId: string, quantity = 1): CartLine => ({
  productId,
  name: `Product ${productId}`,
  amount: 10,
  currency: 'EUR',
  quantity,
  unit: 'C62',
  quantityStep: 1,
});

describe('CartPersistence', () => {
  let persistence: CartPersistence;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [CartPersistence] });
    persistence = TestBed.inject(CartPersistence);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('reads an empty cart on first launch, when nothing has ever been stored', async () => {
    await expect(persistence.read()).resolves.toEqual([]);
  });

  it('reads back exactly what it wrote', async () => {
    // Without this the failure-path tests below prove nothing: a `read` that
    // returned `[]` unconditionally would satisfy every one of them.
    await persistence.write([line('p1'), line('p2', 3)]);

    await expect(persistence.read()).resolves.toEqual([line('p1'), line('p2', 3)]);
  });

  it('reads a cart stored under blueprint.cart by an earlier version of the app', async () => {
    // Renaming the key orphans every cart already on a device, with no error.
    // It is seeded as a literal because a constant shared with the adapter
    // would follow the rename, and this case would still pass.
    await Preferences.set({ key: STORED_KEY, value: JSON.stringify([line('p1')]) });

    await expect(persistence.read()).resolves.toEqual([line('p1')]);
  });

  it('writes where a later read will find it — under blueprint.cart', async () => {
    await persistence.write([line('p1')]);

    const stored = await Preferences.get({ key: STORED_KEY });
    expect(stored.value).toBe(JSON.stringify([line('p1')]));
  });

  it('knows the browser entry its own write changes', async () => {
    await persistence.write([line('p1')]);

    // The name the browser's `storage` event carries, as the plugin chose it.
    expect(CartPersistence.changesCart(localStorage.key(0))).toBe(true);
  });

  it('takes a cleared storage as a changed cart, and no other entry', async () => {
    await persistence.writeOwner('buyer-1');

    expect(CartPersistence.changesCart(localStorage.key(0))).toBe(false);
    expect(CartPersistence.changesCart(null)).toBe(true);
  });

  it('treats a corrupt entry as an empty cart rather than throwing', async () => {
    // `CartStore.restore()` is an app initializer, so a throw here is not a
    // lost cart but an app that does not start.
    await Preferences.set({ key: STORED_KEY, value: '{ not json' });

    await expect(persistence.read()).resolves.toEqual([]);
  });

  it('treats a storage that refuses the read as an empty cart rather than throwing', async () => {
    // On the web Preferences is localStorage, and blocked site storage throws
    // on access.
    await persistence.write([line('p1')]);
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('unavailable');
    });

    try {
      await expect(persistence.read()).resolves.toEqual([]);
    } finally {
      getItem.mockRestore();
    }
  });

  it('treats stored JSON that is not an array as an empty cart', async () => {
    // It parses, so the corrupt entry above does not cover it.
    await Preferences.set({ key: STORED_KEY, value: JSON.stringify({ productId: 'p1' }) });

    await expect(persistence.read()).resolves.toEqual([]);
  });

  it('treats a stored JSON null as an empty cart', async () => {
    // The stored string is not empty, so the `!value` early return that answers
    // a missing entry does not catch it.
    await Preferences.set({ key: STORED_KEY, value: 'null' });

    await expect(persistence.read()).resolves.toEqual([]);
  });

  // Every case is an array, so only the check on each element keeps it out of
  // `CartStore`, where a field missing from a line renders as `NaN` or sends an
  // `undefined` productId to the quote.
  it.each<[string, unknown]>([
    ['a number', 1],
    ['null', null],
    ['an empty object', {}],
    ['a line missing its productId', { ...line('p1'), productId: undefined }],
    ['a line whose amount is a string', { ...line('p1'), amount: '10' }],
    ['a line whose amount is null, as JSON writes NaN', { ...line('p1'), amount: null }],
    ['a line whose currency is missing', { ...line('p1'), currency: undefined }],
    ['a line whose name is not a string', { ...line('p1'), name: 42 }],
    ['a line whose quantity is zero', { ...line('p1'), quantity: 0 }],
    ['a line whose quantity is negative', { ...line('p1'), quantity: -1 }],
    ['a line whose step is zero', { ...line('p1'), quantityStep: 0 }],
    ['a line whose unit is null', { ...line('p1'), unit: null }],
  ])('treats a stored array holding %s as an empty cart', async (_, element) => {
    await Preferences.set({ key: STORED_KEY, value: JSON.stringify([element]) });

    await expect(persistence.read()).resolves.toEqual([]);
  });

  it('treats the whole cart as empty when one line of several is malformed', async () => {
    // Not a filter. A cart missing one line the customer put in it is a
    // different cart shown as theirs, where an empty one is visibly lost.
    await Preferences.set({
      key: STORED_KEY,
      value: JSON.stringify([line('p1'), { productId: 'p2' }]),
    });

    await expect(persistence.read()).resolves.toEqual([]);
  });

  it.each<[string, CartLine]>([
    ['a fractional quantity', { ...line('p1'), quantity: 1.5 }],
    ['an empty productId and currency', { ...line(''), currency: '' }],
  ])('reads back a line with %s exactly as it was written', async (_, stored) => {
    // `CartStore` can write both: `setQuantity` removes only at nought or below,
    // and nothing refuses an empty string. A reader that rejected either would
    // empty a cart the store had just persisted.
    await persistence.write([stored]);

    await expect(persistence.read()).resolves.toEqual([stored]);
  });

  it('keeps only the CartLine fields of a stored line', async () => {
    await Preferences.set({
      key: STORED_KEY,
      value: JSON.stringify([{ ...line('p1'), stray: true }]),
    });

    await expect(persistence.read()).resolves.toEqual([line('p1')]);
  });

  it('reads a line stored before lines named their unit as a piece, and keeps the cart', async () => {
    const { productId, name, amount, currency, quantity } = line('p1', 2);
    await Preferences.set({
      key: STORED_KEY,
      value: JSON.stringify([{ productId, name, amount, currency, quantity }]),
    });

    await expect(persistence.read()).resolves.toEqual([line('p1', 2)]);
  });
});
