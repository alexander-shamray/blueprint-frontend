import { formatQuantity } from '@shared/quantity.pipe';

/**
 * At or below this many left, a screen says how many. It is this client's
 * presentation and not a platform number: Inventory has no notion of "low".
 */
export const LOW_STOCK_THRESHOLD = 5;

export type Stock =
  | { readonly kind: 'unreported' }
  | { readonly kind: 'in' }
  | { readonly kind: 'low'; readonly left: number }
  | { readonly kind: 'out' };

/**
 * `ProductSummary.quantityAvailable` as a state. Null is never reported, which is
 * not none (`client-architecture.md` §12), so it is not `out`. A negative level
 * is, being nothing to sell.
 */
export function stockOf(quantityAvailable: number | null): Stock {
  if (quantityAvailable === null) return { kind: 'unreported' };
  if (quantityAvailable <= 0) return { kind: 'out' };
  if (quantityAvailable <= LOW_STOCK_THRESHOLD) return { kind: 'low', left: quantityAvailable };
  return { kind: 'in' };
}

/** The words for a state, or null where a screen says nothing. `unit` is the product's. */
export function stockLabel(stock: Stock, unit: string, locale: string): string | null {
  switch (stock.kind) {
    case 'unreported':
      return null;
    case 'in':
      return $localize`:@@stock.in:In stock`;
    case 'low':
      return $localize`:@@stock.low:Only ${formatQuantity(stock.left, unit, locale)}:left: left`;
    case 'out':
      return $localize`:@@stock.out:Out of stock`;
  }
}
