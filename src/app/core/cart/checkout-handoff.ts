import { Injectable, signal } from '@angular/core';

/**
 * The currency chosen in the cart, for the checkout page and for `checkoutGuard`. It
 * carries no quote: that one needs the delivery address, which only checkout asks for
 * (`client-architecture.md` §25). In core because features share it (spec §3).
 */
@Injectable({ providedIn: 'root' })
export class CheckoutHandoff {
  // Private, because the guard opens the checkout route on it, and `readonly` alone does
  // not stop a `.set()`.
  private readonly currencyState = signal<string | null>(null);

  readonly currency = this.currencyState.asReadonly();

  set(currency: string): void {
    this.currencyState.set(currency);
  }

  /** Once the basket it was chosen for is spent. */
  clear(): void {
    this.currencyState.set(null);
  }
}
