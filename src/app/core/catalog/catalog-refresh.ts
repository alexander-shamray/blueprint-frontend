import { Injectable, Signal, signal } from '@angular/core';

/**
 * How a write asks the lists of products to reload. Ionic caches a tab's page, so
 * navigating back to one does not load it again, and a feature cannot call another
 * feature's page (spec §3, `client-architecture.md` §12).
 */
@Injectable({ providedIn: 'root' })
export class CatalogRefresh {
  private readonly version = signal(0);

  readonly current: Signal<number> = this.version.asReadonly();

  /** Called after a write that changed the catalogue, or that may have. */
  request(): void {
    this.version.update((n) => n + 1);
  }
}
