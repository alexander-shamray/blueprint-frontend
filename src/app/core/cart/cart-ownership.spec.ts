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
    return { cart, signIn, otherTabStores, stored, readOwner };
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

    // A basket begun signed out now, so the next sign-in adopts it.
    cart.add(product);
    signIn('s2');
    expect(cart.count()).toBe(1);
  });

  it("takes another customer's adoption without emptying their basket", async () => {
    const { cart, signIn, otherTabStores, stored } = await tab();
    signIn('s1');
    cart.add(product);

    await otherTabStores('s2');

    expect(cart.count()).toBe(1);
    expect(stored()).toBe('s2');
    // Owned by s2 here too, so s2 signing in to this tab keeps it.
    signIn(null);
    signIn('s2');
    expect(cart.count()).toBe(1);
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
