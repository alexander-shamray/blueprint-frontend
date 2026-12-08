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
 * Whose basket the device's one stored cart is (`client-architecture.md` §12,
 * *The cart belongs to the customer who adopted it*). Not a part of `CartStore`,
 * so that a test which only holds a cart needs no `AuthService`.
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
   * Starts judging sign-ins. The app initializer calls it only once
   * `CartStore.restore()` has landed, or the stored basket would refill one
   * that a sign-in had just emptied.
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
   * For a customer signing out. It writes storage itself, because on the web a
   * sign-out leaves the page and the store's scheduled write may never run. A
   * held cart is another customer's, so it and its owner are left as they are.
   */
  endSession(): void {
    if (this.cart.held()) return;
    this.cart.clear();
    this.owner = null;
    void this.persistence.write([]).catch(() => undefined);
    void this.persistence.writeOwner(null).catch(() => undefined);
  }

  /**
   * For a sign-out that failed after `endSession()` forgot the owner: whoever
   * is still signed in adopts the basket again. Otherwise the next basket would
   * be nobody's, and a different customer's sign-in would adopt it.
   */
  resume(): void {
    this.signedIn(this.subject());
  }

  /**
   * Takes the owner another tab stored as this tab's own. An owner storage will
   * not give back changes nothing.
   */
  private async readOwnerAgain(): Promise<void> {
    const stored = await this.persistence.readOwner();
    if (stored === UNREAD_OWNER) return;
    this.owner = stored;
    const subject = this.subject();
    // Another customer adopted the basket in another tab. It is held and not
    // emptied: two tabs judging each other's adoption would empty it by turns.
    if (stored !== null && subject !== null && stored !== subject) {
      this.heldFor = subject;
      this.cart.hold();
      return;
    }
    if (this.cart.held()) {
      this.heldFor = null;
      void this.cart.release();
    }
    // Another tab's sign-out removed the owner. Without this the lines this tab
    // stores next would be nobody's, and the next sign-in would adopt them.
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
