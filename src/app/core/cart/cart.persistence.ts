import { Injectable } from '@angular/core';
import { Preferences } from '@capacitor/preferences';
import type { CartLine } from './cart.store';

/**
 * One check per `CartLine` field, typed so that the two definitions cannot
 * drift apart silently: adding, renaming or removing a field on `CartLine`
 * fails compilation here until this table says how to read it (issue #9).
 *
 * Each check is exactly what `CartLine` declares plus what `CartStore`
 * enforces, and no stricter: anything `write()` can be handed, `read()` must
 * give back, or a value the store accepted empties the cart on next launch.
 * So `quantity` is above zero — `setQuantity` removes a line at nought or
 * below — and not an integer, which the store never requires; and the strings
 * are not required to be non-empty, because nothing upstream refuses one.
 * Finite, because `JSON.stringify` writes `NaN` and `Infinity` as `null`.
 */
const FIELDS: { readonly [K in keyof CartLine]-?: (value: unknown) => boolean } = {
  productId: (value) => typeof value === 'string',
  name: (value) => typeof value === 'string',
  amount: (value) => typeof value === 'number' && Number.isFinite(value),
  currency: (value) => typeof value === 'string',
  quantity: (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
};

/**
 * A stored element as a `CartLine` holding only `CartLine`'s fields, or null
 * when it is not one. Copying rather than casting is what keeps an extra
 * stored field from riding into the store under a type that does not have it.
 */
function toCartLine(element: unknown): CartLine | null {
  if (typeof element !== 'object' || element === null) return null;
  const record = element as Record<string, unknown>;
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
 * Capacitor Preferences on every platform, which on the web is localStorage
 * behind the same interface. The cart is not a secret and not a credential —
 * that distinction is why the refresh token goes to secure storage (spec §4.2)
 * and this does not.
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
      // cart presented as the customer's; an empty one is visibly lost, which
      // is what the corrupt-entry branch below already chooses.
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
   * has adopted, or `UNREAD_OWNER` when storage refuses the read: `CartOwnership`
   * takes that as somebody else's, which costs at most a basket the refused
   * cart read had already emptied.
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
