import { ChangeDetectionStrategy, Component, LOCALE_ID, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonItem,
  IonItemOption,
  IonItemOptions,
  IonItemSliding,
  IonLabel,
  IonList,
  IonNote,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { AuthService } from '@core/auth/auth.service';
import { CartLine, CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { stepQuantity } from '@core/cart/quantity-step';
import { CatalogAvailability } from '@core/catalog/catalog-availability';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
import { PerUnitPipe, QuantityPipe, formatQuantity } from '@shared/quantity.pipe';

/** Spec §5.2. */
@Component({
  selector: 'app-cart',
  standalone: true,
  imports: [
    IonButton,
    IonContent,
    IonHeader,
    IonItem,
    IonItemOption,
    IonItemOptions,
    IonItemSliding,
    IonLabel,
    IonList,
    IonNote,
    IonSelect,
    IonSelectOption,
    IonTitle,
    IonToolbar,
    RouterLink,
    EmptyStateComponent,
    ErrorBannerComponent,
    MoneyPipe,
    PerUnitPipe,
    QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header
      ><ion-toolbar><ion-title i18n="@@cart.title">Cart</ion-title></ion-toolbar></ion-header
    >

    <ion-content>
      <app-error-banner [error]="error()" />

      @if (store.unsaved()) {
        <ion-item>
          <ion-note color="warning" role="status" data-testid="unsaved" i18n="@@cart.unsaved"
            >Your cart could not be saved on this device, so your latest changes may be lost when you leave.</ion-note
          >
        </ion-item>
      }

      @if (store.isEmpty()) {
        <app-empty-state
          heading="Your cart is empty"
          i18n-heading="@@cart.emptyHeading"
          icon="cart-outline"
          message="Add something from Products and it will wait here, even across restarts."
          i18n-message="@@cart.emptyMessage"
        >
          <ion-button routerLink="/tabs/products" fill="outline" i18n="@@product.browse">Browse products</ion-button>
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
                    Listing price {{ line.amount | money: line.currency }}{{ line.unit | perUnit }} — the quote at
                    checkout is the price that counts
                  </ion-note>
                  <!-- A hint and no block: a product can have a price in a currency the
                       listing did not show, and only the quote knows. -->
                  @if (line.currency !== currency()) {
                    <ion-note color="warning" data-testid="other-currency" i18n="@@cart.otherCurrency">
                      Listed in {{ line.currency }}, so it may have no price in {{ currency() }}
                    </ion-note>
                  }
                  @if (availabilityWarning(line); as warning) {
                    <ion-note color="warning" data-testid="availability-warning">{{ warning }}</ion-note>
                  }
                </ion-label>

                <!-- No ceiling on +: OrderLimits is the platform's, and a copy here
                     would go on refusing baskets after that limit is raised. The
                     quote at checkout answers with a 400. The floor is this page's own: a stepper that deletes
                     on its last tap removes a line nobody asked to remove. -->
                <ion-button
                  slot="end"
                  fill="clear"
                  [disabled]="line.quantity <= line.quantityStep"
                  (click)="step(line, -1)"
                  >−</ion-button
                >
                <ion-note slot="end">{{ line.quantity | quantity: line.unit }}</ion-note>
                <ion-button slot="end" fill="clear" (click)="step(line, 1)">+</ion-button>
                <ion-button
                  slot="end"
                  fill="clear"
                  color="danger"
                  class="remove-button"
                  (click)="remove(line.productId)"
                  i18n="@@cart.remove"
                  >Remove</ion-button
                >
              </ion-item>

              <ion-item-options side="end">
                <ion-item-option color="danger" (click)="remove(line.productId)" i18n="@@cart.remove"
                  >Remove</ion-item-option
                >
              </ion-item-options>
            </ion-item-sliding>
          }
        </ion-list>

        <ion-item>
          <ion-select
            label="Currency"
            i18n-label="@@cart.currency"
            [value]="currency()"
            (ionChange)="setCurrency($any($event).detail.value)"
          >
            @for (code of currencies; track code) {
              <ion-select-option [value]="code">{{ code }}</ion-select-option>
            }
          </ion-select>
        </ion-item>

        <ion-button expand="block" (click)="checkout()" i18n="@@cart.checkout">Checkout</ion-button>
      }
    </ion-content>
  `,
  styles: `
    /* A touch-only screen has the swipe; the button is for a pointer that hovers. */
    @media (hover: none) and (pointer: coarse) {
      .remove-button {
        display: none;
      }
    }
  `,
})
export class CartPage {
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

  readonly lines = this.store.lines;

  constructor() {
    // A tab root outlives a sign-in, so a refusal one buyer got must not stay
    // for the next; `OrdersPage` does the same on a change of subject.
    const user = this.auth.user();
    let lastSeen = untracked(() => user()?.subject ?? null);
    this.chosenBy = lastSeen;
    effect(() => {
      const subject = user()?.subject ?? null;
      if (subject === lastSeen) return;
      lastSeen = subject;
      untracked(() => {
        this.errorState.set(null);
        this.dropAnothersCurrency();
      });
    });
  }

  /** Whose choice the currency is: the last buyer's until somebody chooses, null for nobody signed in. */
  private chosenBy: string | null = null;

  private readonly currencyState = signal<string>(this.currencies[0]);
  private readonly errorState = signal<DisplayError | null>(null);

  readonly currency = this.currencyState.asReadonly();
  readonly error = this.errorState.asReadonly();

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
  }

  remove(productId: string): void {
    this.store.remove(productId);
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

  /**
   * A tab root outlives a sign-in, and the currency one buyer chose is not the next
   * one's. A session that only lapsed keeps it, and checkout with it, for its owner.
   */
  private dropAnothersCurrency(): void {
    const subject = this.auth.user()()?.subject ?? null;
    if (subject === null || subject === this.chosenBy) return;
    if (this.chosenBy !== null) {
      this.currencyState.set(this.currencies[0]);
      this.handoff.clear();
    }
    this.chosenBy = subject;
  }

  setCurrency(currency: string): void {
    this.chosenBy = this.auth.user()()?.subject ?? null;
    this.currencyState.set(currency);
  }

  /**
   * Checkout prices the order, and a price needs a session, so this asks for one first
   * (`client-architecture.md` §25). On the web `signIn()` is a redirect the page does not
   * survive; the cart does, and Checkout is pressed again.
   */
  checkout(): void {
    if (this.store.isEmpty()) return;
    if (this.auth.user()() === null) {
      this.signInFirst();
      return;
    }

    // A sign-in this waited on resolves before the effect on the subject runs, which would
    // then clear what is handed over here.
    this.dropAnothersCurrency();
    // Through core rather than a route parameter: `checkoutGuard` reads it too, and a
    // feature never imports another feature (spec §3).
    this.handoff.set(this.currency());
    void this.router.navigate(['/tabs/cart/checkout']);
  }

  private signInFirst(): void {
    this.auth.signIn().then(
      () => {
        this.errorState.set(null);
        // A sign-in can end with nobody signed in, and asking again would loop.
        if (this.auth.user()() !== null) this.checkout();
      },
      // `unknown`: the rejection can be a bare string (`client-architecture.md` §12), and
      // unhandled it would leave the button saying nothing.
      (failure: unknown) => this.errorState.set(mapError(failure)),
    );
  }
}
