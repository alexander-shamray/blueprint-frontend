import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, effect, inject, untracked } from '@angular/core';
import { NavigationStart, Router } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { filter } from 'rxjs';
import { AuthService } from '@core/auth/auth.service';
import { OnlineStatus } from '@core/network/online-status';

/**
 * The one address a waiting shell is taken at. An allow-list, so a page added
 * later that holds state in memory is safe without being named.
 */
export const SHELL_TAKEN_AT = /^\/tabs\/products\/?(\?[^#]*)?(#.*)?$/;

/**
 * Replaces the running shell, which calls the API shape it was built against
 * until the page is loaded again. That load drops what is only in memory, a
 * quote or an unsent form, so it waits for Products (client-architecture.md §16).
 */
@Injectable({ providedIn: 'root' })
export class ShellUpdates {
  private readonly updates = inject(SwUpdate);
  private readonly router = inject(Router);
  private readonly location = inject(DOCUMENT).location;
  private readonly online = inject(OnlineStatus);
  private readonly user = inject(AuthService).user();
  private newerShellWaiting = false;

  constructor() {
    if (!this.updates.isEnabled) return;
    const destroyed = inject(DestroyRef);

    const ready = this.updates.versionUpdates
      .pipe(filter((event) => event.type === 'VERSION_READY'))
      .subscribe(() => (this.newerShellWaiting = true));

    const navigating = this.router.events
      .pipe(filter((event): event is NavigationStart => event instanceof NavigationStart))
      .subscribe((event) => {
        if (!this.newerShellWaiting || !SHELL_TAKEN_AT.test(event.url)) return;
        // The web build holds its tokens in memory, so the load would sign the
        // user out. The shell stays waiting for a visit with nobody signed in.
        if (this.user() !== null) return;
        this.newerShellWaiting = false;
        void this.updates
          .activateUpdate()
          .then(() => this.location.assign(event.url))
          // Still waiting, so the next visit tries it again.
          .catch(() => (this.newerShellWaiting = true));
      });

    // Asks at start and each time the connection returns, since a browser that
    // was offline has not heard of a release it missed.
    effect(() => {
      if (!this.online.online()) return;
      untracked(() => void this.updates.checkForUpdate().catch(() => undefined));
    });

    destroyed.onDestroy(() => {
      ready.unsubscribe();
      navigating.unsubscribe();
    });
  }
}
