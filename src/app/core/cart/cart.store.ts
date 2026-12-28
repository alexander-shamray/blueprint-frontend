import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { PIECE_UNIT, PlaceOrderItem, ProductSummary } from '@core/api/types';
import { CartPersistence } from './cart.persistence';
import { stepQuantity } from './quantity-step';

/**
 * The backend has no cart, so the cart is client state (spec §3). `amount` is
 * the listing price, and the cart labels it as such: the quote is the price
 * that counts, and it comes from Ordering at checkout.
 */
export interface CartLine {
  readonly productId: string;
  readonly name: string;
  readonly amount: number;
  readonly currency: string;
  /** In `unit`, and a multiple of `quantityStep`. */
  readonly quantity: number;
  readonly unit: string;
  readonly quantityStep: number;
}

/**
 * The cart, persisted on every change and restored at startup. In core and not
 * under `features/cart`, because the product, cart and checkout pages share it
 * and a feature never imports another feature (spec §3).
 */
@Injectable({ providedIn: 'root' })
export class CartStore {
  // The array the store is born with, which the persistence effect never
  // writes: its first flush can land while `restore()` is still reading, and
  // would store `[]` over the real cart. Matched by identity, because the `[]`
  // that `clear()` sets must be written. `client-architecture.md` §12, *A
  // response can outlive the state it was computed for*, refuses a flag.
  private static readonly INITIAL: readonly CartLine[] = [];

  private readonly persistence = inject(CartPersistence);
  private readonly state = signal<readonly CartLine[]>(CartStore.INITIAL);
  /**
   * Moves whenever the basket changes, whichever screen changes it, so that the
   * holder of a quote, checkout's `CheckoutQuote`, can tell that it was priced
   * for another basket (`client-architecture.md` §12).
   */
  private readonly versionState = signal(0);
  // The array last read from storage, so the effect can tell its echo from a
  // change. A flag set and cleared around `state.set` would not do: the effect
  // is scheduled, and would run only after the flag was cleared.
  private pendingRestore: readonly CartLine[] | null = null;
  /**
   * True while the stored basket is another customer's: this tab shows none of
   * it and writes nothing over it. `CartOwnership` decides when.
   */
  private readonly heldState = signal(false);
  /** Moved by `hold()` and `discard()`, so a `release()` still reading gives way. */
  private holds = 0;

  readonly lines = this.state.asReadonly();
  readonly version = this.versionState.asReadonly();
  readonly held = this.heldState.asReadonly();
  /** Whether storage refused the last write, so that a reload would lose what is on screen. */
  private readonly unsavedState = signal(false);
  readonly unsaved = this.unsavedState.asReadonly();
  /** Which write is the latest: an older one's answer says nothing of the cart as it is now. */
  private writes = 0;
  /** How many things the cart holds: each piece is one, and so is a measured line whole. */
  readonly count = computed(() =>
    this.state().reduce((total, line) => total + (line.unit === PIECE_UNIT ? line.quantity : 1), 0),
  );
  readonly isEmpty = computed(() => this.state().length === 0);

  constructor() {
    effect(() => {
      const lines = this.state();
      // Storage may hold a cart not yet read; see `INITIAL`.
      if (lines === CartStore.INITIAL) return;
      // The stored basket is somebody else's, and the empty one on screen only
      // stands in for it.
      if (untracked(this.heldState)) return;
      // Writing back what was just read is a wasted round trip, and on a slow
      // device it can race the read it followed.
      if (lines === this.pendingRestore) {
        this.pendingRestore = null;
        return;
      }
      void this.save(lines);
    });

    // Another tab of the web app wrote the cart. Without this read each tab
    // keeps its own copy and its next write replaces the other's lines. A
    // native build is one WebView and never hears the event.
    const follow = (event: StorageEvent) => {
      if (CartPersistence.changesCart(event.key)) void this.restore();
    };
    window.addEventListener('storage', follow);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', follow));
  }

  private async save(lines: readonly CartLine[]): Promise<void> {
    const write = ++this.writes;
    let refused = false;
    try {
      await this.persistence.write(lines);
    } catch {
      refused = true;
    }
    if (write === this.writes) this.unsavedState.set(refused);
  }

  /** What is on screen is no longer a write's to answer for: it was read, or it is held. */
  private forgetWrites(): void {
    this.writes += 1;
    this.unsavedState.set(false);
  }

  async restore(): Promise<void> {
    const lines = await this.persistence.read();
    // A hold taken while the read was out: these are the other customer's.
    if (this.heldState()) return;
    this.replace(lines);
  }

  /**
   * Empties the screen without touching storage, which holds another
   * customer's basket, and moves the version so a quote standing here is
   * dropped. No change is taken until `release()` or `discard()` ends the hold.
   */
  hold(): void {
    this.holds += 1;
    if (this.heldState()) return;
    this.heldState.set(true);
    this.forgetWrites();
    this.state.set([]);
    this.versionState.update((n) => n + 1);
  }

  /**
   * Ends a hold by reading the stored basket back. The hold stays on until the
   * read lands, so nothing changed in between can overwrite the stored lines,
   * and a newer `hold()` in that time wins.
   */
  async release(): Promise<void> {
    if (!this.heldState()) return;
    const held = this.holds;
    const lines = await this.persistence.read();
    if (this.holds !== held || !this.heldState()) return;
    this.heldState.set(false);
    this.replace(lines);
  }

  private replace(lines: readonly CartLine[]): void {
    this.pendingRestore = lines;
    this.forgetWrites();
    this.state.set(lines);
    // At startup there is no quote yet. When another tab's write brought this
    // read, the move is what drops a quote standing in this tab.
    this.versionState.update((n) => n + 1);
  }

  /**
   * The one path every mutator takes: one that wrote `state` directly would not
   * move the version, and a stale quote would look fresh. An `update` returning
   * the array it was given changed nothing, so nothing is written or dropped.
   * Answers whether the basket changed.
   */
  private mutate(update: (lines: readonly CartLine[]) => readonly CartLine[]): boolean {
    // The basket is not this tab's to change.
    if (this.heldState()) return false;
    const before = this.state();
    const after = update(before);
    if (after === before) return false;

    this.state.set(after);
    this.versionState.update((n) => n + 1);
    return true;
  }

  /**
   * Called before `restore()` lands, this or any other mutator would persist
   * over a stored cart not yet read. `app.config.ts` rules that out: it returns
   * the restore's promise from an initializer, and bootstrap waits for it.
   * Answers whether anything was added, which a held basket refuses.
   */
  add(product: ProductSummary, quantity = product.quantityStep): boolean {
    // Nought or less could leave a line with no quantity, and `CartPersistence`
    // reads a cart holding one back as empty.
    if (quantity < product.quantityStep) return false;

    const { productId, name, amount, currency, unit, quantityStep } = product;

    return this.mutate((lines) => {
      const existing = lines.find((line) => line.productId === productId);

      return existing
        ? lines.map((line) =>
            line.productId === productId
              ? {
                  ...line,
                  name,
                  amount,
                  currency,
                  quantity: stepQuantity(line.quantity + quantity, quantityStep, 0),
                  unit,
                  quantityStep,
                }
              : line,
          )
        : [
            ...lines,
            {
              productId,
              name,
              amount,
              currency,
              quantity,
              unit,
              quantityStep,
            },
          ];
    });
  }

  setQuantity(productId: string, quantity: number): void {
    this.mutate((lines) => {
      // `map` and `filter` allocate even when nothing matches, and `mutate`
      // takes a new array for a change: a call for a product the cart does not
      // hold would write unchanged lines and drop a quote that is still good.
      if (!lines.some((line) => line.productId === productId)) return lines;

      // A `PlaceOrderItem` has no meaning at a quantity of nought.
      return quantity <= 0
        ? lines.filter((line) => line.productId !== productId)
        : lines.map((line) => (line.productId === productId ? { ...line, quantity } : line));
    });
  }

  remove(productId: string): void {
    this.setQuantity(productId, 0);
  }

  /**
   * Takes out what a placed order held and leaves the rest (`client-architecture.md`
   * §12). Through `mutate`, so that an order landing after a hold takes nothing
   * from the other customer's basket.
   */
  take(ordered: readonly PlaceOrderItem[]): void {
    const quantities = new Map(ordered.map(({ productId, quantity }) => [productId, quantity]));

    this.mutate((lines) => {
      if (!lines.some((line) => quantities.has(line.productId))) return lines;

      return lines
        .map((line) => {
          const taken = quantities.get(line.productId);
          return taken === undefined
            ? line
            : { ...line, quantity: stepQuantity(line.quantity - taken, line.quantityStep, 0) };
        })
        .filter((line) => line.quantity > 0);
    });
  }

  clear(): void {
    // Through `mutate`, so that a standing quote is dropped and a held basket
    // is left alone.
    this.mutate(() => []);
  }

  /**
   * `clear()` that ends any hold first, so the emptiness is written: for a
   * sign-in that judges the basket somebody else's. It supersedes a release
   * still reading storage, which would otherwise refill the basket.
   */
  discard(): void {
    if (this.heldState()) {
      this.holds += 1;
      this.heldState.set(false);
    }
    this.clear();
  }
}
