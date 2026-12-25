import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonInfiniteScroll,
  IonInfiniteScrollContent,
  IonItem,
  IonLabel,
  IonList,
  IonRefresher,
  IonRefresherContent,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { OrdersApi } from '@core/api/orders.api';
import { OrderSummary } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { PagedList, ScrollEvent } from '@core/flows/paged-list';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { LoadUntilFullDirective } from '@shared/load-until-full.directive';
import { MoneyPipe } from '@shared/money.pipe';
import { OrderStatusComponent } from '@shared/order-status.component';
import { SkeletonListComponent } from '@shared/skeleton-list.component';

/**
 * Spec §5.7's History tab. Ionic builds a tab root once per session, so this one
 * reloads as it is entered: the platform's own progress changes the list too,
 * and has no caller to ask for a refresh (`client-architecture.md` §12).
 */
@Component({
  selector: 'app-orders',
  standalone: true,
  imports: [
    DatePipe,
    IonButton,
    IonContent,
    IonHeader,
    IonInfiniteScroll,
    IonInfiniteScrollContent,
    IonItem,
    IonLabel,
    IonList,
    IonRefresher,
    IonRefresherContent,
    IonTitle,
    IonToolbar,
    RouterLink,
    EmptyStateComponent,
    ErrorBannerComponent,
    LoadUntilFullDirective,
    MoneyPipe,
    OrderStatusComponent,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header
      ><ion-toolbar><ion-title i18n="@@orders.title">History</ion-title></ion-toolbar></ion-header
    >

    <ion-content>
      <ion-refresher slot="fixed" [disabled]="rateLimit.blocked()" (ionRefresh)="refresh($event)">
        <ion-refresher-content></ion-refresher-content>
      </ion-refresher>

      <app-error-banner [error]="error() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

      @if (error() || unread()) {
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
          heading="No orders yet"
          i18n-heading="@@orders.emptyHeading"
          icon="receipt-outline"
          message="Orders you place from the cart appear here."
          i18n-message="@@orders.emptyMessage"
        />
      }

      <ion-list>
        @for (order of orders(); track order.orderId) {
          <ion-item [routerLink]="['/tabs/orders', order.orderId]" [detail]="true" data-testid="order-row">
            <ion-label>
              <h2>{{ headline(order) }}</h2>
              <p>
                @if (order.total; as total) {
                  {{ total.amount | money: total.currency }}
                } @else {
                  <ng-container i18n="@@orders.notPriced">Not priced yet</ng-container>
                }
                @if (order.timeline.placed; as placed) {
                  · {{ placed | date: 'medium' }}
                }
              </p>
            </ion-label>
            <app-order-status slot="end" [status]="order.status" />
          </ion-item>
        }
      </ion-list>

      @if (reachedEnd()) {
        <p class="end" data-testid="end-of-list" i18n="@@orders.end">That is every order on this account.</p>
      }

      <ion-infinite-scroll [appLoadUntilFull]="list" [disabled]="!canLoadMore()" (ionInfinite)="loadMore($event)">
        <ion-infinite-scroll-content></ion-infinite-scroll-content>
      </ion-infinite-scroll>
    </ion-content>
  `,
  styles: `
    .end {
      text-align: center;
      color: var(--ion-color-medium);
      padding: 1rem;
    }
  `,
})
export class OrdersPage {
  private readonly ordersApi = inject(OrdersApi);
  private readonly user = inject(AuthService).user();

  /** The gateway's `authenticated` bucket: `/bff/**` draws on it, as quote and checkout do. */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  /** An entry fell inside a blocked window and read nothing; the next read clears it. */
  private readonly skippedSignal = signal(false);

  /** The expiry of the token the latest read went out with. */
  private sentWithExpiry = 0;

  protected readonly list = new PagedList<OrderSummary>({
    fetch: (cursor) => {
      this.skippedSignal.set(false);
      this.sentWithExpiry = this.user()?.expiresAt ?? 0;
      return this.ordersApi.list(cursor);
    },
    rateLimit: this.rateLimit,
  });

  readonly orders = this.list.items;
  readonly error = this.list.error;
  readonly loading = this.list.loading;
  readonly showSkeleton = this.list.showSkeleton;
  readonly isEmpty = this.list.isEmpty;
  readonly reachedEnd = this.list.reachedEnd;
  readonly canLoadMore = this.list.canLoadMore;

  /**
   * Nothing has been read, because an entry was skipped into a blocked window:
   * no rows, no error, no skeleton and no empty state, so without this the
   * page would be blank with nothing to press once the window ends.
   */
  readonly unread = computed(
    () =>
      this.skippedSignal() &&
      this.orders().length === 0 &&
      !this.loading() &&
      this.error() === null &&
      this.list.hasMore(),
  );

  constructor() {
    // The cached page would otherwise show one buyer's history to the next.
    // Compared with the last subject seen, not the one this page was built for:
    // a subject can come back, on native without a sign-out between, and the
    // return has to clear the other's list too (`client-architecture.md` §12).
    let lastSeen = untracked(() => this.user()?.subject ?? null);
    effect(() => {
      const subject = this.user()?.subject ?? null;
      if (subject === lastSeen) return;
      lastSeen = subject;
      untracked(() => this.list.clear());
    });

    // On native `user()` stays set while the access token expires and renews on
    // a timer, so a read sent in that gap is answered 401. The renewal moves
    // `expiresAt` and may land on either side of that 401, so it is compared
    // with the expiry the read was sent with.
    effect(() => {
      const renewed = (this.user()?.expiresAt ?? 0) > this.sentWithExpiry;
      if (this.error()?.kind !== 'signIn' || !renewed || this.rateLimit.blocked()) return;
      untracked(() => this.retryLoad());
    });
  }

  /**
   * Reads nothing while the `authenticated` window is open: the gateway has said
   * it is refusing, and clearing first would take away the list the buyer can
   * still see. The banner says why.
   */
  ionViewWillEnter(): void {
    if (this.rateLimit.blocked()) {
      this.skippedSignal.set(true);
      return;
    }
    this.reload();
  }

  reload(): void {
    this.list.clear();
    this.list.restart();
  }

  refresh(event?: ScrollEvent): void {
    this.list.clear();
    this.list.refresh(event);
  }

  loadMore(event?: ScrollEvent): void {
    this.list.loadMore(event);
  }

  retryLoad(): void {
    this.list.retry();
  }

  /**
   * What a row is called. A null `productName` is ordinary (backend §10.7), so
   * its line is named as unnamed rather than dropped.
   */
  headline(order: OrderSummary): string {
    if (order.lines.length === 0) {
      return $localize`:@@orders.noDetails:Order details not recorded yet`;
    }
    return order.lines.map((line) => line.productName ?? $localize`:@@orders.unnamed:Unnamed product`).join(', ');
  }
}
