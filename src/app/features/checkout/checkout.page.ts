import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, LOCALE_ID, computed, effect,
  inject, signal, untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonInput, IonItem, IonLabel,
  IonList, IonListHeader, IonNote, IonSpinner, IonTitle, IonToolbar,
} from '@ionic/angular';
import { OrderingApi } from '@core/api/ordering.api';
import { SavedAddressApi } from '@core/api/saved-address.api';
import { AuthService } from '@core/auth/auth.service';
import { Address, PERMISSIONS, PlaceOrderCommand } from '@core/api/types';
import { CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { ALREADY_COMMITTED, CommandIdentity } from '@core/commands/command-id';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
import { notSentError } from '@shared/not-sent-error';
import { ADDRESS_FIELDS, AddressField, splitAddressErrors } from '@shared/address/address-errors';
import { countryOptions } from '@shared/address/countries';

/**
 * Spec §5.3. The address form mirrors AddressDto's five fields with the same
 * required set — line2 optional — and the currency is carried from the quote
 * rather than picked again: pricing in one currency and ordering in another is
 * two different numbers with one label.
 */
@Component({
  selector: 'app-checkout',
  standalone: true,
  imports: [
    IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonInput, IonItem, IonLabel,
    IonList, IonListHeader, IonNote, IonSpinner, IonTitle, IonToolbar, ReactiveFormsModule,
    ErrorBannerComponent, MoneyPipe,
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
        <!--
          Nobody is signed in, so the previous buyer's address is not rendered:
          on native a sign-out leaves this pushed page mounted, and whoever
          opens the Cart tab next would read it (#159). The form is still held
          below, with its values and command id, for the owner's return.
        -->
        <ion-item data-testid="signed-out">
          <ion-note i18n="@@checkout.signedOut">Sign in to continue with this order.</ion-note>
        </ion-item>
      } @else {
        <app-error-banner [error]="bannerError() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

        <form [formGroup]="form" (ngSubmit)="placeOrder()">
          <!--
            A 400's messages sit under the control they name (fieldErrors), and
            leave the banner, which keeps only the keys no control here owns.
            Each goes when its control is edited: the message was about the
            value that was sent, and that value is no longer the one on screen.
          -->
          <ion-item><ion-input label="Line 1" i18n-label="@@address.line1" formControlName="line1" required></ion-input></ion-item>
          @for (message of fieldErrors().line1 ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="line1">{{ message }}</ion-note>
          }
          <ion-item><ion-input label="Line 2" i18n-label="@@address.line2" formControlName="line2"></ion-input></ion-item>
          @for (message of fieldErrors().line2 ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="line2">{{ message }}</ion-note>
          }
          <ion-item><ion-input label="City" i18n-label="@@address.city" formControlName="city" required></ion-input></ion-item>
          @for (message of fieldErrors().city ?? []; track $index) {
            <ion-note class="field-error" color="danger" data-field="city">{{ message }}</ion-note>
          }
          <ion-item><ion-input label="Postal code" i18n-label="@@address.postalCode" formControlName="postalCode" required></ion-input></ion-item>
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

          <!--
            Asked here, and not assumed: the address is personal data, so it is
            kept only when the buyer says so, and only once the order has been
            placed with it. A native checkbox for the reason the country is a
            native select. The control sits outside the form group, so it is
            neither part of what is sent nor reset with the address.
          -->
          <ion-item>
            <input id="checkout-save-address" type="checkbox" [formControl]="saveAddress" />
            <label class="save-address" for="checkout-save-address" i18n="@@address.save">
              Save this address for next time
            </label>
          </ion-item>

          <!--
            Reads the handoff directly, with optional chaining, rather than
            currency()'s non-null assertion. currency() is a template dependency
            of this view; on success and on already_committed this component
            calls handoff.clear() before router.navigate() resolves, which nulls
            the signal currency() reads. That alone is enough to mark it dirty —
            no other signal needs to change on the same tick, because a computed
            re-evaluates whenever ITS OWN dependency changes, not because
            something else in the template did. Zoneless CD then re-renders the
            still-mounted view on the next tick and currency() would throw on
            the now-null quote unconditionally. currency() itself stays
            asserted: placeOrder() reads the handoff directly too (see below)
            and returns before ever calling currency() with a null quote.
          -->
          @if (handoff.quote(); as quote) {
            <!--
              The summary is the quote the cart handed over, line for line and
              number for number: what this order will be placed against, read
              off the reply and formatted, never added up here
              (client-architecture.md §9).
            -->
            <ion-list data-testid="order-summary">
              <ion-list-header><ion-label i18n="@@checkout.summary">Order summary</ion-label></ion-list-header>
              @for (line of quote.lines; track line.productId) {
                <ion-item>
                  <ion-label>{{ line.name }}</ion-label>
                  <ion-note slot="end">
                    {{ line.quantity }} × {{ line.amount | money: quote.currency }} =
                    {{ line.lineTotal | money: quote.currency }}
                  </ion-note>
                </ion-item>
              }
              <ion-item>
                <ion-label><strong i18n="@@detail.total">Total</strong></ion-label>
                <ion-note slot="end"><strong>{{ quote.total | money: quote.currency }}</strong></ion-note>
              </ion-item>
            </ion-list>

            <ion-item>
              <ion-note i18n="@@checkout.currency">Ordering in {{ quote.currency }}, carried from the quote.</ion-note>
            </ion-item>
          }

          <!--
            rateLimit.blocked() joins the other refusals: a 429 says the platform
            will not take this order yet, and the banner above is counting the
            window down (spec §6). submitting() is the busy state — what the
            customer sees between the tap and the answer — and it changes the
            label only: the button stays live while the request is out, so a
            double-click still reaches the platform, as client-architecture.md
            §4 decides and placeOrder() below explains.
          -->
          <ion-button expand="block" type="submit"
            [disabled]="form.invalid || identity.isSpent() || !handoff.quote() || rateLimit.blocked()">
            @if (submitting()) {
              <ion-spinner name="dots" aria-hidden="true"></ion-spinner>
              <ng-container i18n="@@checkout.placing"> Placing order…</ng-container>
            } @else {
              <ng-container i18n="@@checkout.place">Place order</ng-container>
            }
          </ion-button>
        </form>

        <!--
          command.id_reused: the form stays on screen with the user's changes in
          it, because those changes are what was NOT applied, and this note is
          the page saying so in its own words — the banner above carries the
          platform's title and detail, which are addressed to a client rather
          than to a customer.
        -->
        @if (error()?.kind === 'idReused') {
          <ion-item>
            <ion-note i18n="@@checkout.idReused">
              This order was already placed by an earlier submission from this page, so any changes
              you made since were not applied, and nothing was sent again. Its id cannot be shown
              here, because this refusal does not carry it; History lists every order this account
              has placed, this one included.
            </ion-note>
          </ion-item>
        }
      }
    </ion-content>
  `,
  styles: `
    .field-error { display: block; padding: .25rem 1rem 0; font-size: .875rem; }
    .country { flex: 0 0 auto; margin-right: 1rem; }
    .save-address { margin-left: .75rem; }
    select { flex: 1; min-height: 2.75rem; background: transparent; color: inherit;
             border: none; font: inherit; }
  `,
})
export class CheckoutPage {
  private readonly ordering = inject(OrderingApi);
  private readonly savedAddressApi = inject(SavedAddressApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly auth = inject(AuthService);

  /**
   * Nobody is signed in. The template shows a placeholder instead of the form
   * then, while the form itself, its values and `identity` stay here: a sign-out
   * alone changes nothing the owner would need back (see the subject effect).
   */
  protected readonly signedOut = computed(() => this.auth.user()() === null);
  private readonly cart = inject(CartStore);
  // Protected, not private: the template reads it directly (see the @if
  // guard below), the same convention CartPage.store uses.
  protected readonly handoff = inject(CheckoutHandoff);
  private readonly router = inject(Router);

  /**
   * Minted when the page is entered and held with the form. Every submission
   * uses it; only a success, an edit after a validation failure, or a
   * different buyer signing in mints a new one. This is the one place the client
   * holds state across requests on purpose (spec §5.3).
   */
  readonly identity = new CommandIdentity();

  readonly form = new FormGroup({
    line1: new FormControl('', { nonNullable: true, validators: Validators.required }),
    // Optional, exactly as AddressDto has it nullable.
    line2: new FormControl('', { nonNullable: true }),
    city: new FormControl('', { nonNullable: true, validators: Validators.required }),
    postalCode: new FormControl('', { nonNullable: true, validators: Validators.required }),
    country: new FormControl('', { nonNullable: true, validators: Validators.required }),
  });

  /**
   * Whether to keep this address for next time. Off by default, and apart from
   * `form` so it is not part of the order and not reset with the address.
   */
  readonly saveAddress = new FormControl(false, { nonNullable: true });

  // Private-writable, public `asReadonly()` — the convention `CartStore.lines`,
  // `CommandIdentity.current`, `CatalogRefresh.current` and `CheckoutHandoff.quote`
  // all state: `readonly` on the field stops reassignment, not `.set()` from
  // outside. What this banner says about an order is decided by the response
  // this page read, and by nothing else.
  private readonly errorState = signal<DisplayError | null>(null);
  private readonly fieldErrorsState = signal<Partial<Record<AddressField, readonly string[]>>>({});
  // A count, not a flag: placeOrder() lets a double-click send two requests,
  // and the first answer to land must not clear the busy state while the
  // second is still out.
  private readonly inFlightState = signal(0);

  readonly error = this.errorState.asReadonly();
  /** A 400's messages for the controls on this form, by control. */
  readonly fieldErrors = this.fieldErrorsState.asReadonly();
  /** A request is out and its answer has not landed. */
  readonly submitting = computed(() => this.inFlightState() > 0);

  /**
   * What the banner shows: the mapped error, less the field messages a
   * control on this form already shows. A validation error whose every key
   * landed on a control keeps its title, so the banner still says the order
   * was refused and the controls say why.
   */
  readonly bannerError = computed<DisplayError | null>(() => {
    const error = this.errorState();
    if (error?.kind !== 'validation') return error;

    const { rest } = splitAddressErrors(error.fields);
    return { ...error, fields: Object.keys(rest).length > 0 ? rest : undefined };
  });

  protected readonly countries = countryOptions(inject(LOCALE_ID));

  /**
   * Spec §6's 429 row — the gateway's authenticated bucket, shared with Get
   * quote, Cancel order and Publish. Checkout is a PUSHED route rather than a
   * tab root, so the previous per-page countdown died with the page: leaving
   * and coming back mid-window built a fresh one at zero and the wait
   * silently vanished. This one outlives the navigation because the window
   * belongs to the session, not to the screen.
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  /**
   * One automatic replay per successful round trip. A 401 answered by a
   * sign-in that is itself answered by another 401 — an account that has
   * lost the permission, a realm mid-restart — would otherwise be an
   * unbounded loop of sign-in prompts, and a loop is not a replay.
   */
  private replayedAfterSignIn = false;

  /**
   * Orders out and unanswered, since the button stays live: each is its
   * `stillFor`, false once the page will drop that reply.
   */
  private readonly outstanding = new Set<() => boolean>();

  /** Bumped each time the effect below starts the form again for a new owner. */
  private subjectChanges = 0;

  /**
   * Carried from the quote, with no fallback — quoteGuard guarantees a quote
   * exists before this page is reachable. A `?? 'EUR'` here would be a guess
   * about money, and it would only ever be read on the path where the guess is
   * certainly wrong: no quote means nothing priced this basket in any currency.
   */
  readonly currency = computed(() => this.handoff.quote()!.currency);

  constructor() {
    this.form.valueChanges.subscribe(() => this.identity.onEdit());

    for (const field of ADDRESS_FIELDS) {
      this.form.controls[field].valueChanges.subscribe(() => {
        if (this.fieldErrorsState()[field] === undefined) return;
        this.fieldErrorsState.update((errors) => {
          const remaining = { ...errors };
          delete remaining[field];
          return remaining;
        });
      });
    }

    // The form and its id belong to an owner: whoever was signed in when the
    // page was built, or the first to sign in after it if nobody was. A
    // different buyer signing in starts the form again, as the order pages
    // forget an order. Checkout is pushed on the Cart tab and survives a
    // native sign-out, so without this the next buyer on the device would
    // find the last one's address filled in under a live Place order, and
    // one tap would send it as an order on their own account. The banner, the
    // field messages and the id go with the address: each was about a request
    // the previous buyer made. The owner signing back in changes nothing here:
    // after a 5xx or a network failure the id is held because the order may
    // have been placed, and a fresh one for the same buyer is the second order
    // the id exists to prevent. A sign-out from Account, though, empties the
    // basket and so the quote (`CartOwnership.endSession()`, #691), which
    // disables Place order: the held id is given up with the basket, and
    // History is where that buyer finds whether the order landed
    // (`docs/client-architecture.md` §12, *The cart belongs to the customer
    // who adopted it*). The first run is the construction's own and does
    // nothing.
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
        this.subjectChanges++;
        this.form.reset();
        this.prefilled = false;
        this.saveAddress.reset();
        this.errorState.set(null);
        this.fieldErrorsState.set({});
        this.replayedAfterSignIn = false;
        // A new form entry, as after a success: the old id was the previous
        // buyer's command, and idempotency keys on the subject anyway.
        this.identity.onSuccess();
      });
    });

    // Offers the signed-in buyer their saved address. Declared after the
    // effect above, so that for a different buyer the form has been started
    // again by the time this asks.
    // Through a computed, so a token renewal that hands over a new user object
    // for the same buyer does not ask again.
    const signedInSubject = computed(() => user()?.subject ?? null);
    effect(() => {
      const subject = signedInSubject();
      untracked(() => {
        if (subject === null) {
          this.prefillHeld.set(null);
          this.dropPrefill();
        } else this.prefillFromSaved(subject);
      });
    });

    // A prefill held for the window is taken once it closes.
    effect(() => {
      const held = this.prefillHeld();
      if (held === null || this.rateLimit.blocked()) return;
      untracked(() => this.prefillFromSaved(held));
    });
  }

  /** The subject whose saved-address read was asked for inside a blocked window (#572). */
  private readonly prefillHeld = signal<string | null>(null);

  /**
   * Whether the form holds an address this page filled in from the saved one
   * and the buyer has not touched since.
   */
  private prefilled = false;

  /**
   * Nobody is signed in any more, so an address that came from the server and
   * that the buyer never typed goes with the session: the form is not
   * rendered signed out, but on native this page outlives the sign-out, and
   * the saved address is not kept after it. An address the buyer typed or
   * edited stays, as the form's values do for the owner's return; coming back
   * signed in asks for the saved one again.
   */
  private dropPrefill(): void {
    if (!this.prefilled) return;
    this.prefilled = false;
    if (!this.form.dirty) {
      this.form.reset();
      this.changeDetector.markForCheck();
    }
  }

  /**
   * Fills the empty form from the buyer's saved address, once it arrives. It
   * is a convenience and never a gate: a buyer with none saved (the first
   * state), a failed read and a slow one all leave the form empty and the page
   * usable, and nothing is shown about it.
   *
   * The values go in without announcing an edit, so they do not touch the
   * command id: the id's rules are about what the buyer changed after a
   * refusal, and this is not that. They go in only while the form is
   * pristine, so an address the buyer is already typing is never replaced, and
   * only for the buyer who asked: a read that lands after the session moved to
   * somebody else is dropped, as `placeOrder()` drops a reply. Nothing is
   * kept: the address lives in the form, as a typed one does.
   */
  private prefillFromSaved(subject: string): void {
    // A read sent inside the `authenticated` window is one the client already
    // expects to be refused, which restarts it for every screen on the bucket
    // (#572, as `ProductPage` for #161): it waits, and the form stays empty
    // meanwhile, as it does when there is nothing saved.
    if (this.rateLimit.blocked()) {
      this.prefillHeld.set(subject);
      return;
    }
    this.prefillHeld.set(null);
    this.savedAddressApi.read().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (saved) => {
        if (saved === null || this.form.dirty) return;
        if ((this.auth.user()()?.subject ?? null) !== subject) return;
        this.prefilled = true;
        this.form.patchValue(
          {
            line1: saved.line1,
            line2: saved.line2 ?? '',
            city: saved.city,
            postalCode: saved.postalCode,
            country: saved.country,
          },
          { emitEvent: false },
        );
        // Without the event nothing tells this OnPush view the form changed.
        this.changeDetector.markForCheck();
      },
      error: () => undefined,
    });
  }

  placeOrder(): void {
    // Guards the same window the button's [disabled] binding guards, and for
    // the same reason: after a success or an already_committed,
    // handoff.clear() has run but router.navigate() has not resolved yet,
    // identity.isSpent() may already be false again (onSuccess() clears it),
    // and the form is still valid — so a click landing in that gap would
    // otherwise reach currency()'s assertion with a null quote. After an
    // id_reused there is no gap: the page stays, the quote stays null for the
    // rest of its life, and since this method never reads isSpent(), this
    // return is what refuses a resubmit. This is deliberately not an
    // in-flight guard: a double-click before any response lands still sends
    // two requests under the same commandId, and the platform answering the
    // second with request.in_progress is the idempotency mechanism working
    // as designed, not a bug this method should suppress. The button's busy
    // state is shown and the button stays enabled, so that double-click still
    // reaches the platform (client-architecture.md §4): the busy state tells
    // the customer the order is on its way, and this method still sends
    // whatever it is asked to.
    const quote = this.handoff.quote();
    if (quote === null) return;

    const address = this.form.getRawValue();

    const command: PlaceOrderCommand = {
      commandId: this.identity.begin(),
      items: this.cart.lines().map((line) => ({
        productId: line.productId,
        quantity: line.quantity,
      })),
      shippingAddress: {
        line1: address.line1,
        // Empty means absent. AddressDto's Line2 is nullable and the backend
        // reads null as "no second line"; an empty string is a second line
        // that happens to be blank, which is a different claim.
        line2: address.line2.trim() === '' ? null : address.line2,
        city: address.city,
        postalCode: address.postalCode,
        country: address.country,
      },
      currency: quote.currency,
    };

    this.inFlightState.update((count) => count + 1);

    // A reply belongs on screen only while the buyer who sent it is the one
    // signed in and still owns the form, as `OrderDetailPage.cancel()` drops
    // its own. Anyone else would otherwise be taken to that buyer's order, or
    // have their own form replayed under the refused buyer's sign-in. A reply
    // dropped this way spends nothing: the id is held, so the owner's next
    // Place order is a replay of the same order. Nor does it belong once its id
    // has been replaced, by a new form entry or by the success of another press
    // of this one: the reply is about a command the form has moved past, and
    // read now it would be held against the id that replaced it (#425).
    const issuedFor = this.auth.user()()?.subject ?? null;
    const changesAtIssue = this.subjectChanges;
    const stillFor = (): boolean =>
      this.subjectChanges === changesAtIssue &&
      this.identity.current() === command.commandId &&
      (this.auth.user()()?.subject ?? null) === issuedFor;

    this.outstanding.add(stillFor);
    this.ordering.place(command).subscribe({
      next: (orderId) => {
        this.inFlightState.update((count) => count - 1);
        this.outstanding.delete(stillFor);
        if (!stillFor()) {
          this.identity.onDropped(command.commandId);
          return;
        }
        this.replayedAfterSignIn = false;
        this.errorState.set(null);
        this.fieldErrorsState.set({});
        this.identity.onSuccess();
        this.spendQuote();
        this.keepAddressIfAsked(command.shippingAddress);
        void this.router.navigate(['/tabs/cart/placed', orderId]);
      },
      error: (failure: HttpErrorResponse) => {
        this.inFlightState.update((count) => count - 1);
        this.outstanding.delete(stillFor);
        if (!stillFor()) {
          this.identity.onDropped(command.commandId);
          return;
        }
        const displayed = mapError(failure, { permission: PERMISSIONS.ordersWrite });
        this.errorState.set(displayed);
        // Replaced, not merged: every response is the whole of what the
        // platform said about the order just sent, and a field it no longer
        // names has no message to keep.
        this.fieldErrorsState.set(
          displayed.kind === 'validation' ? splitAddressErrors(displayed.fields).byField : {},
        );
        this.identity.onFailure(displayed);

        // command.already_committed: the earlier submission won. Treat it as
        // success pending confirmation and move to the placed page with a note
        // — there is no order id to show, because the platform no longer holds
        // the result. The placed page points at History, which lists it.
        if (displayed.kind === 'alreadyCommitted') {
          this.spendQuote();
          void this.router.navigate(['/tabs/cart/placed', ALREADY_COMMITTED]);
        }

        // command.id_reused: the earlier submission under this id was placed
        // — ADR-057 stores only a success's result, and refuses a different
        // command against it without running the handler — and THIS one,
        // which differs from it (the address, edited since), was not. So the
        // order exists and the basket is spent, as on a 200. The page does
        // not move: the placed page would tell the customer that the order
        // they just sent was placed, which is the one thing this response
        // rules out. Nor does it offer the edited order again under a new
        // id: that order is certainly a second one, and the first can be
        // checked on History before a deliberate second is made. onFailure() has
        // spent the identity, so Place order stays disabled; leaving and
        // coming back through the cart is how a deliberate second order is
        // made.
        if (displayed.kind === 'idReused') this.spendQuote();

        // Spec §6's 401 row: the caller invokes AuthService.signIn() and
        // replays after. What this page replays is THIS order, under the
        // commandId it already holds — `identity.onFailure()` above mints
        // nothing for a signIn kind, and no edit happens in between — so
        // the replay is a replay in the platform's sense too:
        // IdempotencyBehavior keys on subject, operation and commandId, and
        // a second POST under the same id is either the same order coming
        // back or a 409 that says so. That is exactly why auto-replaying
        // here is safe when auto-resubmitting a form generally is not.
        //
        // A 401 is also a refusal at the edge, before the handler: the order
        // it names was never placed. So the replay cannot duplicate one even
        // if the id had been fresh.
        if (displayed.kind === 'signIn') this.signInAndReplay();

        // request.in_progress and every other failure stay on this page. The
        // id is unchanged, so the user's next click is a replay rather than a
        // second order.
      },
    });
  }

  /**
   * Re-authenticate, then send the same order again.
   *
   * On the web this replay does not happen, and that is not a flaw in it:
   * `WebAuthStrategy.signIn()` is `initCodeFlow()`, a top-level navigation
   * to Keycloak, and the heap — this component, its CommandIdentity, the
   * handoff — is destroyed on the way out. The user comes back to a fresh
   * app at `/` (spec §4.1: a reload signs the web session out, and there is
   * no refresh token to avoid the round trip). The replay is written for
   * the interface, not for one strategy: the native strategy (spec §4.2)
   * returns from `signIn()` with the app still standing, and there the
   * customer gets their order placed instead of a banner and a form they
   * have to re-submit by hand.
   *
   * The rejection path is the one `CartPage.getQuote()` documents:
   * `signIn()` rejects with a bare string when discovery fails, which is
   * why `mapError` takes `unknown`.
   *
   * The replay goes out only when the subject that was refused is the one
   * signed in afterwards, as `OrderDetailPage`'s Cancel replay does. The
   * same commandId is the same command only for the same principal —
   * idempotency keys on the subject too — so a native sign-in that someone
   * else completes would otherwise place this basket, to this address, as
   * an order on their account that they never pressed Place order for. A
   * different subject finds the form started again by the constructor's
   * subject effect, nobody signed in is sent nothing, and nothing is sent in
   * anyone else's name. Nor is anything replayed when that effect has started
   * the form again in between, even for the refused subject coming back: what
   * it would send is no longer the order that was refused.
   */
  private signInAndReplay(): void {
    const refusedSubject = this.auth.user()()?.subject ?? null;
    const changesAtRefusal = this.subjectChanges;

    this.auth.signIn().then(
      () => {
        const sameSubject =
          refusedSubject !== null &&
          this.auth.user()()?.subject === refusedSubject &&
          this.subjectChanges === changesAtRefusal;
        // Read here, not when the 401 landed: two 401s pending at once would
        // both have read it unspent and replayed twice (#533).
        // A window that opened while the sign-in was pending is not sent
        // into, and the bound stays unspent: the button is disabled for the
        // window, and a later 401 may still replay once it closes (#584). The
        // 401's sign-in banner is dropped so the window's own, with its
        // countdown, shows instead.
        if (!sameSubject) return;
        // A replay already spent sends nothing either, and the buyer is signed
        // in: the banner would tell them otherwise, so it is dropped too
        // (#599). Pressing Place order again is safe, the command id is held,
        // and a spent bound says so rather than leaving nothing (#610); an
        // open window needs no line, its countdown speaks. Nor does a send
        // still out whose reply the page will read, such as the replay a second
        // 401's sign-in finds sent: it says what became of the order (#653,
        // #727).
        if (this.replayedAfterSignIn || this.rateLimit.blocked()) {
          if (this.errorState()?.kind === 'signIn') {
            const awaited = [...this.outstanding].some((stillFor) => stillFor());
            const silent = this.rateLimit.blocked() || awaited;
            this.errorState.set(silent ? null : notSentError());
          }
          return;
        }
        // Spent where the replay is sent, not before the sign-in settles: a
        // dismissed or foreign sign-in sent nothing, so the bound has not
        // been used (#157).
        this.replayedAfterSignIn = true;
        this.placeOrder();
      },
      (failure: unknown) => this.errorState.set(mapError(failure)),
    );
  }

  /**
   * Saves the address an order was just placed with, when the buyer asked. The
   * order is already placed, so a refusal here costs the buyer only the
   * convenience and is not shown: the next checkout starts empty, as it did
   * before the feature. Only a 200 reaches here, not an already_committed or
   * an id_reused, where the address on screen may not be the one that was
   * placed.
   */
  private keepAddressIfAsked(address: Address): void {
    if (!this.saveAddress.value) return;
    this.saveAddress.reset();
    this.savedAddressApi.save(address).subscribe({ error: () => undefined });
  }

  /**
   * The three paths that end the checkout flow — a 200,
   * command.already_committed and command.id_reused — need the same two
   * writes, and for the same reason: the order exists (or, for
   * already_committed, might as well), so the basket that produced it is
   * spent. Clearing only the cart is half of that: quoteGuard reads the
   * handoff to decide whether this route is reachable at all, so a quote left
   * behind lets the user navigate back into checkout with an emptied cart and
   * be waved straight through. CartPage clears the handoff whenever the
   * basket or currency changes (invalidateQuote()); this is the other half of
   * that same contract, for the path where the basket empties because the
   * order was placed rather than edited.
   */
  private spendQuote(): void {
    this.cart.clear();
    this.handoff.clear();
  }
}
