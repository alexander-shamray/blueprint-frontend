import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';

/**
 * Whether the browser believes it has a network. `true` means only that an
 * interface is up, so a captive portal or a dead gateway reads as online. Never
 * gate a request to the platform on this: send it, and map its failure.
 */
@Injectable({ providedIn: 'root' })
export class OnlineStatus {
  private readonly win = inject(DOCUMENT).defaultView;
  private readonly state = signal(this.win?.navigator.onLine ?? true);

  readonly online = this.state.asReadonly();

  constructor() {
    const win = this.win;
    if (!win) return;
    const up = () => this.state.set(true);
    const down = () => this.state.set(false);
    win.addEventListener('online', up);
    win.addEventListener('offline', down);
    inject(DestroyRef).onDestroy(() => {
      win.removeEventListener('online', up);
      win.removeEventListener('offline', down);
    });
  }
}
