import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { CheckoutHandoff } from './checkout-handoff';

/**
 * Opens checkout only with a quote in hand, so that the page reads its currency
 * with no fallback (`client-architecture.md` §9). The cart is stored and the
 * quote is not, so a reload or a deep link arrives with lines and no quote.
 */
export const quoteGuard: CanActivateFn = () => {
  if (inject(CheckoutHandoff).quote() !== null) return true;

  // Not `false`, which cancels the navigation and leaves the user on whatever
  // was underneath: on a cold reload of this URL, nothing at all.
  return inject(Router).createUrlTree(['/tabs/cart']);
};
