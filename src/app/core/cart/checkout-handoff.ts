import { Injectable, computed, inject, signal } from '@angular/core';
import { QuoteResponse } from '@core/api/types';
import { CartStore } from './cart.store';

/**
 * The quote that `CartPage` hands to the checkout page and to `quoteGuard`, for
 * only as long as the basket is the one it was priced for
 * (`client-architecture.md` §12). In core because features share it (spec §3).
 */
@Injectable({ providedIn: 'root' })
export class CheckoutHandoff {
  private readonly cart = inject(CartStore);

  // Stored with the cart version it was priced at, because a quote is a
  // statement about one basket. Private, because `quoteGuard` opens the
  // checkout route on it, and `readonly` alone does not stop a `.set()`.
  private readonly quoteState = signal<{
    readonly quote: QuoteResponse;
    readonly cartVersion: number;
  } | null>(null);

  /**
   * Null once the basket has changed. A `computed`, not an `effect` that clears
   * the stored quote: an effect is scheduled, so a navigation issued in the
   * same tick as an `add()` would be admitted on a quote already stale.
   */
  readonly quote = computed<QuoteResponse | null>(() => {
    const held = this.quoteState();
    if (held === null) return null;

    return held.cartVersion === this.cart.version() ? held.quote : null;
  });

  /**
   * Takes a quote that is still good, as `CartPage.checkout()` checks: it is
   * stamped with the cart's version at this moment, so a stale one would pass
   * for fresh.
   */
  set(quote: QuoteResponse): void {
    this.quoteState.set({ quote, cartVersion: this.cart.version() });
  }

  /** For what moves no cart version, such as a change of currency. */
  clear(): void {
    this.quoteState.set(null);
  }
}
