import { Injectable, Injector, computed, effect, inject, untracked } from '@angular/core';
import { AuthService } from '@core/auth/auth.service';
import { CartPersistence, UNREAD_OWNER } from './cart.persistence';
import { CartStore } from './cart.store';

/**
 * Whose basket the cart is (#691). The cart is one device-wide entry, so
 * without this the next person on a shared device saw, and could check out,
 * the last customer's basket. `docs/client-architecture.md` §12, *The cart
 * belongs to the customer who adopted it*, is the decision.
 *
 * A basket begun signed out is adopted by the first sign-in. A sign-in as a
 * subject other than the one that adopted it empties it, and so does a
 * sign-out, through `endSession()`. A session that ends without a sign-out —
 * a web reload, an expiry — keeps the basket, since its customer is likely to
 * sign straight back in, and the next sign-in decides whose it is.
 *
 * Its own service rather than a part of `CartStore`, so the store keeps no
 * dependency on identity and every screen that holds a cart in a test needs
 * no `AuthService` to do it.
 */
@Injectable({ providedIn: 'root' })
export class CartOwnership {
  private readonly cart = inject(CartStore);
  private readonly persistence = inject(CartPersistence);
  private readonly auth = inject(AuthService);
  private readonly injector = inject(Injector);
  private readonly subject = computed(() => this.auth.user()()?.subject ?? null);
  private owner: string | null | typeof UNREAD_OWNER = null;
  private following = false;

  /**
   * Starts judging sign-ins, once the restored cart is in memory: the app
   * initializer awaits `CartStore.restore()` before calling this, so an
   * emptied basket is never overwritten by the stored one a moment later.
   */
  async follow(): Promise<void> {
    if (this.following) return;
    this.following = true;
    this.owner = await this.persistence.readOwner();
    effect(
      () => {
        const subject = this.subject();
        untracked(() => this.signedIn(subject));
      },
      { injector: this.injector },
    );
  }

  /**
   * Empties the basket and forgets its owner, for a customer signing out.
   * Writes storage itself rather than waiting on the store's effect: on the
   * web a sign-out leaves the page, and a scheduled write may never run.
   */
  endSession(): void {
    this.cart.clear();
    this.owner = null;
    void this.persistence.write([]).catch(() => undefined);
    void this.persistence.writeOwner(null).catch(() => undefined);
  }

  /**
   * Adopts the basket for whoever is still signed in, for a sign-out that
   * failed after `endSession()` forgot the owner: without it the next basket
   * would be nobody's, and a different customer's sign-in would adopt it.
   * Changes nothing when nobody is signed in or the owner was never forgotten,
   * so a kept owner, an expired session's included, is never dropped by it.
   */
  resume(): void {
    this.signedIn(this.subject());
  }

  private signedIn(subject: string | null): void {
    if (subject === null || subject === this.owner) return;
    if (this.owner !== null) this.cart.clear();
    this.owner = subject;
    void this.persistence.writeOwner(subject).catch(() => undefined);
  }
}
