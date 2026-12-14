import {
  ChangeDetectionStrategy, Component, LOCALE_ID, computed, effect, inject, signal, untracked,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import {
  IonButton, IonContent, IonHeader, IonItem, IonItemOption, IonItemOptions, IonItemSliding,
  IonLabel, IonList, IonNote, IonSelect, IonSelectOption, IonTitle, IonToolbar,
} from '@ionic/angular';
import { CheckoutApi } from '@core/api/checkout.api';
import { QuoteLine, QuoteResponse } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { CartLine, CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { stepQuantity } from '@core/cart/quantity-step';
import { CatalogAvailability } from '@core/catalog/catalog-availability';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
import { PerUnitPipe, QuantityPipe, formatQuantity } from '@shared/quantity.pipe';

/** Spec §5.2. */
@Component({
  selector: 'app-cart',
  standalone: true,
  imports: [
    IonButton, IonContent, IonHeader, IonItem, IonItemOption, IonItemOptions, IonItemSliding,
    IonLabel, IonList, IonNote, IonSelect, IonSelectOption, IonTitle, IonToolbar, RouterLink,
    EmptyStateComponent, ErrorBannerComponent, MoneyPipe, PerUnitPipe, QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header><ion-toolbar><ion-title i18n="@@cart.title">Cart</ion-title></ion-toolbar></ion-header>

    <ion-content>
      <app-error-banner [error]="error() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

      @if (store.isEmpty()) {
        <app-empty-state heading="Your cart is empty" i18n-heading="@@cart.emptyHeading"
          icon="cart-outline"
          message="Add something from Products and it will wait here, even across restarts."
          i18n-message="@@cart.emptyMessage">
          <ion-button routerLink="/tabs/products" fill="outline"
            i18n="@@product.browse">Browse products</ion-button>
        </app-empty-state>
      } @else {
        <ion-list>
          @for (line of lines(); track line.productId) {
            <!-- Both are always rendered, and the stylesheet's pointer query shows
                 one: the swipe for touch, the Remove button for a pointer that
                 hovers. It asks what input there is, because a screen never
                 asks which platform it runs on (spec §1, property 3). -->
            <ion-item-sliding>
              <ion-item>
                <ion-label>
                  <h2>{{ line.name }}</h2>
                  <ion-note i18n="@@cart.listingPrice">
                    Listing price {{ line.amount | money: line.currency }}{{ line.unit | perUnit }} — the quote is the price that counts
                  </ion-note>
                  @if (quotedLines()[line.productId]; as quoted) {
                    <ion-note>
                      {{ quoted.quantity | quantity: quoted.unit }} × {{ quoted.amount | money: currency() }} =
                      {{ quoted.lineTotal | money: currency() }}
                    </ion-note>
                  }
                  @if (isUnpriced(line.productId)) {
                    <ion-note color="warning" i18n="@@cart.notPriced">Not priced in {{ currency() }}</ion-note>
                  }
                  @if (availabilityWarning(line); as warning) {
                    <ion-note color="warning" data-testid="availability-warning">{{ warning }}</ion-note>
                  }
                </ion-label>

                <!-- No ceiling on +: OrderLimits is the platform's, and a copy here
                     would go on refusing baskets after that limit is raised. The
                     quote answers with a 400, shown with the quantity still on
                     screen. The floor is this page's own: a stepper that deletes
                     on its last tap removes a line nobody asked to remove. -->
                <ion-button slot="end" fill="clear" [disabled]="line.quantity <= line.quantityStep"
                  (click)="step(line, -1)">−</ion-button>
                <ion-note slot="end">{{ line.quantity | quantity: line.unit }}</ion-note>
                <ion-button slot="end" fill="clear"
                  (click)="step(line, 1)">+</ion-button>
                <ion-button slot="end" fill="clear" color="danger" class="remove-button"
                  (click)="remove(line.productId)" i18n="@@cart.remove">Remove</ion-button>
              </ion-item>

              <ion-item-options side="end">
                <ion-item-option color="danger" (click)="remove(line.productId)"
                  i18n="@@cart.remove">Remove</ion-item-option>
              </ion-item-options>
            </ion-item-sliding>
          }
        </ion-list>

        <ion-item>
          <ion-select label="Currency" i18n-label="@@cart.currency" [value]="currency()"
            (ionChange)="setCurrency($any($event).detail.value)">
            @for (code of currencies; track code) {
              <ion-select-option [value]="code">{{ code }}</ion-select-option>
            }
          </ion-select>
        </ion-item>

        <!-- Disabled while a 429 window is open (spec §6): the banner above is
             counting down the wait the gateway asked for. -->
        <ion-button expand="block" [disabled]="rateLimit.blocked()"
          (click)="getQuote()" i18n="@@cart.getQuote">Get quote</ion-button>

        @if (quote(); as q) {
          <ion-item>
            <ion-label>
              <strong i18n="@@cart.total">Total: {{ q.total | money: q.currency }}</strong>
              <!-- The server's two numbers compared and neither computed
                   (client-architecture.md §9, §23). -->
              @if (q.authorisationAmount > q.total) {
                <p data-testid="up-to" i18n="@@cart.upTo">Up to {{ q.authorisationAmount | money: q.currency }} once packed</p>
              }
            </ion-label>
          </ion-item>
        }

        <ion-button expand="block" [disabled]="!canCheckout()" (click)="checkout()" i18n="@@cart.checkout">Checkout</ion-button>
      }
    </ion-content>
  `,
  styles: `
    /* A touch-only screen has the swipe; the button is for a pointer that hovers. */
    @media (hover: none) and (pointer: coarse) {
      .remove-button { display: none; }
    }
  `,
})
export class CartPage {
  private readonly checkoutApi = inject(CheckoutApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly handoff = inject(CheckoutHandoff);
  private readonly availability = inject(CatalogAvailability);
  private readonly locale = inject(LOCALE_ID);

  protected readonly store = inject(CartStore);
  /**
   * A convenience list, not a platform vocabulary: the backend takes any three
   * letters (`PublishProductValidator.cs`, `PlaceOrderValidator.cs`). The first
   * entry is the default.
   */
  protected readonly currencies = ['EUR', 'GBP', 'USD'] as const;

  /**
   * Moved by an edit on this page, a newer request and a change of buyer, so
   * that a reply still out is dropped. Applied, it could put back a quote in a
   * currency the customer has since left (`client-architecture.md` §12).
   */
  private generation = 0;

  readonly lines = this.store.lines;

  constructor() {
    // A tab root outlives a sign-in, so a refusal one buyer got must not stay
    // for the next; `OrdersPage` does the same on a change of subject. The
    // generation drops a reply still out for the last session.
    const user = this.auth.user();
    let lastSeen = untracked(() => user()?.subject ?? null);
    effect(() => {
      const subject = user()?.subject ?? null;
      if (subject === lastSeen) return;
      lastSeen = subject;
      untracked(() => {
        this.generation++;
        this.errorState.set(null);
      });
    });
  }

  private readonly currencyState = signal<string>(this.currencies[0]);
  // Stored with the cart version it was priced at, because a quote is a
  // statement about one basket.
  private readonly quoteState = signal<{
    readonly quote: QuoteResponse;
    readonly cartVersion: number;
  } | null>(null);
  private readonly errorState = signal<DisplayError | null>(null);

  readonly currency = this.currencyState.asReadonly();
  readonly error = this.errorState.asReadonly();

  /**
   * Spec §6's 429 row. Get quote draws on the same gateway bucket as Place
   * order, Cancel order and Publish, so a refusal of any of them disables it
   * too (`client-architecture.md` §10).
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  /**
   * Null once the basket has changed, by the counter `CheckoutHandoff` compares
   * too. Not kept in the handoff alone: `quoteGuard` opens checkout on any quote
   * it finds there, and this page also shows one with unpriced lines.
   */
  readonly quote = computed<QuoteResponse | null>(() => {
    const held = this.quoteState();
    if (held === null) return null;

    return held.cartVersion === this.store.version() ? held.quote : null;
  });

  /**
   * The BFF names in `unpriced` what it could not price, and does not fail, so
   * it is this check that keeps such a line out of an order
   * (`client-architecture.md` §8).
   */
  readonly canCheckout = computed(() => {
    const q = this.quote();
    return q !== null && q.unpriced.length === 0 && !this.store.isEmpty();
  });

  isUnpriced(productId: string): boolean {
    return this.quote()?.unpriced.includes(productId) ?? false;
  }

  /**
   * By product id. The template reads every figure off the reply and computes
   * none (`client-architecture.md` §9). Whole lines and not amounts, because its
   * `@if` would hide a price of zero, which is legal (§12).
   */
  readonly quotedLines = computed<Readonly<Record<string, QuoteLine>>>(() => {
    const lines = this.quote()?.lines ?? [];
    return Object.fromEntries(lines.map((line) => [line.productId, line]));
  });

  /** One press of − or +, which moves the line by its product's own step. */
  step(line: CartLine, by: number): void {
    this.setQuantity(line.productId, stepQuantity(line.quantity, line.quantityStep, by));
  }

  /**
   * Floored above zero: the store takes zero for a removal, and `remove()` is the
   * one path on this page that asks for that.
   */
  setQuantity(productId: string, quantity: number): void {
    if (quantity <= 0) return;
    this.store.setQuantity(productId, quantity);
    this.invalidateQuote();
  }

  remove(productId: string): void {
    this.store.remove(productId);
    this.invalidateQuote();
  }

  /**
   * A warning and never a block: the level is Catalog's projection, and the
   * reservation is Inventory's verdict (`client-architecture.md` §12). With no
   * level reported, or none shown this session, there is nothing to compare.
   */
  availabilityWarning(line: CartLine): string | null {
    const available = this.availability.of(line.productId);
    if (available === null || available === undefined || line.quantity <= available) return null;

    return available <= 0
      ? $localize`:@@cart.warnOut:Listed as out of stock. The order may be refused.`
      : $localize`:@@cart.warnFew:Only ${formatQuantity(available, line.unit, this.locale)}:available: listed as available. The order may be refused for the rest.`;
  }

  setCurrency(currency: string): void {
    this.currencyState.set(currency);
    this.invalidateQuote();
  }

  getQuote(): void {
    // Each request starts its own generation: if two taps shared one, the older
    // reply could overwrite the newer quote or, on failure, clear it.
    const generation = ++this.generation;
    // Read when the request goes out. Stamped when the reply lands, a quote for
    // a basket that another screen changed meanwhile would pass for fresh.
    const cartVersion = this.store.version();

    // Not passed whole: a `CartLine` also carries the listing price, which the
    // pricing endpoint has no business being told.
    const lines = this.store
      .lines()
      .map((line) => ({ productId: line.productId, quantity: line.quantity }));

    this.checkoutApi.quote(lines, this.currency()).subscribe({
      next: (quote) => {
        if (generation !== this.generation) return;

        this.errorState.set(null);
        this.quoteState.set({ quote, cartVersion });
      },
      error: (failure: HttpErrorResponse) => {
        if (generation !== this.generation) return;

        const displayed = mapError(failure);
        this.errorState.set(displayed);
        this.quoteState.set(null);

        // A quote needs a session, and the button prompts for it (spec §5.2).
        // `signIn()` can reject, as when the identity provider is unreachable, and
        // unhandled that would leave the banner asking for a sign-in with no word
        // that one failed. The rejection is `unknown` because it can be a bare
        // string (`client-architecture.md` §12).
        if (displayed.kind === 'signIn') {
          this.auth.signIn().then(
            () => {
              // The sentence asked for a sign-in and one has happened. Only
              // this banner goes: a newer request's own is not this one's.
              if (this.errorState() === displayed) this.errorState.set(null);
            },
            (failure: unknown) => {
              this.errorState.set(mapError(failure));
            },
          );
        }
      },
    });
  }

  checkout(): void {
    // Checked here as well as by the button's `[disabled]`: another screen can
    // change the basket with no call to this page, and `quoteGuard` opens the
    // route on any quote the handoff holds, so a stale or unpriced one must not
    // get there.
    const quote = this.quote();
    if (quote === null || !this.canCheckout()) return;

    // The quote travels through core rather than through a route parameter: a
    // QuoteResponse does not belong in a URL, and a feature never imports
    // another feature (spec §3).
    this.handoff.set(quote);
    void this.router.navigate(['/tabs/cart/checkout']);
  }

  /**
   * A change of lines moves `CartStore.version`, which retires a quote by
   * itself. A change of currency moves nothing there, so this has to drop the
   * quote, a reply still out and what the handoff holds for `quoteGuard`.
   */
  private invalidateQuote(): void {
    this.generation++;
    this.quoteState.set(null);
    this.handoff.clear();
  }
}
