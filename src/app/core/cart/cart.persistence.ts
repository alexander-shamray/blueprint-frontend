import { Injectable } from '@angular/core';
import { Preferences } from '@capacitor/preferences';
import { PIECE_UNIT } from '@core/api/types';
import type { CartLine } from './cart.store';

/**
 * Keyed by `CartLine`, so a field added there does not compile until it is
 * here. No check may be stricter than `CartStore`, which allows a fractional
 * quantity and an empty string, or a cart it stored would read back as empty.
 */
const FIELDS: { readonly [K in keyof CartLine]-?: (value: unknown) => boolean } = {
  productId: (value) => typeof value === 'string',
  name: (value) => typeof value === 'string',
  amount: (value) => typeof value === 'number' && Number.isFinite(value),
  currency: (value) => typeof value === 'string',
  quantity: isPositive,
  unit: (value) => typeof value === 'string',
  quantityStep: isPositive,
};

/**
 * What a line says that was stored before lines named their unit: a piece, as the
 * platform reads a price with none. Refusing it would empty every cart already on a
 * device; `CartStore.add` puts the product's own in place.
 */
const BEFORE_UNITS = { unit: PIECE_UNIT, quantityStep: 1 } as const;

function isPositive(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * A stored element as a `CartLine` holding only `CartLine`'s fields, or null
 * when it is not one. Copying rather than casting is what keeps an extra
 * stored field from riding into the store under a type that does not have it.
 */
function toCartLine(element: unknown): CartLine | null {
  if (typeof element !== 'object' || element === null) return null;
  const record: Record<string, unknown> = { ...BEFORE_UNITS, ...element };
  const line: Record<string, unknown> = {};
  for (const [field, isValid] of Object.entries(FIELDS)) {
    if (!isValid(record[field])) return null;
    line[field] = record[field];
  }
  return line as unknown as CartLine;
}

/** An owner storage would not give back, which matches no subject. */
export const UNREAD_OWNER = Symbol('unread cart owner');

/**
 * Capacitor Preferences on every platform, which on the web is localStorage.
 * The cart is neither a secret nor a credential, so it does not need the secure
 * storage that the refresh token goes to (spec §4.2).
 */
@Injectable({ providedIn: 'root' })
export class CartPersistence {
  private static readonly KEY = 'blueprint.cart';
  private static readonly OWNER_KEY = 'blueprint.cart.owner';

  /**
   * Whether a browser `storage` event for `key` changed the stored cart. The
   * name is the one Preferences gives the entry in localStorage, under its
   * default group; null is a storage cleared whole.
   */
  static changesCart(key: string | null): boolean {
    return key === null || key === `CapacitorStorage.${CartPersistence.KEY}`;
  }

  /** As `changesCart`, for the entry naming the cart's owner. */
  static changesOwner(key: string | null): boolean {
    return key === null || key === `CapacitorStorage.${CartPersistence.OWNER_KEY}`;
  }

  async read(): Promise<readonly CartLine[]> {
    let value: string | null;
    try {
      ({ value } = await Preferences.get({ key: CartPersistence.KEY }));
    } catch {
      // A storage that refuses the read is an empty cart too, for the same
      // reason as the corrupt entry below: `CartStore.restore()` is an app
      // initializer, so a rejection here is a shell that never boots. The
      // empty cart is the restore's own echo, so nothing is written over
      // whatever storage holds.
      return [];
    }
    if (!value) return [];

    try {
      const parsed: unknown = JSON.parse(value);
      if (!Array.isArray(parsed)) return [];
      // All or nothing. A cart with one unreadable line dropped is a different
      // cart presented as the customer's, where an empty one is visibly lost.
      const lines = parsed.map(toCartLine);
      return lines.every((line) => line !== null) ? (lines as CartLine[]) : [];
    } catch {
      // A corrupt entry is an empty cart, not a crash on startup. Losing a
      // cart is recoverable; a shell that will not boot is not.
      return [];
    }
  }

  async write(lines: readonly CartLine[]): Promise<void> {
    await Preferences.set({ key: CartPersistence.KEY, value: JSON.stringify(lines) });
  }

  /**
   * The subject the stored cart belongs to, null for a basket nobody signed in
   * has adopted, or `UNREAD_OWNER` when storage refuses the read: no sign-in
   * matches it, so none adopts a basket whose owner is unknown.
   */
  async readOwner(): Promise<string | null | typeof UNREAD_OWNER> {
    try {
      const { value } = await Preferences.get({ key: CartPersistence.OWNER_KEY });
      return value === null || value === '' ? null : value;
    } catch {
      return UNREAD_OWNER;
    }
  }

  async writeOwner(subject: string | null): Promise<void> {
    if (subject === null) await Preferences.remove({ key: CartPersistence.OWNER_KEY });
    else await Preferences.set({ key: CartPersistence.OWNER_KEY, value: subject });
  }
}
