import { HttpErrorResponse } from '@angular/common/http';
import { Signal, WritableSignal, computed, signal } from '@angular/core';
import { OrderingApi } from '@core/api/ordering.api';
import { Address, OrderQuote, PERMISSIONS, QuoteOrderQuery } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { CartLine } from '@core/cart/cart.store';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitView } from '@core/errors/rate-limit';
import { ReplayOnce } from '@core/flows/replay-once';
import { notSentError } from '@shared/not-sent-error';

/** What a basket, the address form and the code box come to as a request. */
export function orderContent(
  lines: readonly CartLine[],
  address: Address & { readonly line2: string },
  currency: string,
  typedCode: string,
): QuoteOrderQuery {
  const code = typedCode.trim();

  return {
    // Not passed whole: a `CartLine` also carries the listing price, which no request
    // has any business telling the platform.
    items: lines.map(({ productId, quantity }) => ({ productId, quantity })),
    shippingAddress: {
      ...address,
      // The backend reads null as no second line. An empty string would be a second line
      // that happens to be blank.
      line2: address.line2.trim() === '' ? null : address.line2,
    },
    currency,
    codes: code === '' ? [] : [code],
  };
}

/** What the checkout page lends its quote. */
export interface QuotePage {
  readonly ordering: OrderingApi;
  readonly auth: AuthService;
  readonly replay: ReplayOnce;
  readonly rateLimit: RateLimitView;
  /** `CartStore.version`, which moves whichever screen changes the basket. */
  readonly cartVersion: Signal<number>;
  /** What an order placed now would hold; null while there is nothing to price. */
  readonly content: () => QuoteOrderQuery | null;
  readonly error: WritableSignal<DisplayError | null>;
  /** Shows a refusal, or with null clears the last one. */
  readonly show: (error: DisplayError | null) => void;
}

/**
 * The quote on the checkout page (`client-architecture.md` §25): a statement about one
 * basket, address and code, so it stands only until one of them changes, and an order is
 * placed only on one that stands.
 */
export class CheckoutQuote {
  /** Apart from the order's one replay, which is the page's default key. */
  private static readonly REPLAY = 'quote';

  private readonly held = signal<{
    readonly quote: OrderQuote;
    readonly cartVersion: number;
    readonly changed: boolean;
  } | null>(null);
  private readonly askingState = signal(false);
  /** Moved by each request and each `drop()`, so that a reply it overtook is not read. */
  private generation = 0;

  readonly asking = this.askingState.asReadonly();

  private readonly standing = computed(() => {
    const held = this.held();
    return held !== null && held.cartVersion === this.page.cartVersion() ? held : null;
  });

  readonly current = computed(() => this.standing()?.quote ?? null);
  /** It stands in for one the platform refused an order on, and the buyer has yet to agree. */
  readonly changed = computed(() => this.standing()?.changed ?? false);

  constructor(private readonly page: QuotePage) {}

  /** What was priced has changed, or been ordered. */
  drop(): void {
    this.generation++;
    this.askingState.set(false);
    this.held.set(null);
  }

  /** Whether a request went out; a sign-in's one replay is spent only on true. */
  ask(): boolean {
    return this.send(false);
  }

  /**
   * After `order.total_changed`: the old figures go at once, and the new ones wait for the
   * buyer to place the order again. The refusal stays up, since it says what happened.
   */
  askAgain(): void {
    this.drop();
    // Inside a window it would only be refused, and start the window again.
    if (!this.page.rateLimit.blocked()) this.send(true);
  }

  private send(changed: boolean): boolean {
    const content = this.page.content();
    if (content === null) return false;

    this.drop();
    const generation = this.generation;
    const asker = this.subject();
    // As the request goes out: stamped when the reply lands, a quote for a basket that
    // another screen changed meanwhile would pass for fresh.
    const cartVersion = this.page.cartVersion();
    this.askingState.set(true);

    this.page.ordering.quote(content).subscribe({
      next: (quote) => {
        if (!this.reads(generation, asker)) return;
        this.page.replay.rearm(CheckoutQuote.REPLAY);
        // A sign-in this quote waited for is over, whatever the quote took the place of.
        if (!changed || this.page.error()?.kind === 'signIn') this.page.show(null);
        this.held.set({ quote, cartVersion, changed });
      },
      error: (failure: HttpErrorResponse) => {
        if (!this.reads(generation, asker)) return;
        const displayed = mapError(failure, { permission: PERMISSIONS.ordersWrite });
        this.page.show(displayed);
        if (displayed.kind === 'signIn') this.signInAndReplay(generation, changed);
      },
    });
    return true;
  }

  /** Whether a reply is still the page's to read: nothing newer, and the same buyer. */
  private reads(generation: number, asker: string | null): boolean {
    if (generation !== this.generation) return false;
    this.askingState.set(false);
    return this.subject() === asker;
  }

  private signInAndReplay(generation: number, changed: boolean): void {
    this.page.replay.signInAndReplay({
      key: CheckoutQuote.REPLAY,
      error: this.page.error,
      still: () => generation === this.generation,
      send: () => this.send(changed),
      unsent: () => (this.asking() ? null : notSentError()),
    });
  }

  private subject(): string | null {
    return this.page.auth.user()()?.subject ?? null;
  }
}
