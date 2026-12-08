import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/**
 * For a route that needs a principal and no permission: the order read is one, and
 * there is no `orders:read` to hold (client-architecture.md §7). It redirects with
 * a reason, because an empty history would read as "you have no orders".
 */
export const signedInGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  const router = inject(Router);

  if (auth.user()() !== null) return true;

  return router.createUrlTree(['/tabs/account'], { queryParams: { signIn: 'required' } });
};
