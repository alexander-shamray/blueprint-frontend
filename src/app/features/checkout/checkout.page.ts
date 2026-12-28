import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  LOCALE_ID,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { merge } from 'rxjs';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonInput,
  IonItem,
  IonNote,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { OrderingApi } from '@core/api/ordering.api';
import { SavedAddressApi } from '@core/api/saved-address.api';
import { AuthService } from '@core/auth/auth.service';
import { PERMISSIONS, PlaceOrderCommand, QuoteOrderQuery, SubstitutionPolicy } from '@core/api/types';
import { CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { ALREADY_COMMITTED, CommandIdentity } from '@core/commands/command-id';
import { mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { FormSends } from '@core/flows/form-sends';
import { ReplayOnce } from '@core/flows/replay-once';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { notSentError } from '@shared/not-sent-error';
import { countryOptions } from '@shared/address/countries';
import { CheckoutQuote, orderContent } from './checkout-quote';
import { CheckoutRefusal } from './checkout-refusal';
import { CheckoutSavedAddress } from './checkout-saved-address';
import { OrderSummaryComponent } from './order-summary.component';

/** The order costs more than the quote it was sent with (Ordering's `OrderErrors.TotalChanged`). */
const TOTAL_CHANGED = 'order.total_changed';

/**
 * Spec §5.3. The address form mirrors `AddressDto`. The order is priced here, where the
 * address is (`client-architecture.md` §25), in the currency chosen in the cart, and is
 * placed in its quote's: pricing in one and ordering in another is two numbers with one label.
 */
@Component({
  selector: 'app-checkout',
  standalone: true,
  imports: [
    IonBackButton,
    IonButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonInput,
    IonItem,
    IonNote,
    IonSpinner,
    IonTitle,
    IonToolbar,
    ReactiveFormsModule,
    ErrorBannerComponent,
    OrderSummaryComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/tabs/cart"></ion-back-button></ion-buttons>
        <ion-title i18n="@@checkout.title">Checkout</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      @if (signedOut()) {
        <!-- On native a sign-out leaves this pushed page mounted, and whoever opens
             the Cart tab next would read the previous buyer's address. The form
             is held, with its values and command id, for the owner's return. -->
        <ion-item data-testid="signed-out">
          <ion-note i18n="@@checkout.signedOut">Sign in to continue with this order.</ion-note>
        </ion-item>
      } @else {
        <app-error-banner [error]="bannerError() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

        <form [formGroup]="form" (ngSubmit)="placeOrder()">
          <!-- A 400's messages sit under the control they name, and the banner keeps
               only the keys no control here owns. Each goes when its control is
               edited, since it was about the value that was sent. -->
          <ion-item
            ><ion-input label="Line 1" i18n-label="@@address.line1" formControlName="line1" required></ion-input
          ></ion-item>
          @for (message of fieldErrors().line1 ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="line1">{{ message }}</ion-note>
          }
          <ion-item
            ><ion-input label="Line 2" i18n-label="@@address.line2" formControlName="line2"></ion-input
          ></ion-item>
          @for (message of fieldErrors().line2 ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="line2">{{ message }}</ion-note>
          }
          <ion-item
            ><ion-input label="City" i18n-label="@@address.city" formControlName="city" required></ion-input
          ></ion-item>
          @for (message of fieldErrors().city ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="city">{{ message }}</ion-note>
          }
          <ion-item
            ><ion-input
              label="Postal code"
              i18n-label="@@address.postalCode"
              formControlName="postalCode"
              required
            ></ion-input
          ></ion-item>
          @for (message of fieldErrors().postalCode ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="postalCode">{{ message }}</ion-note>
          }
          <!--
            A native select, not ion-select: it is labelled by a real <label>,
            a WebView renders it as the platform's own picker, and a browser
            test chooses an option by value rather than by driving an overlay.
          -->
          <ion-item>
            <label class="country" for="checkout-country" i18n="@@address.country">Country</label>
            <select id="checkout-country" formControlName="country" required>
              <option value="" disabled i18n="@@address.chooseCountry">Choose a country</option>
              @for (option of countries; track option.code) {
                <option [value]="option.code">{{ option.name }}</option>
              }
            </select>
          </ion-item>
          @for (message of fieldErrors().country ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="country">{{ message }}</ion-note>
          }

          <!-- The address is personal data, so it is kept only when the buyer asks,
               and only once an order has been placed with it. The control is
               outside the form group, so it is neither sent nor reset with the
               address. Native, for the reason the country is a native select. -->
          <ion-item>
            <input id="checkout-save-address" type="checkbox" [formControl]="saveAddress" />
            <label class="save-address" for="checkout-save-address" i18n="@@address.save">
              Save this address for next time
            </label>
          </ion-item>

          <ion-item>
            <label class="country" for="checkout-substitution" i18n="@@checkout.substitution"
              >If something runs out</label
            >
            <select id="checkout-substitution" [formControl]="substitution">
              <option value="ask" i18n="@@checkout.substitutionAsk">Ask me before replacing it</option>
              <option value="allow" i18n="@@checkout.substitutionAllow">Replace it without asking</option>
              <option value="refuse" i18n="@@checkout.substitutionRefuse">Leave it out</option>
            </select>
          </ion-item>

          <ion-item>
            <ion-input
              label="Discount code"
              i18n-label="@@checkout.code"
              [formControl]="code"
              [autocapitalize]="'off'"
            ></ion-input>
          </ion-item>

          <ion-button
            expand="block"
            type="button"
            fill="outline"
            (click)="quote.ask()"
            [disabled]="form.invalid || !canPrice() || quote.asking() || rateLimit.blocked()"
          >
            @if (quote.asking()) {
              <ion-spinner name="dots" aria-hidden="true"></ion-spinner>
              <ng-container i18n="@@checkout.quoting"> Getting quote…</ng-container>
            } @else {
              <ng-container i18n="@@checkout.getQuote">Get quote</ng-container>
            }
          </ion-button>

          @if (quote.current(); as q) {
            <app-order-summary [quote]="q" [changed]="quote.changed()" />
          }

          <!-- rateLimit.blocked(): the banner above is counting the window down (spec
               §6). submitting() changes the label only. The button stays live
               while the request is out, so that a double-click still reaches the
               platform (client-architecture.md §4). -->
          <ion-button
            expand="block"
            type="submit"
            [disabled]="form.invalid || identity.isSpent() || !quote.current() || rateLimit.blocked()"
          >
            @if (submitting()) {
              <ion-spinner name="dots" aria-hidden="true"></ion-spinner>
              <ng-container i18n="@@checkout.placing"> Placing order…</ng-container>
            } @else {
              <ng-container i18n="@@checkout.place">Place order</ng-container>
            }
          </ion-button>
        </form>

        <!-- The form stays on screen because the buyer's changes are what was not
             applied. The banner's title and detail are written for a client, so
             this note says it to the customer. -->
        @if (error()?.kind === 'idReused') {
          <ion-item>
            <ion-note i18n="@@checkout.idReused">
              This order was already placed by an earlier submission from this page, so any changes you made since were
              not applied, and nothing was sent again. Its id cannot be shown here, because this refusal does not carry
              it; History lists every order this account has placed, this one included.
            </ion-note>
          </ion-item>
        }
      }
    </ion-content>
  `,
  styles: `
    .field-error {
      display: block;
      padding: 0.25rem 1rem 0;
      font-size: 0.875rem;
    }
    .country {
      flex: 0 0 auto;
      margin-right: 1rem;
    }
    .save-address {
      margin-left: 0.75rem;
    }
    select {
      flex: 1;
      min-height: 2.75rem;
      background: transparent;
      color: inherit;
      border: none;
      font: inherit;
    }
  `,
})
export class CheckoutPage {
  private readonly ordering = inject(OrderingApi);
  private readonly auth = inject(AuthService);

  /**
   * Hides the form and does not drop it: the template shows a placeholder, while
   * what the buyer typed and `identity` stay here for their return (see the
   * subject effect).
   */
  protected readonly signedOut = computed(() => this.auth.user()() === null);
  private readonly cart = inject(CartStore);
  private readonly handoff = inject(CheckoutHandoff);
  private readonly router = inject(Router);

  /**
   * One per form and not per press, so that pressing again after a failure is a
   * replay and not a second order (spec §5.3, `client-architecture.md` §4).
   */
  readonly identity = new CommandIdentity();

  readonly form = new FormGroup({
    line1: new FormControl('', { nonNullable: true, validators: Validators.required }),
    // Optional, as `AddressDto` has it.
    line2: new FormControl('', { nonNullable: true }),
    city: new FormControl('', { nonNullable: true, validators: Validators.required }),
    postalCode: new FormControl('', { nonNullable: true, validators: Validators.required }),
    country: new FormControl('', { nonNullable: true, validators: Validators.required }),
  });

  /**
   * Off until the buyer asks, since the address is personal data. Apart from
   * `form`, so that it is not part of the order and not reset with the address.
   */
  readonly saveAddress = new FormControl(false, { nonNullable: true });

  /**
   * What the packer may do about a product that has run out; `ask` is the platform's
   * default too. Apart from `form`, whose `dirty` says whether the buyer has touched
   * the address, so that choosing here does not hold back the saved one.
   */
  readonly substitution = new FormControl<SubstitutionPolicy>('ask', { nonNullable: true });

  /**
   * One code, sent as the platform's list of them. Apart from `form` for the reason
   * `substitution` is; what it takes off, and whether it is known, the quote says.
   */
  readonly code = new FormControl('', { nonNullable: true });

  // A count, not a flag: placeOrder() lets a double-click send two requests,
  // and the first answer to land must not clear the busy state while the
  // second is still out.
  private readonly inFlightState = signal(0);

  private readonly refusal = new CheckoutRefusal(this.form);
  readonly error = this.refusal.error.asReadonly();
  readonly fieldErrors = this.refusal.fields;
  readonly bannerError = this.refusal.banner;
  readonly submitting = computed(() => this.inFlightState() > 0);

  protected readonly countries = countryOptions(inject(LOCALE_ID));

  /**
   * Spec §6's 429 row, shared with every screen on the gateway's authenticated
   * bucket. A countdown of this page's own would also start again at zero when
   * the buyer left and came back (`client-architecture.md` §10).
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  private readonly replay = new ReplayOnce(this.auth, this.rateLimit);

  readonly quote = new CheckoutQuote({
    ordering: this.ordering,
    auth: this.auth,
    replay: this.replay,
    rateLimit: this.rateLimit,
    cartVersion: this.cart.version,
    content: () => this.content(),
    error: this.refusal.error,
    show: (error) => this.refusal.show(error),
  });

  /** Something to price and a currency to price it in; the form's own state is not a signal. */
  protected readonly canPrice = computed(() => !this.cart.isEmpty() && this.handoff.currency() !== null);

  private readonly savedAddress = new CheckoutSavedAddress({
    savedAddressApi: inject(SavedAddressApi),
    auth: this.auth,
    rateLimit: this.rateLimit,
    form: this.form,
    save: this.saveAddress,
    destroyRef: inject(DestroyRef),
    changeDetector: inject(ChangeDetectorRef),
    filled: () => this.quote.drop(),
  });

  /** Orders out and unanswered, since the button stays live. */
  private readonly sends = new FormSends(this.auth, this.identity);

  /** The orders sent and not refused, oldest first: any of them may have been placed. */
  private maybePlaced: readonly PlaceOrderCommand[] = [];
  /** The id whose order has left the cart: a 409 keeps the id, so a second reply under it is read too. */
  private spentId: string | null = null;

  constructor() {
    merge(this.form.valueChanges, this.code.valueChanges).subscribe(() => {
      this.identity.onEdit();
      this.quote.drop();
    });
    // Not part of what is priced, so the quote stands.
    this.substitution.valueChanges.subscribe(() => this.identity.onEdit());

    // The form and its id belong to whoever was signed in when the page was
    // built, or the first to sign in after it. The page outlives a native
    // sign-out, so without this a different buyer would find the last one's
    // address filled in. An owner who returns keeps both, because a held id may
    // be that of an order already placed (spec §5.3).
    const user = this.auth.user();
    let owner = untracked(() => user()?.subject ?? null);
    effect(() => {
      const subject = user()?.subject ?? null;
      if (subject === null || subject === owner) return;
      const previous = owner;
      owner = subject;
      // Built while nobody was signed in: the form is the first buyer's.
      if (previous === null) return;
      untracked(() => {
        this.sends.startAgain();
        this.form.reset();
        this.savedAddress.forget();
        this.saveAddress.reset();
        this.substitution.reset();
        this.code.reset();
        this.quote.drop();
        this.refusal.show(null);
        this.replay.rearmAll();
        // A new form entry, as after a success: the old id was the previous
        // buyer's command, and idempotency keys on the subject anyway.
        this.identity.onSuccess();
      });
    });

    // Offers the signed-in buyer their saved address. Declared after the effect
    // above, so that a different buyer's form has been started again by the time
    // this asks. Through a computed, so that a token renewal, which hands over a
    // new user object for the same buyer, does not ask again.
    this.savedAddress.watch(computed(() => user()?.subject ?? null));
  }

  /** Whether an order was sent; a sign-in's one replay is spent only on true. */
  placeOrder(): boolean {
    // An order that exists has spent the quote while this page is still up with a
    // valid form: until the navigation lands, and after `command.id_reused` for
    // good. A press then must send nothing. A request still out is no reason to
    // refuse: a second press goes under the same id, and the platform answers it
    // `request.in_progress` (`client-architecture.md` §4).
    const quote = this.quote.current();
    const content = this.content();
    if (quote === null || content === null) return false;

    const command: PlaceOrderCommand = {
      commandId: this.identity.begin(),
      ...content,
      currency: quote.currency,
      substitution: this.substitution.value,
      // What the buyer was shown, so that an order that costs more is refused and not placed.
      quotedTotal: quote.total,
      quotedUpperBound: quote.upperBound,
    };

    this.inFlightState.update((count) => count + 1);

    // A reply is read only while the buyer who sent it still owns the form, and
    // the id it went under still stands: anyone else would be taken to that
    // buyer's order. One dropped spends nothing, so the owner's next Place order
    // is a replay of the same order.
    const landed = this.sends.sent(command.commandId);
    this.maybePlaced = [...this.maybePlaced, command];
    this.ordering.place(command).subscribe({
      next: (orderId) => {
        this.inFlightState.update((count) => count - 1);
        if (!landed()) return;
        this.replay.rearm();
        this.refusal.show(null);
        this.identity.onSuccess();
        this.spendQuote(command);
        this.savedAddress.keepIfAsked(command.shippingAddress);
        void this.router.navigate(['/tabs/cart/placed', orderId]);
      },
      error: (failure: HttpErrorResponse) => {
        this.inFlightState.update((count) => count - 1);
        // A 4xx is an answer that this request placed nothing. A 5xx or none is not.
        if (failure.status >= 400 && failure.status < 500) {
          this.maybePlaced = this.maybePlaced.filter((sent) => sent !== command);
        }
        if (!landed()) return;
        const displayed = mapError(failure, { permission: PERMISSIONS.ordersWrite });
        this.refusal.show(displayed);
        this.identity.onFailure(displayed);

        // The order exists, and the platform has let its result go, so there is
        // no id to show and the placed page is given a sentinel
        // (`client-architecture.md` §7).
        if (displayed.kind === 'alreadyCommitted') {
          this.spendQuote(this.placedInsteadOf(command));
          void this.router.navigate(['/tabs/cart/placed', ALREADY_COMMITTED]);
        }

        // An earlier order under this id was placed, and this changed one was
        // not (backend ADR-057). The earlier one's goods go, but the page stays: the
        // placed page would say that this one was placed. Nor does it mint a new
        // id, under which the changed order would be a second one
        // (`client-architecture.md` §5).
        if (displayed.kind === 'idReused') this.spendQuote(this.placedInsteadOf(command));

        // Spec §6's 401 row. Sending an order again unasked is safe here: a 401
        // is the edge's refusal, before the handler, and the replay goes under the
        // id this page still holds.
        if (displayed.kind === 'signIn') this.signInAndReplay();

        // Nothing was placed, and the figures on screen are no longer the order's.
        if (displayed.code === TOTAL_CHANGED) this.quote.askAgain();

        // Every other failure leaves the page and the id as they are, so the
        // next press is a replay and not a second order.
      },
    });
    return true;
  }

  /** What an order placed now would hold, for its quote and for the order alike. */
  private content(): QuoteOrderQuery | null {
    const currency = this.handoff.currency();
    if (currency === null || this.cart.isEmpty() || this.form.invalid) return null;

    return orderContent(this.cart.lines(), this.form.getRawValue(), currency, this.code.value);
  }

  /**
   * A sign-in somebody else completes sends nothing, since idempotency keys on the
   * subject too (`client-architecture.md` §4), nor does one that finds the form
   * started again. Pressing Place order again is safe: the command id is held.
   */
  private signInAndReplay(): void {
    this.replay.signInAndReplay({
      error: this.refusal.error,
      still: this.sends.entry(),
      send: () => this.placeOrder(),
      unsent: () => {
        if (this.sends.awaited()) return null;
        // Without a quote the button is dead, so the line does not say to press it.
        const unsent = notSentError();
        return this.quote.current() === null ? { ...unsent, detail: null } : unsent;
      },
    });
  }

  /**
   * The order that exists when `refused` meets an id that has committed: the
   * earliest sent under that id which may have been placed, or `refused` itself
   * when there was no other (`client-architecture.md` §12).
   */
  private placedInsteadOf(refused: PlaceOrderCommand): PlaceOrderCommand {
    return this.maybePlaced.find(({ commandId }) => commandId === refused.commandId) ?? refused;
  }

  /**
   * For each answer that says an order exists. Only what it held leaves the cart,
   * since the buyer may have added more while it was out. The currency goes too, so
   * that `checkoutGuard` lets nobody back in on it.
   */
  private spendQuote(placed: PlaceOrderCommand): void {
    this.quote.drop();
    if (this.spentId === placed.commandId) return;
    this.spentId = placed.commandId;
    this.cart.take(placed.items);
    this.handoff.clear();
  }
}
