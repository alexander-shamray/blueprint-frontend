import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductSummary } from '@core/api/types';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { CartOwnership } from './cart-ownership';
import { CartPersistence, UNREAD_OWNER } from './cart.persistence';
import { CartStore } from './cart.store';

const product: ProductSummary = {
  productId: 'p1',
  name: 'Thing',
  thumbnailUrl: null,
  amount: 10,
  currency: 'EUR',
  publishedAt: '2026-09-10T00:00:00Z',
  quantityAvailable: null,
  unit: 'C62',
  quantityStep: 1,
};

const customer = (subject: string): CurrentUser => ({
  username: subject,
  subject,
  permissions: [],
  expiresAt: 0,
});

function setup(stored: string | null | typeof UNREAD_OWNER = null) {
  TestBed.resetTestingModule();
  const user = signal<CurrentUser | null>(null);
  const write = vi.fn(async () => undefined);
  const writeOwner = vi.fn(async () => undefined);
  TestBed.configureTestingModule({
    providers: [
      {
        provide: CartPersistence,
        useValue: { read: async () => [], write, readOwner: async () => stored, writeOwner },
      },
      { provide: AuthService, useValue: { user: () => user } },
    ],
  });
  const cart = TestBed.inject(CartStore);
  const ownership = TestBed.inject(CartOwnership);
  const signIn = (subject: string | null) => {
    user.set(subject === null ? null : customer(subject));
    TestBed.tick();
  };
  return { cart, ownership, signIn, write, writeOwner };
}

describe('CartOwnership (#691)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('lets the first sign-in adopt a basket begun signed out', async () => {
    const { cart, ownership, signIn, writeOwner } = setup(null);
    await ownership.follow();
    cart.add(product);

    signIn('s1');

    expect(cart.count()).toBe(1);
    expect(writeOwner).toHaveBeenCalledWith('s1');
  });

  it('keeps the basket for the customer who adopted it, across a session that ended unasked', async () => {
    const { cart, ownership, signIn } = setup('s1');
    await ownership.follow();
    cart.add(product);

    signIn('s1');
    signIn(null);
    signIn('s1');

    expect(cart.count()).toBe(1);
  });

  it('empties a basket another customer adopted when somebody else signs in', async () => {
    const { cart, ownership, signIn, writeOwner } = setup('s1');
    await ownership.follow();
    cart.add(product);

    signIn('s2');

    expect(cart.isEmpty()).toBe(true);
    expect(writeOwner).toHaveBeenLastCalledWith('s2');
  });

  it('empties the basket and forgets its owner on a sign-out, writing storage itself', async () => {
    const { cart, ownership, signIn, write, writeOwner } = setup(null);
    await ownership.follow();
    signIn('s1');
    cart.add(product);

    ownership.endSession();
    signIn(null);
    signIn('s2');

    expect(cart.isEmpty()).toBe(true);
    expect(write).toHaveBeenCalledWith([]);
    expect(writeOwner).toHaveBeenCalledWith(null);
    expect(writeOwner).toHaveBeenLastCalledWith('s2');
  });

  it('re-adopts for the customer still signed in after a sign-out that failed', async () => {
    const { cart, ownership, signIn, writeOwner } = setup(null);
    await ownership.follow();
    signIn('s1');

    ownership.endSession();
    ownership.resume();
    cart.add(product);
    signIn(null);
    signIn('s2');

    // Owned by s1 again, so another customer's sign-in empties what s1 built.
    expect(writeOwner).toHaveBeenCalledWith('s1');
    expect(cart.isEmpty()).toBe(true);
  });

  it('keeps an owner it was not asked to forget when resumed with nobody signed in', async () => {
    const { cart, ownership, signIn } = setup('s1');
    await ownership.follow();
    cart.add(product);

    ownership.resume();
    signIn('s2');

    expect(cart.isEmpty()).toBe(true);
  });

  it('takes an owner storage would not give back as somebody else', async () => {
    const { cart, ownership, signIn } = setup(UNREAD_OWNER);
    await ownership.follow();
    cart.add(product);

    signIn('s1');

    expect(cart.isEmpty()).toBe(true);
  });
});

describe('CartOwnership across tabs (#724)', () => {
  // The real persistence over localStorage, so the entry name the listener
  // matches is the one Preferences really writes.
  const OWNER_ENTRY = 'CapacitorStorage.blueprint.cart.owner';
  const CART_ENTRY = 'CapacitorStorage.blueprint.cart';

  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  async function tab() {
    const user = signal<CurrentUser | null>(null);
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: { user: () => user } }],
    });
    const cart = TestBed.inject(CartStore);
    const persistence = TestBed.inject(CartPersistence);
    const ownership = TestBed.inject(CartOwnership);
    await ownership.follow();
    const readOwner = vi.spyOn(persistence, 'readOwner');
    const signIn = (subject: string | null) => {
      user.set(subject === null ? null : customer(subject));
      TestBed.tick();
    };
    /** Another tab changed the owner entry; the browser tells this one. */
    const otherTabStores = async (owner: string | null, key: string | null = OWNER_ENTRY) => {
      await persistence.writeOwner(owner);
      window.dispatchEvent(new StorageEvent('storage', { key }));
      await new Promise((resolve) => setTimeout(resolve));
    };
    const stored = () => localStorage.getItem(OWNER_ENTRY);
    const storedCart = () => localStorage.getItem(CART_ENTRY);
    /** Lets the store's scheduled persistence write run. */
    const settle = async () => {
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
    };
    return { cart, ownership, signIn, otherTabStores, stored, storedCart, settle, readOwner };
  }

  it("writes the owner back when another tab's sign-out removed it", async () => {
    const { cart, signIn, otherTabStores, stored } = await tab();
    signIn('s1');
    await vi.waitFor(() => expect(stored()).toBe('s1'));

    await otherTabStores(null);

    await vi.waitFor(() => expect(stored()).toBe('s1'));
    cart.add(product);
    signIn(null);
    signIn('s2');
    expect(cart.isEmpty()).toBe(true);
  });

  it('writes the owner back when another tab cleared storage whole', async () => {
    const { signIn, otherTabStores, stored } = await tab();
    signIn('s1');
    await vi.waitFor(() => expect(stored()).toBe('s1'));

    await otherTabStores(null, null);

    await vi.waitFor(() => expect(stored()).toBe('s1'));
  });

  it('forgets the owner another tab removed while nobody is signed in here', async () => {
    const { cart, signIn, otherTabStores, stored } = await tab();
    signIn('s1');
    signIn(null);

    await otherTabStores(null);
    expect(stored()).toBeNull();

    // Nobody owns a basket begun here, so the next sign-in adopts it.
    cart.add(product);
    signIn('s2');
    expect(cart.count()).toBe(1);
  });

  it("takes another customer's adoption without emptying their basket", async () => {
    const { cart, signIn, otherTabStores, stored, storedCart, settle } = await tab();
    signIn('s1');
    cart.add(product);
    await settle();

    await otherTabStores('s2');

    expect(stored()).toBe('s2');
    expect(JSON.parse(storedCart() ?? '[]')).toHaveLength(1);
    // Owned by s2 here too, so s2 signing in to this tab gets it back.
    signIn(null);
    signIn('s2');
    await vi.waitFor(() => expect(cart.count()).toBe(1));
    expect(cart.held()).toBe(false);
  });

  it('keeps the owner it holds when the storage that changed will not be read', async () => {
    const { cart, signIn, otherTabStores, readOwner } = await tab();
    signIn('s1');
    cart.add(product);
    readOwner.mockResolvedValueOnce(UNREAD_OWNER);

    await otherTabStores('s1');
    signIn(null);
    signIn('s1');

    expect(cart.count()).toBe(1);
  });

  it('leaves the owner alone when another entry changes', async () => {
    const { otherTabStores, readOwner } = await tab();

    await otherTabStores(null, 'somebody.else');

    expect(readOwner).not.toHaveBeenCalled();
  });
});

describe("CartOwnership holding another customer's basket (#728)", () => {
  const OWNER_ENTRY = 'CapacitorStorage.blueprint.cart.owner';
  const CART_ENTRY = 'CapacitorStorage.blueprint.cart';
  const theirs = [
    {
      productId: 'p2',
      name: 'Theirs',
      amount: 5,
      currency: 'EUR',
      quantity: 3,
      unit: 'C62',
      quantityStep: 1,
    },
  ];

  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  /**
   * One tab signed in as s1 with a line of its own, then another tab signed
   * in as s2 adopts the basket and stores s2's lines.
   */
  async function heldTab() {
    const user = signal<CurrentUser | null>(null);
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: { user: () => user } }],
    });
    const cart = TestBed.inject(CartStore);
    const persistence = TestBed.inject(CartPersistence);
    const ownership = TestBed.inject(CartOwnership);
    await ownership.follow();
    const signIn = (subject: string | null) => {
      user.set(subject === null ? null : customer(subject));
      TestBed.tick();
    };
    const settle = async () => {
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
    };
    const otherTabStores = async (owner: string | null, lines?: typeof theirs) => {
      if (lines) {
        await persistence.write(lines);
        window.dispatchEvent(new StorageEvent('storage', { key: CART_ENTRY }));
      }
      await persistence.writeOwner(owner);
      window.dispatchEvent(new StorageEvent('storage', { key: OWNER_ENTRY }));
      await new Promise((resolve) => setTimeout(resolve));
    };
    const storedCart = () => JSON.parse(localStorage.getItem(CART_ENTRY) ?? '[]') as unknown[];
    const stored = () => localStorage.getItem(OWNER_ENTRY);

    signIn('s1');
    cart.add(product);
    await settle();
    await otherTabStores('s2', theirs);
    return { cart, ownership, signIn, settle, otherTabStores, storedCart, stored };
  }

  it("shows none of the other customer's basket to the tab still signed in", async () => {
    const { cart } = await heldTab();

    expect(cart.held()).toBe(true);
    expect(cart.isEmpty()).toBe(true);
  });

  it("writes nothing over the other customer's basket", async () => {
    const { cart, settle, storedCart, stored } = await heldTab();

    cart.add(product);
    cart.setQuantity('p2', 9);
    await settle();

    expect(cart.isEmpty()).toBe(true);
    expect(storedCart()).toEqual(theirs);
    expect(stored()).toBe('s2');
  });

  it("leaves the other customer's basket alone when an order placed here lands", async () => {
    const { cart, settle, storedCart, stored } = await heldTab();

    cart.clear();
    await settle();

    expect(cart.held()).toBe(true);
    expect(storedCart()).toEqual(theirs);
    expect(stored()).toBe('s2');
  });

  it('reads the basket back once the session here ends, as a reload would', async () => {
    const { cart, ownership, signIn, stored } = await heldTab();

    ownership.endSession();
    signIn(null);

    await vi.waitFor(() => expect(cart.held()).toBe(false));
    expect(cart.lines()).toEqual(theirs);
    expect(stored()).toBe('s2');
  });

  it('leaves the basket and its owner alone on a sign-out here, and after it fails', async () => {
    const { ownership, settle, storedCart, stored } = await heldTab();

    ownership.endSession();
    ownership.resume();
    await settle();

    expect(storedCart()).toEqual(theirs);
    expect(stored()).toBe('s2');
  });

  it('gives the basket back once its customer owns it again', async () => {
    const { cart, otherTabStores } = await heldTab();

    await otherTabStores('s1');

    await vi.waitFor(() => expect(cart.held()).toBe(false));
    expect(cart.lines()).toEqual(theirs);
  });

  it("re-adopts the basket another tab's sign-out emptied", async () => {
    const { cart, otherTabStores, stored } = await heldTab();

    await otherTabStores(null, []);

    await vi.waitFor(() => expect(cart.held()).toBe(false));
    expect(stored()).toBe('s1');
    cart.add(product);
    expect(cart.count()).toBe(1);
  });

  it('empties the basket for a sign-in here by a third customer', async () => {
    const { cart, signIn, settle, storedCart, stored } = await heldTab();

    signIn('s3');
    await settle();

    expect(cart.held()).toBe(false);
    expect(storedCart()).toEqual([]);
    expect(stored()).toBe('s3');
  });

  it('two tabs holding each other never empty the basket by turns', async () => {
    const { cart, otherTabStores, settle, storedCart } = await heldTab();

    // The other tab's customer adds a line; this tab hears it and keeps out.
    const more = [...theirs, { ...theirs[0], productId: 'p3' }];
    await otherTabStores('s2', more);
    await settle();

    expect(cart.isEmpty()).toBe(true);
    expect(storedCart()).toEqual(more);
  });
});
