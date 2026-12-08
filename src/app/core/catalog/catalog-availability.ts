import { Injectable, Signal, signal } from '@angular/core';
import { ProductSummary } from '@core/api/types';

/**
 * The stock levels the catalogue's reads have seen this session, so the cart can
 * warn about a line that asks for more. It is a hint and blocks no quote or order
 * (`client-architecture.md` §12), and is not persisted: a stored level is stale.
 */
@Injectable({ providedIn: 'root' })
export class CatalogAvailability {
  private readonly levels = signal<Readonly<Record<string, number | null>>>({});

  readonly current: Signal<Readonly<Record<string, number | null>>> = this.levels.asReadonly();

  /**
   * Called with every page the listing receives and every product the
   * product page reads; a later word replaces an earlier one's.
   */
  record(products: readonly ProductSummary[]): void {
    if (products.length === 0) return;

    this.levels.update((known) => ({
      ...known,
      ...Object.fromEntries(products.map((p) => [p.productId, p.quantityAvailable])),
    }));
  }

  /**
   * The level last seen, or `undefined` when no catalogue read has returned this
   * product this session. `null` is the platform's "never reported", a different
   * fact, and is passed through. Neither is a reason to warn.
   */
  of(productId: string): number | null | undefined {
    const known = this.levels();
    return Object.hasOwn(known, productId) ? known[productId] : undefined;
  }
}
