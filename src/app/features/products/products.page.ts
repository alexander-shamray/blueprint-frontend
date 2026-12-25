import { ChangeDetectionStrategy, Component, LOCALE_ID, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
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
  IonSearchbar,
  IonSegment,
  IonSegmentButton,
  IonThumbnail,
  IonTitle,
  IonToolbar,
  IonButton,
} from '@ionic/angular';
import { CatalogApi, MAX_SEARCH_LENGTH, PRODUCT_SORTS, ProductQuery, ProductSort } from '@core/api/catalog.api';
import { ProductSummary } from '@core/api/types';
import { CartStore } from '@core/cart/cart.store';
import { CatalogAvailability } from '@core/catalog/catalog-availability';
import { CatalogRefresh } from '@core/catalog/catalog-refresh';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { PagedList, ScrollEvent } from '@core/flows/paged-list';
import { OnlineStatus } from '@core/network/online-status';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { LoadUntilFullDirective } from '@shared/load-until-full.directive';
import { MoneyPipe } from '@shared/money.pipe';
import { PerUnitPipe } from '@shared/quantity.pipe';
import { SkeletonListComponent } from '@shared/skeleton-list.component';
import { stockLabel, stockOf } from './stock';

/**
 * Spec §5.1. The landing tab, and it works before sign-in: the listing is
 * anonymous at the gateway and at the endpoint, so a client that demanded a
 * token here would be refusing to show what the platform publishes.
 */
@Component({
  selector: 'app-products',
  standalone: true,
  imports: [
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
    IonSearchbar,
    IonSegment,
    IonSegmentButton,
    IonThumbnail,
    IonTitle,
    IonToolbar,
    RouterLink,
    EmptyStateComponent,
    ErrorBannerComponent,
    LoadUntilFullDirective,
    MoneyPipe,
    PerUnitPipe,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar><ion-title i18n="@@products.title">Products</ion-title></ion-toolbar>
      <!-- Search and sort are the server's, and a change restarts the listing. The
           pages loaded are not the catalogue, so a filter over them would miss a
           match on a later page. -->
      <!-- maxlength is an attribute because the standalone IonSearchbar declares no
           such input. No [value] binding: the trimmed search written back after
           each debounce would strip the space in "red lamp" while it is typed. -->
      <ion-toolbar>
        <ion-searchbar
          placeholder="Search products"
          i18n-placeholder="@@products.search"
          aria-label="Search products"
          i18n-aria-label="@@products.search"
          [debounce]="300"
          [attr.maxlength]="maxSearchLength"
          (ionInput)="onSearch($event.detail.value)"
        />
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment
          aria-label="Sort"
          i18n-aria-label="@@products.sort"
          [value]="sort()"
          (ionChange)="onSort($event.detail.value)"
        >
          <ion-segment-button value="newest"
            ><ion-label i18n="@@products.sortNewest">Newest</ion-label></ion-segment-button
          >
          <ion-segment-button value="name"><ion-label i18n="@@products.sortName">Name</ion-label></ion-segment-button>
        </ion-segment>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <!--
        Pull to refresh is reload(), the same restart a publish asks for, and
        it is refused while a 429 window is open for the reason the Try again
        button below is: the gateway has said how long to wait.
      -->
      <ion-refresher slot="fixed" [disabled]="rateLimit.blocked()" (ionRefresh)="refresh($event)">
        <ion-refresher-content></ion-refresher-content>
      </ion-refresher>

      <app-error-banner [error]="error() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

      <!-- The rows stay on screen offline, and a price is the server's fact as of
           that load. The shell's banner says the device is offline; this says
           what that does to the list. -->
      @if (stale()) {
        <p class="stale" role="status" data-testid="stale-list" i18n="@@products.stale">
          Showing the list as last loaded, so prices and stock may be out of date.
        </p>
      }

      <!-- The way back from a failed load of any page, since the infinite scroll
           does not retry one: into a 429 that is how a limit becomes a loop.
           Disabled while the gateway has asked for a wait (spec §6). -->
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
        @if (searched(); as q) {
          <app-empty-state
            [heading]="noResultsHeading(q)"
            message="Try another search, or clear it to see every product."
            i18n-message="@@products.noResultsMessage"
          />
        } @else {
          <app-empty-state
            heading="Nothing published yet"
            i18n-heading="@@products.emptyHeading"
            message="Pull down to check again for newly published products."
            i18n-message="@@products.emptyMessage"
          />
        }
      }

      <ion-list>
        @for (product of products(); track product.productId) {
          <ion-item>
            @if (product.thumbnailUrl) {
              <ion-thumbnail slot="start">
                <img [src]="product.thumbnailUrl" [alt]="product.name" />
              </ion-thumbnail>
            }

            <!-- A link around the label, not a clickable ion-item: the row already
                 holds Add, and a control inside a control is not valid and has no
                 order a screen reader can explain. A link can also be opened in a
                 new tab or copied. -->
            <a class="open" [routerLink]="['/tabs/products', product.productId]">
              <ion-label>
                <h2>{{ product.name }}</h2>
                <ion-note>{{ product.amount | money: product.currency }}{{ product.unit | perUnit }}</ion-note>
                @if (stockText(product); as text) {
                  <p class="stock" [class.out]="isOut(product)">{{ text }}</p>
                }
              </ion-label>
            </a>

            <ion-button
              slot="end"
              fill="clear"
              [disabled]="isOut(product)"
              (click)="addToCart(product)"
              i18n="@@action.add"
              >Add</ion-button
            >
          </ion-item>
        }
      </ion-list>

      @if (reachedEnd()) {
        <p class="end" data-testid="end-of-list">
          {{ endText() }}
        </p>
      }

      <ion-infinite-scroll [appLoadUntilFull]="list" [disabled]="!canLoadMore()" (ionInfinite)="loadMore($event)">
        <ion-infinite-scroll-content></ion-infinite-scroll-content>
      </ion-infinite-scroll>
    </ion-content>
  `,
  styles: `
    .open {
      all: unset;
      display: block;
      flex: 1;
      cursor: pointer;
      padding: 0.5rem 0;
    }
    .open:focus-visible {
      outline: 2px solid var(--ion-color-primary);
    }
    .stock {
      margin: 0.25rem 0 0;
      font-size: 0.875rem;
      color: var(--ion-color-medium);
    }
    .stock.out {
      color: var(--ion-color-danger);
    }
    .end {
      text-align: center;
      color: var(--ion-color-medium);
      padding: 1rem;
    }
    .stale {
      margin: 0;
      padding: 0.5rem 1rem;
      font-size: 0.875rem;
      color: var(--ion-color-medium);
    }
  `,
})
export class ProductsPage {
  private readonly catalog = inject(CatalogApi);
  private readonly cart = inject(CartStore);
  private readonly catalogRefresh = inject(CatalogRefresh);
  private readonly availability = inject(CatalogAvailability);
  private readonly network = inject(OnlineStatus);
  private readonly locale = inject(LOCALE_ID);
  /**
   * What every page of the listing is asked under, taken from the controls by a
   * restart and only there: the server refuses a cursor under any query but the
   * one it was minted for (`client-architecture.md` §12).
   */
  private query: ProductQuery = {};

  /** What the search box holds, trimmed: the next restart's `q`. */
  private readonly searchSignal = signal('');
  /** What the sort control holds: the next restart's `sort`. */
  private readonly sortSignal = signal<ProductSort>('newest');
  /**
   * The search the rows on screen answer, for the empty state and the end line.
   * Set when a restart's first page lands, not when it is asked for: until then,
   * and after a failed restart, the rows are the old query's.
   */
  private readonly searchedSignal = signal('');

  readonly search = this.searchSignal.asReadonly();
  readonly sort = this.sortSignal.asReadonly();
  readonly searched = this.searchedSignal.asReadonly();
  readonly maxSearchLength = MAX_SEARCH_LENGTH;

  /**
   * Spec §6's 429 row. The gateway limits public catalogue reads by IP, a signed-in
   * customer's too. Every other action draws on another, larger bucket, Publish's
   * POST to this same URL included (`client-architecture.md` §10).
   */
  readonly rateLimit = inject(RateLimitWindows).catalogue;

  /**
   * Ionic caches a tab root and reuses it on re-entry, so this page is built once
   * a session and coming back to it reloads nothing. A publish asks through
   * `CatalogRefresh` instead (`client-architecture.md` §12).
   */
  protected readonly list = new PagedList<ProductSummary>({
    fetch: (cursor) => this.catalog.products(cursor, this.query),
    rateLimit: this.rateLimit,
    refresh: this.catalogRefresh.current,
    restarting: () => {
      const q = this.searchSignal();
      const sort = this.sortSignal();
      this.query = { q: q === '' ? undefined : q, sort: sort === 'newest' ? undefined : sort };
    },
    landed: (page, first) => {
      this.availability.record(page.items);
      if (first) this.searchedSignal.set(this.query.q ?? '');
    },
  });

  readonly products = this.list.items;
  readonly error = this.list.error;
  readonly hasMore = this.list.hasMore;
  readonly loading = this.list.loading;
  readonly showSkeleton = this.list.showSkeleton;
  readonly isEmpty = this.list.isEmpty;
  readonly reachedEnd = this.list.reachedEnd;
  /** Four reasons to stop the scroll, which `PagedList.canLoadMore` names. */
  readonly canLoadMore = this.list.canLoadMore;

  protected readonly endText = computed(() =>
    this.searchedSignal()
      ? $localize`:@@products.endMatches:That is every match.`
      : $localize`:@@products.endAll:That is everything published so far.`,
  );
  /** Rows on screen while the device is offline: loaded earlier, possibly out of date. */
  readonly stale = computed(() => !this.network.online() && this.products().length > 0);

  constructor() {
    // A cold start on a deep link builds only `ProductPage`, whose refused
    // read opens this window; the listing built after it holds its first read.
    this.list.restartOrHold();
  }

  /** From the first page, under what the search and sort controls hold. */
  reload(): void {
    this.list.restart();
  }

  refresh(event?: ScrollEvent): void {
    this.list.refresh(event);
  }

  loadMore(event?: ScrollEvent): void {
    this.list.loadMore(event);
  }

  /** The Try again button: resumes at the page that failed. */
  retryLoad(): void {
    this.list.retry();
  }

  /**
   * The search box, already debounced by `ion-searchbar`. Trimmed, so a
   * trailing space is not a second search, and cut to the server's own
   * ceiling, which `maxlength` holds the box to as well.
   */
  onSearch(value: string | null | undefined): void {
    const q = (value ?? '').trim().slice(0, MAX_SEARCH_LENGTH);
    if (q === this.searchSignal()) return;
    this.searchSignal.set(q);
    this.list.restartOrHold();
  }

  /** The sort control. A value outside the server's closed set is ignored, never sent. */
  onSort(value: unknown): void {
    const sort = PRODUCT_SORTS.find((known) => known === value);
    if (sort === undefined || sort === this.sortSignal()) return;
    this.sortSignal.set(sort);
    this.list.restartOrHold();
  }

  protected noResultsHeading(query: string): string {
    return $localize`:@@products.noResultsHeading:No results for “${query}:query:”`;
  }

  addToCart(product: ProductSummary): void {
    // Local only. The backend has no cart, so there is nothing to call. An
    // out-of-stock row's button is disabled, and this refuses too, because
    // the binding and the method are two paths to the same store.
    if (this.isOut(product)) return;
    this.cart.add(product);
  }

  isOut(product: ProductSummary): boolean {
    return stockOf(product.quantityAvailable).kind === 'out';
  }

  stockText(product: ProductSummary): string | null {
    return stockLabel(stockOf(product.quantityAvailable), product.unit, this.locale);
  }
}
