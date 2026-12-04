import {
  DestroyRef,
  Injectable,
  Injector,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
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
  private readonly destroyRef = inject(DestroyRef);
  private readonly subject = computed(() => this.auth.user()()?.subject ?? null);
  private owner: string | null | typeof UNREAD_OWNER = null;
  /** Who was signed in here when the cart was held for another owner. */
  private heldFor: string | null = null;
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

    // Another tab of the web app wrote the owner. Listened for on the owner's
    // own entry, not the cart's: a sign-out writes the two separately, and an
    // already empty cart raises no event at all. A native build never hears it.
    const reread = (event: StorageEvent) => {
      if (CartPersistence.changesOwner(event.key)) void this.readOwnerAgain();
    };
    window.addEventListener('storage', reread);
    this.destroyRef.onDestroy(() => window.removeEventListener('storage', reread));
  }

  /**
   * Empties the basket and forgets its owner, for a customer signing out.
   * Writes storage itself rather than waiting on the store's effect: on the
   * web a sign-out leaves the page, and a scheduled write may never run.
   * A held cart is another customer's basket, so a sign-out here leaves it
   * and its owner as they are (#728).
   */
  endSession(): void {
    if (this.cart.held()) return;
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

  /**
   * Takes the stored owner as this tab's own (#724). Where another tab's
   * sign-out removed it, a customer still signed in here adopts the basket
   * again, or the lines this tab stores next would be nobody's and the next
   * sign-in by anybody would take them. An owner storage will not give back
   * changes nothing.
   *
   * A different owner while somebody is signed in here is another tab's
   * adoption, by another customer (#728). The tab holds the cart: it shows
   * none of their basket and writes nothing over it, until its own customer
   * owns the basket again, another tab's sign-out removes the owner, or the
   * session here changes: a sign-out or an expiry reads the basket back, and
   * a sign-in judges it, each as a reload would. Holding rather than emptying
   * is what keeps two tabs from emptying the basket by turns.
   */
  private async readOwnerAgain(): Promise<void> {
    const stored = await this.persistence.readOwner();
    if (stored === UNREAD_OWNER) return;
    this.owner = stored;
    const subject = this.subject();
    if (stored !== null && subject !== null && stored !== subject) {
      this.heldFor = subject;
      this.cart.hold();
      return;
    }
    if (this.cart.held()) {
      this.heldFor = null;
      void this.cart.release();
    }
    if (stored === null) this.adopt(subject);
  }

  private signedIn(subject: string | null): void {
    if (this.cart.held()) {
      // The customer who was signed in when the cart was held, still: a
      // failed sign-out's `resume()` or a refreshed session changes nothing.
      if (subject === this.heldFor) return;
      this.heldFor = null;
      // Any other session decides as a reload would: the owner's own, or a
      // signed-out tab's, reads the basket back; another's empties it below
      // through `discard()`, which ends the hold.
      if (subject === null || this.owner === null || subject === this.owner) {
        void this.cart.release();
      }
    }
    if (subject === null || subject === this.owner) return;
    if (this.owner !== null) this.cart.discard();
    this.adopt(subject);
  }

  private adopt(subject: string | null): void {
    if (subject === null) return;
    this.owner = subject;
    void this.persistence.writeOwner(subject).catch(() => undefined);
  }
}
