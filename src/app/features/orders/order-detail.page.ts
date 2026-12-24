import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DOCUMENT, DatePipe } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonNote,
  IonRefresher,
  IonRefresherContent,
  IonText,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { OrderingApi } from '@core/api/ordering.api';
import { OrdersApi } from '@core/api/orders.api';
import { CANCELLATION_STATUSES, CancelOrderReason, OrderDetail, PERMISSIONS } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { ReplayOnce } from '@core/flows/replay-once';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
import { notSentError } from '@shared/not-sent-error';
import { OrderStatusComponent, statusLabel } from '@shared/order-status.component';
import { SkeletonListComponent } from '@shared/skeleton-list.component';
import { AMENDABLE_READ_MS, canBeAmended } from './order-changes';
import { OrderLinesComponent } from './order-lines.component';
import { OrderProposalComponent } from './order-proposal.component';
import { OrderReceiptsComponent } from './order-receipts.component';
import { ProposalReply } from './proposal-reply';

/** One row of the timeline: a fact the BFF supplied, or a step it has not reached. */
export interface TimelineStep {
  readonly key: string;
  readonly label: string;
  /** The BFF's timestamp, displayed as sent; null for a step not reached yet. */
  readonly at: string | null;
  /** An unhappy ending or a refund, drawn as a step rather than as an error. */
  readonly ending: boolean;
}

/** The forward steps, in the BFF's rank order. Keyed by name, as `OrderTimeline` is. */
const FORWARD = [
  { key: 'placed', label: $localize`:@@status.placed:Placed` },
  { key: 'confirmed', label: $localize`:@@status.confirmed:Confirmed` },
  { key: 'dispatched', label: $localize`:@@status.dispatched:Dispatched` },
  { key: 'delivered', label: $localize`:@@status.delivered:Delivered` },
] as const;

/**
 * The BFF's timestamps where it keys them, with no step or date derived
 * (`client-architecture.md` §7). The status decides the shape: a cancelled order
 * shows the steps it reached and its ending, any other every forward step.
 */
export function timelineOf(order: OrderDetail): readonly TimelineStep[] {
  const ended = (CANCELLATION_STATUSES as readonly string[]).includes(order.status);
  const steps: TimelineStep[] = FORWARD.filter((step) => !ended || order.timeline[step.key] !== null).map((step) => ({
    ...step,
    at: order.timeline[step.key],
    ending: false,
  }));

  if (ended) {
    steps.push({
      key: order.status,
      label: statusLabel(order.status),
      at: order.timeline.cancelled,
      ending: true,
    });
  }

  if (order.refunded) {
    steps.push({
      key: 'refunded',
      label: $localize`:@@timeline.refunded:Refunded`,
      at: order.refundedAt,
      ending: true,
    });
  }

  return steps;
}

/**
 * Spec §5.7's tracking detail, pushed on the History tab's stack. The read's
 * `cancellable` is a hint from a projection that lags the command, so Cancel can
 * be offered for an order that answers 422, and the banner shows that as sent.
 */
@Component({
  selector: 'app-order-detail',
  standalone: true,
  imports: [
    DatePipe,
    IonBackButton,
    IonButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    IonRefresher,
    IonRefresherContent,
    IonText,
    IonTitle,
    IonToolbar,
    ErrorBannerComponent,
    MoneyPipe,
    OrderLinesComponent,
    OrderProposalComponent,
    OrderReceiptsComponent,
    OrderStatusComponent,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/tabs/orders"></ion-back-button></ion-buttons>
        <ion-title i18n="@@detail.title">Order</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <ion-refresher slot="fixed" [disabled]="rateLimit.blocked()" (ionRefresh)="refresh($event)">
        <ion-refresher-content></ion-refresher-content>
      </ion-refresher>

      <app-error-banner [error]="error() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

      @if (loadError()) {
        <ion-button
          expand="block"
          fill="outline"
          [disabled]="rateLimit.blocked()"
          (click)="load()"
          i18n="@@action.tryAgain"
          >Try again</ion-button
        >
      }

      @if (order(); as o) {
        <ion-item>
          <ion-label>
            <h2 i18n="@@detail.order">Order</h2>
            <ion-text
              ><code>{{ o.orderId }}</code></ion-text
            >
          </ion-label>
          <app-order-status slot="end" [status]="o.status" />
        </ion-item>

        @if (o.proposal; as proposal) {
          <app-order-proposal
            [order]="o"
            [proposal]="proposal"
            [answered]="reply.answered()"
            [disabled]="reply.sending() || rateLimit.blocked()"
            (answer)="reply.send($event)"
          />
        }

        <ion-list data-testid="timeline">
          <ion-list-header><ion-label i18n="@@detail.progress">Progress</ion-label></ion-list-header>
          @for (step of timeline(); track step.key) {
            <ion-item [class.pending]="step.at === null" [class.ending]="step.ending">
              <ion-label>
                <h3>{{ step.label }}</h3>
                <p>
                  @if (step.at; as at) {
                    {{ at | date: 'medium' }}
                  } @else {
                    <ng-container i18n="@@detail.notReached">Not reached yet</ng-container>
                  }
                </p>
              </ion-label>
            </ion-item>
          }
        </ion-list>

        @if (o.shipment?.trackingNumber; as tracking) {
          <ion-item>
            <ion-label>
              <h3 i18n="@@detail.tracking">Carrier tracking number</h3>
              <ion-text
                ><code>{{ tracking }}</code></ion-text
              >
            </ion-label>
          </ion-item>
        }

        <app-order-lines [order]="o" />

        @if (o.payment; as payment) {
          <ion-list>
            <ion-list-header><ion-label i18n="@@detail.payment">Payment</ion-label></ion-list-header>
            @if (payment.amount; as amount) {
              <ion-item>
                <ion-label>
                  <h3 i18n="@@detail.authorised">Authorised</h3>
                  @if (payment.authorisedAt; as at) {
                    <p>{{ at | date: 'medium' }}</p>
                  }
                </ion-label>
                <ion-note slot="end">{{ amount.amount | money: amount.currency }}</ion-note>
              </ion-item>
            }
            @if (payment.refundedAmount; as refunded) {
              <ion-item>
                <ion-label><h3 i18n="@@detail.refunded">Refunded</h3></ion-label>
                <ion-note slot="end">{{ refunded.amount | money: refunded.currency }}</ion-note>
              </ion-item>
            }
          </ion-list>
        }

        @if (o.receiptIssuedAt; as issuedAt) {
          <app-order-receipts [orderId]="o.orderId" [issuedAt]="issuedAt" />
        }

        @if (cancelled()) {
          <ion-item>
            <ion-note i18n="@@detail.cancelAccepted">
              Cancellation accepted: the platform answered 204. The progress above changes once the order read records
              it.
            </ion-note>
          </ion-item>
        } @else if (o.cancellable) {
          <ion-item>
            <ion-note i18n="@@detail.cancelNote">Cancelling here is recorded as the customer's own request.</ion-note>
          </ion-item>

          <!--
            Disabled for the length of a 429 window as well (spec §6). The
            banner above is counting the window down.
          -->
          <ion-button expand="block" [disabled]="rateLimit.blocked()" (click)="cancel()" i18n="@@detail.cancel">
            Cancel order
          </ion-button>
        } @else if (cannotCancelReason(); as reason) {
          <ion-item
            ><ion-note data-testid="cannot-cancel">{{ reason }}</ion-note></ion-item
          >
        }

        <ion-item>
          <ion-note i18n="@@detail.asOf">
            As the platform last recorded it, {{ o.asOf | date: 'medium' }}. Pull down to check again.
          </ion-note>
        </ion-item>
      } @else if (loading()) {
        <app-skeleton-list [rows]="4" />
      }
    </ion-content>
  `,
  styles: `
    .pending h3,
    .pending p {
      color: var(--ion-color-medium);
    }
    .ending h3 {
      font-weight: 600;
    }
  `,
})
export class OrderDetailPage {
  private readonly orders = inject(OrdersApi);
  private readonly ordering = inject(OrderingApi);
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  private readonly document = inject(DOCUMENT);
  private readonly user = this.auth.user();

  /**
   * The only reason a customer can truthfully give. The other codes are facts
   * the platform discovers, such as a declined payment, and the cancel route
   * refuses them with a 400 (`client-architecture.md` §12, backend ADR-087).
   */
  private static readonly USER_REASON: CancelOrderReason = 'customer_request';

  /** Reactive for the reason `OrderPlacedPage.orderId` gives: a reused route keeps emitting. */
  readonly orderId = toSignal(this.route.paramMap.pipe(map((params) => params.get('id') ?? '')), {
    initialValue: this.route.snapshot.paramMap.get('id') ?? '',
  });

  private readonly orderState = signal<OrderDetail | null>(null);
  private readonly loadingState = signal(false);
  /** The read's failure, apart from a command's: only the read's offers Try again. */
  private readonly loadErrorState = signal<DisplayError | null>(null);
  private readonly commandErrorState = signal<DisplayError | null>(null);
  private readonly cancelledState = signal(false);

  readonly order = this.orderState.asReadonly();
  readonly loading = this.loadingState.asReadonly();
  readonly loadError = this.loadErrorState.asReadonly();
  readonly cancelled = this.cancelledState.asReadonly();
  readonly error = computed(() => this.commandErrorState() ?? this.loadErrorState());

  readonly timeline = computed(() => {
    const order = this.orderState();
    return order === null ? [] : timelineOf(order);
  });

  /**
   * Why there is no Cancel button. Only the two shipping statuses need a
   * sentence: for an order that was cancelled the timeline's ending says so.
   */
  readonly cannotCancelReason = computed(() => {
    switch (this.orderState()?.status) {
      case 'dispatched':
        return $localize`:@@detail.cannotCancelDispatched:This order has been dispatched, so it can no longer be cancelled.`;
      case 'delivered':
        return $localize`:@@detail.cannotCancelDelivered:This order has been delivered, so it can no longer be cancelled.`;
      default:
        return null;
    }
  });

  /** Spec §6's 429 row — the gateway's authenticated bucket, which the read and the cancel share. */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  private readonly replay = new ReplayOnce(this.auth, this.rateLimit);

  protected readonly reply = new ProposalReply({
    ordering: this.ordering,
    replay: this.replay,
    order: this.orderState,
    error: this.commandErrorState,
    reread: () => this.load(),
  });

  /** Between Ionic's enter and leave hooks. Construction counts as entering. */
  private readonly entered = signal(true);

  private readonly watching = computed(() => {
    const order = this.orderState();
    return this.entered() && order !== null && canBeAmended(order);
  });

  /** A cancel is out, and the page will still read its reply. */
  private readonly cancelling = signal(false);

  /**
   * Moved by every id and subject change, which also release `cancelling`. Once
   * the page is back on the same order and subject, a reply from before the
   * change would otherwise release the guard of a newer cancel.
   */
  private cancelEpoch = 0;

  /** A `loadOrHold()` fell inside a blocked window, and its read is sent once that closes. */
  private readonly readHeld = signal(false);

  /** Ionic reports the first entry too, and the id effect has already read the order for it. */
  private enteredBefore = false;

  /**
   * Which read is the latest. Several can be out for one order and subject, and
   * an older failure would raise Try again beside a newer success, or an older
   * success overwrite a newer order.
   */
  private readGeneration = 0;

  /** The expiry of the token the latest read went out with. */
  private sentWithExpiry = 0;

  constructor() {
    // A cancel note or a banner belonging to order A must never stand under
    // order B. The first run is what reads the first order.
    effect(() => {
      this.orderId();
      untracked(() => {
        this.forget();
        this.loadOrHold();
      });
    });

    effect(() => {
      if (!this.readHeld() || this.rateLimit.blocked()) return;
      untracked(() => this.loadOrHold());
    });

    // This page stays on History's stack across a native sign-out and sign-in,
    // so without this the next buyer on the device would be shown the last
    // one's order with its Cancel button. Compared with the last subject seen,
    // not the one this page was built for, because a subject can come back
    // (`client-architecture.md` §12).
    let lastSeen = untracked(() => this.subject());
    effect(() => {
      const subject = this.user()?.subject ?? null;
      if (subject === lastSeen) return;
      lastSeen = subject;
      untracked(() => {
        this.readGeneration++;
        this.forget();
        this.loadingState.set(false);
        this.replay.rearmAll();
        // A read the previous subject left held is theirs, not the next one's.
        this.readHeld.set(false);
        if (subject !== null) this.loadOrHold();
      });
    });

    // On native `user()` stays set while the access token expires and renews on
    // a timer, so a read sent in that gap is answered 401. The renewal moves
    // `expiresAt` and may land on either side of that 401, so it is compared
    // with the expiry the read was sent with.
    effect(() => {
      const renewed = (this.user()?.expiresAt ?? 0) > this.sentWithExpiry;
      if (this.loadErrorState()?.kind !== 'signIn' || !renewed) return;
      untracked(() => this.loadOrHold());
    });

    // A proposal opens while the buyer does nothing and ends within minutes, so an
    // order that can still change is read again for as long as it is on screen.
    effect((onCleanup) => {
      if (!this.watching()) return;
      const timer = setInterval(() => this.readAgain(), AMENDABLE_READ_MS);
      onCleanup(() => clearInterval(timer));
    });
  }

  /** What was shown and sent for an order or a buyer the page has left. */
  private forget(): void {
    this.orderState.set(null);
    this.cancelledState.set(false);
    this.commandErrorState.set(null);
    this.loadErrorState.set(null);
    this.cancelEpoch++;
    this.cancelling.set(false);
    this.reply.forget();
  }

  /** A read nobody asked for, so it waits for one that is out and shows no failure. */
  private readAgain(): void {
    if (this.document.visibilityState === 'hidden') return;
    if (this.loading() || this.rateLimit.blocked()) return;
    this.load(undefined, true);
  }

  ionViewWillLeave(): void {
    this.entered.set(false);
  }

  /**
   * A detail left on History's stack is shown again from Ionic's cache, and the
   * order may have moved since. An entry inside an open window reads nothing,
   * for the reason `OrdersPage.ionViewWillEnter` gives.
   */
  ionViewWillEnter(): void {
    this.entered.set(true);
    if (!this.enteredBefore) {
      this.enteredBefore = true;
      return;
    }
    if (this.rateLimit.blocked()) return;
    this.load();
  }

  /**
   * A read nobody pressed for. Inside the `authenticated` window the client
   * already expects it to be refused, which would start the window again, so it
   * waits for the close, and the banner says why meanwhile.
   */
  private loadOrHold(): void {
    if (this.rateLimit.blocked()) {
      this.readGeneration++;
      this.loadingState.set(false);
      this.readHeld.set(true);
      return;
    }
    this.load();
  }

  /** `quiet` leaves a standing failure up until the read lands, and adds none of its own. */
  load(done?: () => void, quiet = false): void {
    this.readHeld.set(false);
    const generation = ++this.readGeneration;
    const issuedForId = this.orderId();
    if (issuedForId === '') return;
    const issuedForSubject = this.subject();
    this.sentWithExpiry = this.user()?.expiresAt ?? 0;

    this.loadingState.set(true);
    if (!quiet) this.loadErrorState.set(null);

    this.orders.get(issuedForId).subscribe({
      next: (order) => {
        done?.();
        if (!this.latestFor(generation, issuedForId, issuedForSubject)) return;
        this.loadingState.set(false);
        this.loadErrorState.set(null);
        this.orderState.set(order);
      },
      error: (failure: HttpErrorResponse) => {
        done?.();
        if (!this.latestFor(generation, issuedForId, issuedForSubject)) return;
        this.loadingState.set(false);
        if (!quiet) this.loadErrorState.set(mapError(failure));
      },
    });
  }

  refresh(event?: { target: { complete: () => void } }): void {
    this.load(() => event?.target.complete());
  }

  /** Whether a cancellation was sent; a sign-in's one replay is spent only on true. */
  cancel(): boolean {
    // `CancelOrderRequest` carries no command id, so a second tap is a second,
    // uncorrelated command rather than a replay, and can surface EF's
    // `request.concurrency_conflict` (`client-architecture.md` §4).
    if (this.cancelling()) return false;
    this.cancelling.set(true);

    // Captured as the request is sent: a reply for an order or a buyer the page
    // has since left never lands under the next one. It is dropped before
    // `cancelling` is released, so a cancel started since keeps its guard.
    const issuedForId = this.orderId();
    const issuedForSubject = this.subject();
    const issuedInEpoch = this.cancelEpoch;

    this.ordering.cancel(issuedForId, OrderDetailPage.USER_REASON).subscribe({
      next: () => {
        if (issuedInEpoch !== this.cancelEpoch || !this.stillFor(issuedForId, issuedForSubject)) {
          return;
        }
        this.cancelling.set(false);
        this.replay.rearm();
        this.commandErrorState.set(null);
        this.cancelledState.set(true);
        // The projection lags the command, so this read may still say
        // `placed`; the note on screen says the progress follows.
        this.load();
      },
      error: (failure: HttpErrorResponse) => {
        if (issuedInEpoch !== this.cancelEpoch || !this.stillFor(issuedForId, issuedForSubject)) {
          return;
        }
        this.cancelling.set(false);
        // The 403 names no permission, so the banner's comes from here.
        const displayed = mapError(failure, { permission: PERMISSIONS.ordersCancel });
        this.commandErrorState.set(displayed);

        // Spec §6's 401 row. A 401 is a refusal at the edge, before the
        // handler runs, so nothing was recorded and the replay is the first
        // cancellation. It goes out for this order and the same subject alone:
        // a sign-in that hands the device to somebody else must not send a
        // cancellation they never pressed.
        if (displayed.kind === 'signIn') this.signInAndReplay(issuedForId);
      },
    });
    return true;
  }

  /**
   * While `cancelling` holds, the reply to that cancel will say what became of
   * the order, so the not-sent line stays unsaid (`client-architecture.md` §12).
   */
  private signInAndReplay(issuedForId: string): void {
    this.replay.signInAndReplay({
      error: this.commandErrorState,
      still: () => this.orderId() === issuedForId && !this.cancelled(),
      send: () => this.cancel(),
      unsent: () => (this.cancelling() ? null : notSentError()),
    });
  }

  private subject(): string | null {
    return this.user()?.subject ?? null;
  }

  /** Whether a reply issued for this order, under this subject, still belongs on screen. */
  private stillFor(orderId: string, subject: string | null): boolean {
    return this.orderId() === orderId && this.subject() === subject;
  }

  /** `stillFor()`, and no read has been issued since this one. */
  private latestFor(generation: number, orderId: string, subject: string | null): boolean {
    return generation === this.readGeneration && this.stillFor(orderId, subject);
  }
}
