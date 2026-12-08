import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/**
 * The guard hides; the backend decides (spec §4.3). The redirect carries the
 * permission's name so that the account page can say which one was needed, which
 * only the route knows (client-architecture.md §3).
 */
export function permissionGuard(permission: string): CanActivateFn {
  return () => {
    const auth = inject(AuthService);
    const router = inject(Router);

    if (auth.hasPermission(permission)) return true;

    return router.createUrlTree(['/tabs/account'], {
      queryParams: { denied: permission },
    });
  };
}
