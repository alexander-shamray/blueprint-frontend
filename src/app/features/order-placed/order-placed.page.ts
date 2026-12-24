import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription, map } from 'rxjs';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonItem,
  IonLabel,
  IonNote,
  IonText,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { OrdersApi } from '@core/api/orders.api';
import { AuthService } from '@core/auth/auth.service';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { ALREADY_COMMITTED } from '@core/commands/command-id';
import { ORDER_STREAM, isTerminal, nextReconnectDelay } from '@core/orders/order-stream';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { OrderStatusComponent } from '@shared/order-status.component';

/**
 * Spec §5.4, with the status followed on the order's event stream
 * (`client-architecture.md` §12). A 404 straight after placing usually means the
 * projection has not absorbed the order yet, so it is retried, not reported (§7).
 */
@Component({
  selector: 'app-order-placed',
  standalone: true,
  imports: [
    IonBackButton,
    IonButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonItem,
    IonLabel,
    IonNote,
    IonText,
    IonTitle,
    IonToolbar,
    RouterLink,
    ErrorBannerComponent,
    OrderStatusComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/tabs/cart"></ion-back-button></ion-buttons>
        <ion-title i18n="@@placed.title">Order placed</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <!-- Only a refusal the buyer can act on reaches the banner. A stream is a
           request they did not make, so a 429 on one stretches the wait before
           the next, and a failure that will be retried is a note below. -->
      <app-error-banner [error]="error()" />

      @if (alreadyCommitted()) {
        <ion-item>
          <ion-label>
            <h2 i18n="@@placed.committedHeading">Already committed</h2>
            <ion-note i18n="@@placed.committedNote">
              The platform reported that this command id had already been applied, and it no longer holds the result.
              The order exists, and its id is not recoverable from this page; History lists every order this account has
              placed.
            </ion-note>
          </ion-label>
        </ion-item>

        <ion-button expand="block" fill="outline" routerLink="/tabs/orders" i18n="@@placed.openHistory"
          >Open History</ion-button
        >
      } @else if (foreign()) {
        <!--
          The id, its status and its tracking link belong to the buyer who
          placed it, and they are not the one signed in now.
        -->
        <ion-item data-testid="foreign">
          <ion-note i18n="@@placed.foreign">
            This order was placed under another sign-in, so it is not shown here. Sign in as the account that placed it
            to follow it.
          </ion-note>
        </ion-item>
      } @else if (orderId() !== '') {
        <ion-item>
          <ion-label>
            <h2 i18n="@@placed.order">Order</h2>
            <ion-text
              ><code>{{ orderId() }}</code></ion-text
            >
          </ion-label>
          @if (status(); as current) {
            <app-order-status slot="end" [status]="current" />
          }
        </ion-item>

        <ion-item>
          <ion-note data-testid="status-note">{{ statusNote() }}</ion-note>
        </ion-item>

        <ion-button expand="block" fill="outline" [routerLink]="['/tabs/orders', orderId()]" i18n="@@placed.track">
          Track this order
        </ion-button>
      }
    </ion-content>
  `,
})
export class OrderPlacedPage {
  private readonly orders = inject(OrdersApi);
  private readonly route = inject(ActivatedRoute);
  private readonly document = inject(DOCUMENT);
  private readonly user = inject(AuthService).user();

  /**
   * Reactive, because a reused route keeps emitting here, where a snapshot read
   * once stays at the first id. `IonicRouteStrategy` prevents that reuse, and
   * this page does not lean on it (`client-architecture.md` §12).
   */
  readonly orderId = toSignal(this.route.paramMap.pipe(map((params) => params.get('id') ?? '')), {
    initialValue: this.route.snapshot.paramMap.get('id') ?? '',
  });

  readonly alreadyCommitted = computed(() => this.orderId() === ALREADY_COMMITTED);

  /**
   * The buyer this page is for: whoever was signed in when it was handed its
   * id, since only they could have placed it. Null until somebody is.
   */
  private readonly ownerState = signal<string | null>(null);

  /**
   * Signed out, or signed in as anyone but the page's buyer. A stream would answer
   * another buyer 404 for as long as the page stood, on their own budget. A page
   * handed its id while signed out is foreign too, and waits for a buyer.
   */
  readonly foreign = computed(() => {
    const owner = this.ownerState();
    const subject = this.user()?.subject ?? null;
    return subject === null || (owner !== null && subject !== owner);
  });

  /** What the order read last said, for `orderId` and no other. */
  private readonly statusState = signal<string | null>(null);
  /** Whether the read has answered 404 and nothing better since. */
  private readonly notRecordedState = signal(false);
  /** A failure the next attempt may clear: shown as a note, never as the banner. */
  private readonly transientState = signal(false);
  /** A refusal the stream cannot outwait — a 401 or a 403 — which stops it. */
  private readonly errorState = signal<DisplayError | null>(null);

  readonly status = this.statusState.asReadonly();
  readonly error = this.errorState.asReadonly();

  readonly statusNote = computed(() => {
    const status = this.statusState();
    if (status !== null && isTerminal(status)) {
      return $localize`:@@placed.noteTerminal:This order has reached its last status.`;
    }
    if (this.errorState() !== null) {
      return $localize`:@@placed.noteStopped:The status is not being followed any more.`;
    }
    if (this.transientState()) {
      return $localize`:@@placed.noteTransient:The live status could not be reached just now; trying again shortly.`;
    }
    if (status === null && this.notRecordedState()) {
      return $localize`:@@placed.noteNotRecorded:The platform has not recorded this order yet. Trying again shortly.`;
    }
    if (status === null) return $localize`:@@placed.noteReading:Reading the order status…`;
    return $localize`:@@placed.noteFollowing:Following changes while this page is open.`;
  });

  /**
   * Spec §6's 429 row — the gateway's `authenticated` bucket, which every
   * other signed-in action shares. No stream is opened while it is blocked.
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The open stream, or the request that will become one. */
  private inFlight: Subscription | null = null;
  private delayMs: number = ORDER_STREAM.initialMs;
  /**
   * The id of the event behind the row on screen, or null once a 404 has cleared
   * that row; sent back so the server skips a row we hold.
   */
  private lastEventId: string | null = null;
  /** Between Ionic's `ionViewWillEnter` and `ionViewWillLeave`. Construction counts as entering. */
  private entered = true;

  constructor() {
    // A status, a note or a timer belonging to order A must never be shown or
    // fired under order B. A new id is a new placement, so it belongs to
    // whoever is signed in as it arrives. The first run opens the first stream.
    effect(() => {
      this.orderId();
      untracked(() => {
        this.ownerState.set(this.user()?.subject ?? null);
        this.restart();
      });
    });

    // On native this page stands on the Cart tab's stack across a sign-out and
    // somebody else's sign-in, and one buyer's order must never be shown to the
    // next. `foreign` makes the restart a stop for anyone but the page's buyer.
    // Compared with the last subject seen, because a subject can come back
    // (`client-architecture.md` §12).
    let lastSeen = untracked(() => this.user()?.subject ?? null);
    effect(() => {
      const subject = this.user()?.subject ?? null;
      if (subject === lastSeen) return;
      lastSeen = subject;
      untracked(() => {
        // Built while nobody was signed in: the first buyer to sign in is
        // the one whose session the page has been waiting for.
        if (this.ownerState() === null) this.ownerState.set(subject);
        this.restart();
      });
    });

    // On native `user()` stays set while the access token expires and renews on
    // a timer, so a stream opened in that gap is answered 401 and stops. The
    // renewal moves `expiresAt` under the same subject, which is when to open
    // it again.
    let lastExpiry = untracked(() => this.user()?.expiresAt ?? null);
    effect(() => {
      const expiry = this.user()?.expiresAt ?? null;
      if (expiry === lastExpiry) return;
      lastExpiry = expiry;
      untracked(() => {
        this.liftSignInStop();
        this.resume();
      });
    });

    const onVisibility = (): void => {
      if (this.document.visibilityState === 'hidden') {
        this.stop();
      } else {
        // Backgrounded past the token's life, the stream opened on return can
        // beat a native renewal and stop on its 401, so each return asks once
        // more.
        this.liftSignInStop();
        this.resume();
      }
    };
    this.document.addEventListener('visibilitychange', onVisibility);

    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener('visibilitychange', onVisibility);
      this.stop();
    });
  }

  /**
   * Switching tabs leaves this page standing on the Cart tab's stack, so it is
   * not destroyed, and this is the hook that closes its stream.
   */
  ionViewWillLeave(): void {
    this.entered = false;
    this.stop();
  }

  ionViewWillEnter(): void {
    this.entered = true;
    // A session may be back since a 401 stopped the stream.
    this.liftSignInStop();
    this.resume();
  }

  /** Whether the session's token was renewed after a request was issued with `issuedWith`. */
  private renewedSince(issuedWith: number | null): boolean {
    const current = this.user()?.expiresAt ?? null;
    return current !== null && (issuedWith === null || current > issuedWith);
  }

  /** A 401 stops the stream for want of a session, so one lifts it; a 403 stays a stop. */
  private liftSignInStop(): void {
    if (this.errorState()?.kind === 'signIn' && this.user() !== null) {
      this.errorState.set(null);
    }
  }

  private restart(): void {
    this.stop();
    this.statusState.set(null);
    this.notRecordedState.set(false);
    this.transientState.set(false);
    this.errorState.set(null);
    this.delayMs = ORDER_STREAM.initialMs;
    this.lastEventId = null;
    this.resume();
  }

  /** Opens the stream now, if this page is in a state to. Idempotent while one is open or pending. */
  private resume(): void {
    if (this.timer !== null || this.inFlight !== null) return;
    if (!this.canConnect()) return;
    this.connect();
  }

  private canConnect(): boolean {
    const status = this.statusState();
    return (
      this.entered &&
      this.document.visibilityState !== 'hidden' &&
      this.orderId() !== '' &&
      !this.alreadyCommitted() &&
      !this.foreign() &&
      this.errorState() === null &&
      !(status !== null && isTerminal(status))
    );
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.inFlight?.unsubscribe();
    this.inFlight = null;
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, ms);
  }

  private connect(): void {
    if (!this.canConnect()) return;

    // A request into an open window would spend the buyer's own budget on a
    // refusal the page already expects. Only what is left of the window is
    // waited out, since the page's own interval has been served. A timer that
    // falls due with the window's last tick and runs first still reads one
    // second left, and checks again a second later.
    if (this.rateLimit.blocked()) {
      this.schedule(this.rateLimit.remaining() * 1000);
      return;
    }

    const issuedForId = this.orderId();
    const issuedWithExpiry = this.user()?.expiresAt ?? null;

    this.inFlight = this.orders.stream(issuedForId, this.lastEventId).subscribe({
      next: ({ id, order }) => {
        if (this.orderId() !== issuedForId) return;

        // An event is the stream working: the back-off starts again, so the
        // reopening after the server ends a stream is the quick one.
        this.lastEventId = id;
        this.delayMs = ORDER_STREAM.initialMs;
        this.statusState.set(order.status);
        this.notRecordedState.set(false);
        this.transientState.set(false);

        // The server closes the stream on a delivery as well; this does not
        // wait for it.
        if (isTerminal(order.status)) this.stop();
      },
      error: (failure: HttpErrorResponse) => {
        this.inFlight = null;
        if (this.orderId() !== issuedForId) return;

        const displayed = mapError(failure);
        if (displayed.kind === 'signIn' && this.renewedSince(issuedWithExpiry)) {
          // The renewal landed while this request was out, so the expiry effect
          // had no stop to lift. Asks again with the new token, whose own 401
          // stops the page.
          this.next();
          return;
        }
        if (displayed.kind === 'signIn' || displayed.kind === 'forbidden') {
          // Nothing a later attempt could change on its own: say so and stop.
          this.errorState.set(displayed);
          return;
        }

        if (displayed.kind === 'rateLimited') {
          // Stretched, never surfaced: a stream is not a request the buyer made.
          // The interceptor has opened the window, and the next turn waits it out.
          this.delayMs = Math.max(ORDER_STREAM.maxMs, (displayed.retryAfterSeconds ?? 0) * 1000);
        } else if (failure.status === 404) {
          // The latest answer decides the note, and a 404 never stands
          // beside a status an earlier event reported.
          this.statusState.set(null);
          // The row is off the screen, so the reopening must not ask the server
          // to skip it.
          this.lastEventId = null;
          this.notRecordedState.set(true);
          this.transientState.set(false);
        } else {
          this.notRecordedState.set(false);
          this.transientState.set(true);
        }
        this.next();
      },
      complete: () => {
        this.inFlight = null;
        if (this.orderId() !== issuedForId) return;

        // Ended by the server — its lifetime, or a delivery — and not by a
        // failure: open it again unless the status is final.
        this.next();
      },
    });
  }

  /** The wait before the stream is opened again, or none once the status is final. */
  private next(): void {
    if (!this.canConnect()) return;
    const wait = this.delayMs;
    this.delayMs = nextReconnectDelay(this.delayMs);
    this.schedule(wait);
  }
}
