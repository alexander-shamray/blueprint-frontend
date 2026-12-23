import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { CartStore } from './cart.store';
import { CheckoutHandoff } from './checkout-handoff';

/**
 * Opens checkout only with something to order and the currency chosen for it, so that the
 * page prices in that one with no fallback (`client-architecture.md` §25). The cart is
 * stored and the choice is not, so a reload or a deep link arrives without it.
 */
export const checkoutGuard: CanActivateFn = () => {
  if (inject(CheckoutHandoff).currency() !== null && !inject(CartStore).isEmpty()) return true;

  // Not `false`, which cancels the navigation and leaves the user on whatever
  // was underneath: on a cold reload of this URL, nothing at all.
  return inject(Router).createUrlTree(['/tabs/cart']);
};
