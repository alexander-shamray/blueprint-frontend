import {
  ChangeDetectionStrategy,
  Component,
  Signal,
  WritableSignal,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import {
  IonButton,
  IonInfiniteScroll,
  IonInfiniteScrollContent,
  IonInput,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonNote,
  IonThumbnail,
} from '@ionic/angular';
import { CatalogApi } from '@core/api/catalog.api';
import { OwnProduct, PERMISSIONS } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { CatalogRefresh } from '@core/catalog/catalog-refresh';
import { CommandIdentity } from '@core/commands/command-id';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { PagedList, ScrollEvent } from '@core/flows/paged-list';
import { ReplayOnce } from '@core/flows/replay-once';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { LoadUntilFullDirective } from '@shared/load-until-full.directive';
import { MoneyPipe } from '@shared/money.pipe';
import { notSentError } from '@shared/not-sent-error';
import { SkeletonListComponent } from '@shared/skeleton-list.component';

/** `Amount`'s messages from a 400, apart from the keys no control here owns. */
function splitAmountErrors(fields: Readonly<Record<string, readonly string[]>> | undefined): {
  readonly amount: readonly string[];
  readonly rest: Readonly<Record<string, readonly string[]>>;
} {
  const rest: Record<string, readonly string[]> = {};
  let amount: readonly string[] = [];
  for (const [key, messages] of Object.entries(fields ?? {})) {
    if (key.toLowerCase() === 'amount') amount = [...amount, ...messages];
    else rest[key] = messages;
  }
  return { amount, rest };
}

/** The banner's own sentence for an edited request that was not applied, with no refusal to quote. */
const NOT_APPLIED: DisplayError = { kind: 'idReused', title: '', detail: null };

/**
 * The seller's own products, to reprice or withdraw. The list keeps the withdrawn
 * ones, which the public reads leave out (backend ADR-074). Nothing undoes a
 * withdrawal, so its button asks once more before it sends.
 */
@Component({
  selector: 'app-own-products',
  standalone: true,
  imports: [
    DatePipe,
    IonButton,
    IonInfiniteScroll,
    IonInfiniteScrollContent,
    IonInput,
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    IonThumbnail,
    ReactiveFormsModule,
    EmptyStateComponent,
    ErrorBannerComponent,
    LoadUntilFullDirective,
    MoneyPipe,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-list-header><h2 i18n="@@own.title">Your products</h2></ion-list-header>

    <app-error-banner
      [error]="actionError() ?? error() ?? rateLimit.refusal()"
      [retryInSeconds]="rateLimit.remaining()"
    />

    @if (error()) {
      <ion-button
        expand="block"
        fill="outline"
        [disabled]="rateLimit.blocked()"
        (click)="retryLoad()"
        i18n="@@action.tryAgain"
        >Try again</ion-button
      >
    }

    @if (showSkeleton()) {
      <app-skeleton-list />
    }

    @if (isEmpty()) {
      <app-empty-state
        heading="Nothing published yet"
        i18n-heading="@@products.emptyHeading"
        icon="cloud-upload-outline"
        message="Products you publish from this account appear here."
        i18n-message="@@own.emptyMessage"
      />
    }

    <ion-list>
      @for (product of products(); track product.productId) {
        <ion-item data-testid="own-product">
          @if (product.thumbnailUrl) {
            <ion-thumbnail slot="start">
              <img [src]="product.thumbnailUrl" [alt]="product.name" />
            </ion-thumbnail>
          }

          <ion-label>
            <h2>{{ product.name }}</h2>
            @if (product.amount !== null && product.currency !== null) {
              <ion-note>{{ product.amount | money: product.currency }}</ion-note>
            } @else {
              <ion-note data-testid="unpriced" i18n="@@own.unpriced">No price yet</ion-note>
            }
            @if (product.withdrawnAt; as withdrawnAt) {
              <p class="withdrawn" data-testid="withdrawn" i18n="@@own.withdrawn">
                Withdrawn {{ withdrawnAt | date: 'medium' }}
              </p>
            } @else if (product.status === 'Draft') {
              <p data-testid="draft" i18n="@@own.draft">Draft, not on sale</p>
            } @else {
              <p i18n="@@own.published">Published {{ product.publishedAt | date: 'medium' }}</p>
            }
          </ion-label>

          @if (!product.withdrawnAt) {
            @if (pricing() === product.productId && product.currency !== null) {
              <!--
                The new price, in the currency the product already has: a price
                cannot change currency (product.currency_fixed), so there is no
                picker, and the amount goes out as typed.
              -->
              <div slot="end" class="reprice" role="group" [attr.aria-label]="repriceLabel(product.name)">
                <ion-input
                  type="number"
                  inputmode="decimal"
                  [formControl]="priceControl"
                  [autofocus]="true"
                  [label]="newPriceLabel(product.currency)"
                  data-testid="price-input"
                ></ion-input>
                @for (message of priceMessages(); track $index) {
                  <ion-note class="field-error" color="danger" data-field="amount" role="alert">{{ message }}</ion-note>
                }
                @if (isRepricing(product)) {
                  <ion-note data-testid="repricing" role="status" i18n="@@own.saving">Saving…</ion-note>
                }
                <ion-button
                  fill="solid"
                  data-testid="confirm-reprice"
                  [disabled]="priceControl.invalid || rateLimit.blocked()"
                  (click)="reprice(product)"
                  i18n="@@own.save"
                  >Save</ion-button
                >
                <ion-button fill="clear" data-testid="cancel-reprice" (click)="cancelReprice()" i18n="@@own.cancel"
                  >Cancel</ion-button
                >
              </div>
            } @else if (confirming() === product.productId) {
              <div slot="end" class="confirm" role="group" [attr.aria-label]="withdrawLabel(product.name)">
                @if (isPending(product)) {
                  <ion-note data-testid="withdrawing" i18n="@@own.withdrawing">Withdrawing…</ion-note>
                } @else {
                  <ion-note i18n="@@own.confirm">Withdraw for good?</ion-note>
                }
                <ion-button
                  fill="solid"
                  color="danger"
                  data-testid="confirm-withdraw"
                  [disabled]="rateLimit.blocked()"
                  (click)="withdraw(product)"
                  i18n="@@own.withdraw"
                  >Withdraw</ion-button
                >
                <ion-button fill="clear" (click)="cancelWithdraw()" i18n="@@own.keep">Keep</ion-button>
              </div>
            } @else {
              <!-- A draft with no price has no currency to send it in, so no reprice. -->
              @if (product.currency !== null) {
                <ion-button
                  slot="end"
                  fill="clear"
                  data-testid="reprice"
                  (click)="askToReprice(product)"
                  i18n="@@own.reprice"
                  >Reprice</ion-button
                >
              }
              <ion-button
                slot="end"
                fill="clear"
                color="danger"
                data-testid="withdraw"
                (click)="askToWithdraw(product)"
                i18n="@@own.withdraw"
                >Withdraw</ion-button
              >
            }
          }
        </ion-item>
      }
    </ion-list>

    @if (reachedEnd()) {
      <p class="end" data-testid="end-of-own-list" i18n="@@own.end">That is everything this account has published.</p>
    }

    <ion-infinite-scroll [appLoadUntilFull]="list" [disabled]="!canLoadMore()" (ionInfinite)="loadMore($event)">
      <ion-infinite-scroll-content></ion-infinite-scroll-content>
    </ion-infinite-scroll>
  `,
  styles: `
    .withdrawn {
      color: var(--ion-color-medium);
    }
    .confirm {
      display: flex;
      align-items: center;
      gap: 0.25rem;
    }
    .reprice {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.25rem;
    }
    .field-error {
      display: block;
      font-size: 0.875rem;
    }
    .end {
      text-align: center;
      color: var(--ion-color-medium);
      padding: 1rem;
    }
  `,
})
export class OwnProductsComponent {
  protected repriceLabel(name: string): string {
    return $localize`:@@own.repriceGroup:Reprice ${name}:name:`;
  }

  protected newPriceLabel(currency: string): string {
    return $localize`:@@own.newPrice:New price in ${currency}:currency:`;
  }

  protected withdrawLabel(name: string): string {
    return $localize`:@@own.withdrawGroup:Withdraw ${name}:name:`;
  }

  private readonly catalog = inject(CatalogApi);
  private readonly catalogRefresh = inject(CatalogRefresh);
  private readonly auth = inject(AuthService);
  private readonly user = this.auth.user();

  /**
   * The `authenticated` bucket: `catalog-own` and `catalog-write` both name it,
   * so the list and the withdrawal share it with Publish, the quote and the
   * order calls, and not with the Products tab's anonymous one.
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  /** The expiry of the token the latest list read went out with. */
  private sentWithExpiry = 0;

  /** A publish, a withdrawal or a reprice asks for the reload through `CatalogRefresh`. */
  protected readonly list = new PagedList<OwnProduct>({
    fetch: (cursor) => {
      this.sentWithExpiry = this.user()?.expiresAt ?? 0;
      return this.catalog.mine(cursor);
    },
    rateLimit: this.rateLimit,
    permission: PERMISSIONS.catalogWrite,
    refresh: this.catalogRefresh.current,
  });

  readonly products = this.list.items;
  /** A page of the list failed to load. */
  readonly error = this.list.error;
  readonly showSkeleton = this.list.showSkeleton;
  readonly isEmpty = this.list.isEmpty;
  readonly reachedEnd = this.list.reachedEnd;
  readonly canLoadMore = this.list.canLoadMore;

  /**
   * One id per product's withdrawal, because the id belongs to the action (spec
   * §5.3). Held across a failure, so the retry of a withdrawal that may have
   * committed is the same command, and gone after a success.
   */
  private readonly identities = new Map<string, CommandIdentity>();

  /** Bumped when the subject changes, so a reply for the last subject lands on nothing. */
  private subjectChanges = 0;

  /** One replay after a sign-in for each product's withdrawal, and one for its reprice. */
  private readonly replay = new ReplayOnce(this.auth, this.rateLimit);

  /**
   * Requests out and unanswered: each is its `ownsId`, false once the id it
   * went under is retired, mapped to its replay key.
   */
  private readonly outstanding = new Map<() => boolean, string>();

  private readonly actionErrorSignal = signal<DisplayError | null>(null);
  private readonly confirmingSignal = signal<string | null>(null);
  /** Withdrawals out, per product: a count, since a second press sends a second request. */
  private readonly pendingSignal = signal<ReadonlyMap<string, number>>(new Map());

  /** The product whose price is being typed, if any: one editor at a time. */
  private readonly pricingSignal = signal<string | null>(null);
  /** Reprice requests out, per product: a count, since a second press sends a second request. */
  private readonly repricingSignal = signal<ReadonlyMap<string, number>>(new Map());
  /**
   * A 400's messages for the amount, which sit under the field and leave the
   * banner. Held with the product they are about: the field is shared by the
   * rows, and a late answer for one must not appear under another's editor.
   */
  private readonly priceMessagesSignal = signal<{
    readonly productId: string;
    readonly messages: readonly string[];
  } | null>(null);
  /**
   * One id per product's reprice, apart from its withdrawal's: they are two
   * commands, and the backend keys each on its own operation. Held across a
   * failure that may have committed; gone after a success.
   */
  private readonly priceIdentities = new Map<string, CommandIdentity>();
  /** The amounts pressed under each product's current reprice id, the latest last. */
  private readonly pressedAmounts = new Map<string, readonly number[]>();
  /** The open editor's amount has been typed, and is not only the seed it opened with. */
  private amountTyped = false;
  /** Retired ids whose later amount the seller has been told was not applied. */
  private readonly toldNotApplied = new WeakSet<CommandIdentity>();

  /**
   * `Validators.required` and no more: it accepts `0`, which is a price
   * (`client-architecture.md` §12, "A product may cost nothing"), and the rest of
   * the rules are the backend's, answered per field.
   */
  readonly priceControl = new FormControl<number | null>(null, { validators: Validators.required });

  /** The last withdrawal or reprice was refused, or failed on the way. */
  readonly actionError: Signal<DisplayError | null> = this.actionErrorSignal.asReadonly();
  /** The product whose Withdraw has been pressed once and waits on the second press. */
  readonly confirming: Signal<string | null> = this.confirmingSignal.asReadonly();
  /** The product whose price is open for typing. */
  readonly pricing: Signal<string | null> = this.pricingSignal.asReadonly();
  /** The amount's messages for the open editor, and only for it. */
  readonly priceMessages = computed<readonly string[]>(() => {
    const held = this.priceMessagesSignal();
    return held !== null && held.productId === this.pricingSignal() ? held.messages : [];
  });

  constructor() {
    // Held while a window is open: the client already expects a read sent then
    // to be refused, which would start the window again.
    this.list.restartOrHold();

    // An edit after a validation failure releases the id, as the order form's
    // does; after any other failure the id is held (`CommandIdentity.onEdit`).
    // The messages were about the value that was sent, so they go with it.
    this.priceControl.valueChanges.subscribe(() => {
      this.amountTyped = true;
      const productId = this.pricingSignal();
      if (productId !== null) {
        this.priceIdentities.get(productId)?.onEdit();
        this.clearPriceMessages(productId);
      }
    });

    // A different subject sees nothing of the last one's list. The Publish page
    // renders this list only while somebody is signed in, so a sign-out destroys
    // it; on native a subject can still change without one, A to B directly.
    let lastSeen = untracked(() => this.user()?.subject ?? null);
    effect(() => {
      const subject = this.user()?.subject ?? null;
      if (subject === lastSeen) return;
      lastSeen = subject;
      untracked(() => {
        this.subjectChanges++;
        this.identities.clear();
        this.priceIdentities.clear();
        this.pressedAmounts.clear();
        this.replay.rearmAll();
        this.pendingSignal.set(new Map());
        this.repricingSignal.set(new Map());
        this.pricingSignal.set(null);
        this.priceMessagesSignal.set(null);
        this.confirmingSignal.set(null);
        this.actionErrorSignal.set(null);
        this.list.clear();
        if (subject !== null) this.list.restartOrHold();
      });
    });

    // On native `user()` stays set while the access token expires and renews on
    // a timer, so a list read in that gap stops on a 401. The renewal changes
    // only `expiresAt` and may land on either side of that 401, so it is compared
    // with the expiry the read was sent with.
    effect(() => {
      const renewed = (this.user()?.expiresAt ?? 0) > this.sentWithExpiry;
      if (this.error()?.kind !== 'signIn' || !renewed || this.rateLimit.blocked()) return;
      untracked(() => this.retryLoad());
    });
  }

  /** Restarts from the first page, keeping the rows until it lands. */
  reload(): void {
    this.list.restart();
  }

  loadMore(event?: ScrollEvent): void {
    this.list.loadMore(event);
  }

  retryLoad(): void {
    this.list.retry();
  }

  isPending(product: OwnProduct): boolean {
    return (this.pendingSignal().get(product.productId) ?? 0) > 0;
  }

  askToWithdraw(product: OwnProduct): void {
    this.actionErrorSignal.set(null);
    this.cancelReprice();
    this.confirmingSignal.set(product.productId);
  }

  cancelWithdraw(): void {
    this.confirmingSignal.set(null);
  }

  /**
   * Not refused while another is out: the body carries the command id, so a second
   * press is a replay the platform answers (`client-architecture.md` §4). Returns
   * whether a request went out, since only a send spends the one replay (§22).
   */
  withdraw(product: OwnProduct): boolean {
    // The bindings refuse these too, but a replay after a sign-in skips them.
    if (product.withdrawnAt !== null || this.rateLimit.blocked()) return false;

    const identity = this.identityFor(product.productId);
    const changesAtIssue = this.subjectChanges;
    const ownsId = (): boolean => this.identities.get(product.productId) === identity;
    this.setPending(product.productId, true);
    this.actionErrorSignal.set(null);

    this.outstanding.set(ownsId, `withdraw:${product.productId}`);
    this.catalog.withdraw(product.productId, { commandId: identity.begin() }).subscribe({
      next: () => {
        this.outstanding.delete(ownsId);
        if (this.subjectChanges !== changesAtIssue) return;
        this.setPending(product.productId, false);
        if (!ownsId()) return;
        this.withdrawn(product.productId);
      },
      error: (failure: unknown) => {
        this.outstanding.delete(ownsId);
        if (this.subjectChanges !== changesAtIssue) return;
        this.setPending(product.productId, false);
        // A success of another press retired this id: what this reply says
        // is about a command the row has moved past.
        if (!ownsId()) return;
        const displayed = mapError(failure, { permission: PERMISSIONS.catalogWrite });
        identity.onFailure(displayed);

        // Both say this id's withdrawal was applied before, and the body is
        // the id alone, so there is no edited request it could have been:
        // the product is withdrawn, and the list is told so by reading it.
        if (displayed.kind === 'alreadyCommitted' || displayed.kind === 'idReused') {
          this.withdrawn(product.productId);
          return;
        }

        this.actionErrorSignal.set(displayed);

        // Spec §6's 401 row: refused at the edge, so nothing was withdrawn, and
        // the same command sent again after a sign-in is the first one arriving
        // with a token.
        if (displayed.kind === 'signIn') {
          this.signInAndReplay(`withdraw:${product.productId}`, ownsId, () => this.withdraw(product));
          return;
        }

        // 422 `product.withdrawn` is a withdrawal made from somewhere else, and
        // 404 `product.not_found` a product this account does not own: in both
        // the row on screen is stale, so this list is read again and the banner
        // says why. The Products tab is left alone, since the public listing
        // already leaves out a withdrawn product.
        if (displayed.kind === 'rule' || (failure instanceof HttpErrorResponse && failure.status === 404)) {
          this.confirmingSignal.set(null);
          this.reload();
        }
      },
    });
    return true;
  }

  /**
   * `CatalogRefresh` reaches both lists: the Products tab drops the product, and
   * this one reads the row back with its `withdrawnAt`, because the time is the
   * server's and the client stamps none of its own.
   */
  private withdrawn(productId: string): void {
    this.identities.delete(productId);
    this.replay.rearm(`withdraw:${productId}`);
    this.confirmingSignal.set(null);
    // A second press's `request.in_progress` may have landed first; the
    // withdrawal it was waiting on is the answer that counts.
    this.actionErrorSignal.set(null);
    this.catalogRefresh.request();
  }

  /**
   * Nothing is sent again once the refused id is retired: the reply that retired it
   * has said what became of the command, and a newer one may have run since.
   * With nothing sent again, a send of this command still out speaks for itself,
   * but only while it owns its id: a retired one's reply is dropped, bar an
   * `idReused` (`client-architecture.md` §12, "A row's action the list will read").
   */
  private signInAndReplay(key: string, ownsRefusedId: () => boolean, send: () => boolean): void {
    const changesAtRefusal = this.subjectChanges;
    const awaited = (): boolean => [...this.outstanding].some(([ownsId, sent]) => sent === key && ownsId());

    this.replay.signInAndReplay({
      key,
      error: this.actionErrorSignal,
      still: () => this.subjectChanges === changesAtRefusal && ownsRefusedId(),
      send,
      unsent: () => (awaited() ? null : notSentError()),
    });
  }

  askToReprice(product: OwnProduct): void {
    this.actionErrorSignal.set(null);
    this.confirmingSignal.set(null);
    this.priceMessagesSignal.set(null);
    this.pricingSignal.set(product.productId);
    // Without the event: seeding the field is not an edit of it.
    this.priceControl.setValue(product.amount, { emitEvent: false });
    this.amountTyped = false;
  }

  cancelReprice(): void {
    this.pricingSignal.set(null);
    this.priceMessagesSignal.set(null);
  }

  isRepricing(product: OwnProduct): boolean {
    return (this.repricingSignal().get(product.productId) ?? 0) > 0;
  }

  /**
   * The amount goes out as typed: the client rounds nothing (`client-architecture.md`
   * §9), and the currency's rules and the bound are the backend's. Not refused
   * while another reprice is out, for the reason `withdraw()` gives.
   */
  reprice(product: OwnProduct): void {
    const amount = this.priceControl.value;
    if (this.priceControl.invalid || amount === null) return;
    if (!this.sendReprice(product, amount)) return;
    this.pressedAmounts.set(product.productId, [...(this.pressedAmounts.get(product.productId) ?? []), amount]);
  }

  /**
   * The amount is an argument because the rows share one field. The seller may have
   * opened another row by the time a sign-in returns, and a replay that read the
   * field again would send that row's amount under this row's id.
   */
  private sendReprice(product: OwnProduct, amount: number): boolean {
    if (product.withdrawnAt !== null || product.currency === null || this.rateLimit.blocked()) {
      return false;
    }

    const identity = this.priceIdentityFor(product.productId);
    const changesAtIssue = this.subjectChanges;
    const ownsId = (): boolean => this.priceIdentities.get(product.productId) === identity;
    this.adjustCount(this.repricingSignal, product.productId, +1);
    this.actionErrorSignal.set(null);
    this.clearPriceMessages(product.productId);

    this.outstanding.set(ownsId, `price:${product.productId}`);
    this.catalog
      .changePrice(product.productId, {
        commandId: identity.begin(),
        amount,
        currency: product.currency,
      })
      .subscribe({
        next: () => {
          this.outstanding.delete(ownsId);
          if (this.subjectChanges !== changesAtIssue) return;
          this.adjustCount(this.repricingSignal, product.productId, -1);
          if (!ownsId()) return;
          this.repriced(
            product.productId,
            this.wantedAmount(product.productId, amount) === amount ? null : NOT_APPLIED,
          );
        },
        error: (failure: unknown) => {
          this.outstanding.delete(ownsId);
          if (this.subjectChanges !== changesAtIssue) return;
          this.adjustCount(this.repricingSignal, product.productId, -1);
          const displayed = mapError(failure, { permission: PERMISSIONS.catalogWrite });
          // An earlier reply retired this id, so this late failure must not
          // banner over its outcome or replay under a new id. `idReused` is the
          // exception: it says that an edited press sent under the same id was
          // not applied, unless the retiring reply has already said so.
          const owned = ownsId();
          if (!owned && (displayed.kind !== 'idReused' || this.toldNotApplied.has(identity))) return;
          if (owned) identity.onFailure(displayed);

          // This id's reprice was applied before, and the list is told so by
          // reading it. Which of several amounts was applied it does not say.
          if (displayed.kind === 'alreadyCommitted') {
            const wanted = this.wantedAmount(product.productId, amount);
            const sent = [amount, ...(this.pressedAmounts.get(product.productId) ?? [])];
            this.repriced(product.productId, sent.every((each) => each === wanted) ? null : displayed);
            return;
          }

          // The first reprice under this id committed, and this one, its amount
          // edited since, did not: the banner says so, and the list is read again
          // for the price that stands. A retired id's reply leaves the slot alone,
          // because a newer press may hold it, with its own editor and replay key.
          if (displayed.kind === 'idReused') {
            if (owned) this.finishPricing(product.productId);
            this.actionErrorSignal.set(displayed);
            this.reload();
            return;
          }

          if (displayed.kind === 'validation') {
            const { amount: messages, rest } = splitAmountErrors(displayed.fields);
            this.priceMessagesSignal.set({ productId: product.productId, messages });
            this.actionErrorSignal.set({
              ...displayed,
              fields: Object.keys(rest).length > 0 ? rest : undefined,
            });
            return;
          }

          this.actionErrorSignal.set(displayed);

          // Spec §6's 401 row, as a withdrawal answers it.
          if (displayed.kind === 'signIn') {
            this.signInAndReplay(`price:${product.productId}`, ownsId, () => this.sendReprice(product, amount));
            return;
          }

          // 422 (`product.withdrawn`, `product.currency_fixed`) and 404 (a
          // product this account does not own): the row on screen is stale, so
          // the editor closes, the list is read again and the banner says why.
          if (displayed.kind === 'rule' || (failure instanceof HttpErrorResponse && failure.status === 404)) {
            this.finishPricing(product.productId);
            this.reload();
          }
        },
      });
    return true;
  }

  /**
   * The Products tab and this list both read the row back, so the price on screen
   * is the server's and never the typed one. A cart that holds the product keeps
   * the listing price it was added at, because its quote is the one that counts.
   * With `unapplied`, a later amount was not applied: the banner says so, and an
   * open editor keeps it for a press under a new id.
   */
  private repriced(productId: string, unapplied: DisplayError | null): void {
    const identity = this.priceIdentities.get(productId);
    if (unapplied === null) this.finishPricing(productId);
    else this.retirePriceId(productId);
    if (unapplied !== null && identity) this.toldNotApplied.add(identity);
    this.actionErrorSignal.set(unapplied);
    this.catalogRefresh.request();
  }

  /** The amount the seller last asked for: the one typed in the open editor, or else the last one pressed. */
  private wantedAmount(productId: string, sent: number): number | null {
    if (this.pricingSignal() === productId && this.amountTyped) return this.priceControl.value;
    return this.pressedAmounts.get(productId)?.at(-1) ?? sent;
  }

  private retirePriceId(productId: string): void {
    this.priceIdentities.delete(productId);
    this.pressedAmounts.delete(productId);
    this.replay.rearm(`price:${productId}`);
  }

  private finishPricing(productId: string): void {
    this.retirePriceId(productId);
    if (this.pricingSignal() === productId) this.pricingSignal.set(null);
    this.clearPriceMessages(productId);
  }

  /** Clears the amount's messages if they are this product's, and leaves another row's alone. */
  private clearPriceMessages(productId: string): void {
    if (this.priceMessagesSignal()?.productId === productId) this.priceMessagesSignal.set(null);
  }

  private priceIdentityFor(productId: string): CommandIdentity {
    let identity = this.priceIdentities.get(productId);
    if (!identity) {
      identity = new CommandIdentity();
      this.priceIdentities.set(productId, identity);
    }
    return identity;
  }

  private identityFor(productId: string): CommandIdentity {
    let identity = this.identities.get(productId);
    if (!identity) {
      identity = new CommandIdentity();
      this.identities.set(productId, identity);
    }
    return identity;
  }

  private setPending(productId: string, pending: boolean): void {
    this.adjustCount(this.pendingSignal, productId, pending ? 1 : -1);
  }

  /** Moves one product's count of requests out by a step, and drops the entry at zero. */
  private adjustCount(counts: WritableSignal<ReadonlyMap<string, number>>, productId: string, step: 1 | -1): void {
    counts.update((current) => {
      const next = new Map(current);
      const count = Math.max(0, (next.get(productId) ?? 0) + step);
      if (count === 0) next.delete(productId);
      else next.set(productId, count);
      return next;
    });
  }
}
