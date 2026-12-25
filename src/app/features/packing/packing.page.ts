import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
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
  IonNote,
  IonRefresher,
  IonRefresherContent,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { PackingApi } from '@core/api/packing.api';
import { PERMISSIONS, PackingQueueOrder } from '@core/api/types';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { PagedList } from '@core/flows/paged-list';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { LoadUntilFullDirective } from '@shared/load-until-full.directive';
import { SkeletonListComponent } from '@shared/skeleton-list.component';
import { currentPacker, onPackerChange, readWhile } from './packer';
import { orderReference } from './packing-words';

/**
 * The orders waiting to be packed, oldest first (the packing spec's §4). Read on every
 * entry and on a timer, because another packer's claim changes it and nothing says so
 * here (`client-architecture.md` §24).
 */
@Component({
  selector: 'app-packing',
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
    IonNote,
    IonRefresher,
    IonRefresherContent,
    IonTitle,
    IonToolbar,
    RouterLink,
    EmptyStateComponent,
    ErrorBannerComponent,
    LoadUntilFullDirective,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar><ion-title i18n="@@packing.title">Packing</ion-title></ion-toolbar>
    </ion-header>

    <ion-content>
      <ion-refresher slot="fixed" [disabled]="rateLimit.blocked()" (ionRefresh)="list.refresh($event)">
        <ion-refresher-content></ion-refresher-content>
      </ion-refresher>

      <app-error-banner [error]="list.error() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

      @if (list.error()) {
        <ion-button
          expand="block"
          fill="outline"
          [disabled]="rateLimit.blocked()"
          (click)="list.retry()"
          i18n="@@action.tryAgain"
          >Try again</ion-button
        >
      }

      @if (waiting()) {
        <app-skeleton-list />
      }

      @if (isEmpty()) {
        <app-empty-state
          heading="Nothing to pack"
          i18n-heading="@@packing.emptyHeading"
          icon="cube-outline"
          message="Confirmed orders appear here until they are packed."
          i18n-message="@@packing.emptyMessage"
        />
      }

      <ion-list>
        @for (order of list.items(); track order.orderId) {
          <ion-item [routerLink]="['/tabs/packing', order.orderId]" [detail]="true" data-testid="packing-row">
            <ion-label>
              <h2>{{ reference(order.orderId) }}</h2>
              <p i18n="@@packing.rowFacts">
                Lines: {{ order.lineCount }} · placed {{ order.placedAt | date: 'medium' }}
              </p>
              @if (order.proposalOpen) {
                <p i18n="@@packing.rowAsking">Waiting for the customer's answer</p>
              }
            </ion-label>
            @if (claimText(order); as text) {
              <ion-note slot="end">{{ text }}</ion-note>
            }
          </ion-item>
        }
      </ion-list>

      <ion-infinite-scroll
        [appLoadUntilFull]="list"
        [disabled]="!list.canLoadMore()"
        (ionInfinite)="list.loadMore($event)"
      >
        <ion-infinite-scroll-content></ion-infinite-scroll-content>
      </ion-infinite-scroll>
    </ion-content>
  `,
})
export class PackingPage {
  private readonly api = inject(PackingApi);
  private readonly packer = currentPacker();

  protected readonly rateLimit = inject(RateLimitWindows).authenticated;

  /** How many pages the rows came in; none until the first lands. */
  private readonly pages = signal(0);

  protected readonly list = new PagedList<PackingQueueOrder>({
    fetch: (cursor) => this.api.queue(cursor),
    rateLimit: this.rateLimit,
    permission: PERMISSIONS.ordersFulfil,
    landed: (_, first) => this.pages.update((pages) => (first ? 1 : pages + 1)),
  });

  /** Both outlast a later read: the list's own turn off and on while one is out. */
  protected readonly waiting = computed(() => this.pages() === 0 && this.list.showSkeleton());
  protected readonly isEmpty = computed(
    () => this.pages() > 0 && this.list.items().length === 0 && this.list.error() === null,
  );

  protected readonly reference = orderReference;

  private readonly entered = signal(false);

  constructor() {
    // A tab root outlives a sign-out, and the next person may not be a packer.
    onPackerChange(this.packer, (packer) => {
      this.list.clear();
      this.pages.set(0);
      if (packer !== null && this.entered()) this.list.restartOrHold();
    });

    readWhile(
      computed(() => this.entered() && this.packer() !== null),
      () => this.readAgain(),
    );
  }

  ionViewWillEnter(): void {
    this.entered.set(true);
    if (this.packer() !== null) this.list.restartOrHold();
  }

  ionViewWillLeave(): void {
    this.entered.set(false);
  }

  protected claimText(order: PackingQueueOrder): string | null {
    if (order.claimedBy === null) return null;
    return order.claimedBy === 'caller' ? $localize`:@@packing.rowYours:Yours` : $localize`:@@packing.rowTaken:Taken`;
  }

  /** A restart would throw a later page away, so the timer waits while one is on screen. */
  private readAgain(): void {
    if (this.pages() > 1 || this.list.loading() || this.rateLimit.blocked()) return;
    this.list.restart();
  }
}
