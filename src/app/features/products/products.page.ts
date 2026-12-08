import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  IonContent, IonHeader, IonInfiniteScroll, IonInfiniteScrollContent, IonItem, IonLabel,
  IonList, IonNote, IonRefresher, IonRefresherContent, IonSearchbar, IonSegment,
  IonSegmentButton, IonThumbnail, IonTitle, IonToolbar, IonButton,
} from '@ionic/angular';
import {
  CatalogApi, MAX_SEARCH_LENGTH, PRODUCT_SORTS, ProductQuery, ProductSort,
} from '@core/api/catalog.api';
import { ProductSummary } from '@core/api/types';
import { CartStore } from '@core/cart/cart.store';
import { CatalogAvailability } from '@core/catalog/catalog-availability';
import { CatalogRefresh } from '@core/catalog/catalog-refresh';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { PagedList, ScrollEvent } from '@core/flows/paged-list';
import { OnlineStatus } from '@core/network/online-status';
import { EmptyStateComponent } from '@shared/empty-state.component';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { MoneyPipe } from '@shared/money.pipe';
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
    IonButton, IonContent, IonHeader, IonInfiniteScroll, IonInfiniteScrollContent, IonItem,
    IonLabel, IonList, IonNote, IonRefresher, IonRefresherContent, IonSearchbar, IonSegment,
    IonSegmentButton, IonThumbnail, IonTitle, IonToolbar, RouterLink, EmptyStateComponent,
    ErrorBannerComponent, MoneyPipe, SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header>
      <ion-toolbar><ion-title i18n="@@products.title">Products</ion-title></ion-toolbar>
      <!--
        Search and sort are the server's (#106). Each change restarts the
        listing at its first page under the new query, and nothing loaded is
        filtered or reordered here: the listing is a cursor, so the pages on
        screen are not the catalogue, and a match on page three is invisible
        to a filter over page one.
      -->
      <!--
        maxlength as an attribute: the standalone IonSearchbar this file
        imports from '@ionic/angular' declares no maxlength input (the lazy
        proxies do), and the web component reads it from the attribute.
        onSearch() cuts to the same ceiling either way.

        No [value] binding: the box owns what is typed. Binding the trimmed
        search back would strip a trailing space mid-word, after each
        debounce, and "red lamp" would be searched as "redlamp".
      -->
      <ion-toolbar>
        <ion-searchbar placeholder="Search products" i18n-placeholder="@@products.search"
          aria-label="Search products" i18n-aria-label="@@products.search"
          [debounce]="300" [attr.maxlength]="maxSearchLength"
          (ionInput)="onSearch($event.detail.value)" />
      </ion-toolbar>
      <ion-toolbar>
        <ion-segment aria-label="Sort" i18n-aria-label="@@products.sort" [value]="sort()" (ionChange)="onSort($event.detail.value)">
          <ion-segment-button value="newest"><ion-label i18n="@@products.sortNewest">Newest</ion-label></ion-segment-button>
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

      <!--
        The rows are the last page set this session loaded, kept in memory and
        nowhere else (#99): offline they stay on screen, and say so, because a
        price here is the server's fact as of that load. The shell's banner
        says the device is offline; this says what that does to this list.
      -->
      @if (stale()) {
        <p class="stale" role="status" data-testid="stale-list" i18n="@@products.stale">
          Showing the list as last loaded, so prices and stock may be out of date.
        </p>
      }

      <!--
        The way back from a failed load — of ANY page, not just the first.
        The automatic retry the infinite scroll would make is still refused
        while an error stands (canLoadMore below), because retrying into a 429
        automatically is how a rate limit becomes a loop; what the user asks
        for explicitly is a different thing, and every other failure in this
        client — Get quote, Place order, Publish, Sign in, Cancel order — is
        already one tap from being tried again.

        Disabled for the length of a 429's window, spec §6's other half: the
        gateway has already said how long to wait, and a button that spends
        that wait being tapped and refused is a countdown nobody is counting.
      -->
      @if (error()) {
        <ion-button expand="block" fill="outline"
          [disabled]="rateLimit.blocked()" (click)="retryLoad()" i18n="@@action.tryAgain">Try again</ion-button>
      }

      @if (showSkeleton()) {
        <app-skeleton-list />
      }

      @if (isEmpty()) {
        @if (searched(); as q) {
          <app-empty-state [heading]="noResultsHeading(q)"
            message="Try another search, or clear it to see every product."
            i18n-message="@@products.noResultsMessage" />
        } @else {
          <app-empty-state heading="Nothing published yet" i18n-heading="@@products.emptyHeading"
            message="Pull down to check again for newly published products."
            i18n-message="@@products.emptyMessage" />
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

            <!--
              A native link around the label rather than a clickable
              ion-item: the row already holds Add, and a control inside a
              control is neither valid nor reachable by keyboard in an order a
              screen reader can explain. A link, because the product page is
              an address (#105) — it can be opened in a new tab or copied.
            -->
            <a class="open" [routerLink]="['/tabs/products', product.productId]">
              <ion-label>
                <h2>{{ product.name }}</h2>
                <ion-note>{{ product.amount | money: product.currency }}</ion-note>
                @if (stockText(product); as text) {
                  <p class="stock" [class.out]="isOut(product)">{{ text }}</p>
                }
              </ion-label>
            </a>

            <ion-button slot="end" fill="clear" [disabled]="isOut(product)"
              (click)="addToCart(product)" i18n="@@action.add">Add</ion-button>
          </ion-item>
        }
      </ion-list>

      @if (reachedEnd()) {
        <p class="end" data-testid="end-of-list">
          {{ endText() }}
        </p>
      }

      <ion-infinite-scroll [disabled]="!canLoadMore()" (ionInfinite)="loadMore($event)">
        <ion-infinite-scroll-content></ion-infinite-scroll-content>
      </ion-infinite-scroll>
    </ion-content>
  `,
  styles: `
    .open { all: unset; display: block; flex: 1; cursor: pointer; padding: .5rem 0; }
    .open:focus-visible { outline: 2px solid var(--ion-color-primary); }
    .stock { margin: .25rem 0 0; font-size: .875rem; color: var(--ion-color-medium); }
    .stock.out { color: var(--ion-color-danger); }
    .end { text-align: center; color: var(--ion-color-medium); padding: 1rem; }
    .stale { margin: 0; padding: .5rem 1rem; font-size: .875rem; color: var(--ion-color-medium); }
  `,
})
export class ProductsPage {
  private readonly catalog = inject(CatalogApi);
  private readonly cart = inject(CartStore);
  private readonly catalogRefresh = inject(CatalogRefresh);
  private readonly availability = inject(CatalogAvailability);
  private readonly network = inject(OnlineStatus);
  /**
   * The query the listing on screen was restarted under, which every later
   * page is asked under too. Taken from the controls by a restart and only
   * there, so a page in flight when the search changes was asked with the
   * cursor's own query, and the generation drops its reply. A cursor is
   * minted for one query and the server refuses it under another
   * (`ProductCursor.Matches`), which this ordering never makes it do.
   */
  private query: ProductQuery = {};

  /** What the search box holds, trimmed: the next restart's `q`. */
  private readonly searchSignal = signal('');
  /** What the sort control holds: the next restart's `sort`. */
  private readonly sortSignal = signal<ProductSort>('newest');
  /**
   * The search the rows on screen answer, for the empty state's sentence and
   * the end line. Set when a restart's first page replaces the rows, not when
   * the restart is asked: until then, and after a failed restart, the rows
   * are the old query's (#202) and the words must be too.
   */
  private readonly searchedSignal = signal('');

  readonly search = this.searchSignal.asReadonly();
  readonly sort = this.sortSignal.asReadonly();
  readonly searched = this.searchedSignal.asReadonly();
  readonly maxSearchLength = MAX_SEARCH_LENGTH;

  /**
   * Spec §6's 429 row — and the one page whose bucket is NOT the one every
   * other action shares.
   *
   * `GET /api/v1/catalog/**` is the single route the gateway gives its
   * `anonymous` limiter policy, and it does so for everyone: a signed-in
   * customer's listing takes that route too, keyed on their IP rather than on
   * them. It is the tightest budget in the system — a fixed window of 100 a
   * minute with no queue, against 300 a minute for everything else — and the
   * infinite scroll below is what draws on it. Publish POSTs to this exact
   * URL and is limited by the other bucket entirely.
   */
  readonly rateLimit = inject(RateLimitWindows).catalogue;

  /**
   * The listing. Ionic caches this page's ComponentRef in its tab stack and
   * reuses it on re-entry (StackController.getExistingView), so the constructor
   * runs once per app session and navigating back here reloads nothing. A
   * publish asks through `CatalogRefresh` instead, which is this list's refresh.
   */
  private readonly list = new PagedList<ProductSummary>({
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

  /** The line under the last row, which says whether a search was in force. */
  protected readonly endText = computed(() =>
    this.searchedSignal()
      ? $localize`:@@products.endMatches:That is every match.`
      : $localize`:@@products.endAll:That is everything published so far.`,
  );
  /** Rows on screen while the device is offline: loaded earlier, possibly out of date (#99). */
  readonly stale = computed(() => !this.network.online() && this.products().length > 0);

  constructor() {
    // A cold start on a deep link builds only `ProductPage`, whose refused
    // read opens this window; the listing built after it holds its first read.
    this.list.restartOrHold();
  }

  /**
   * Restarts the listing from the first page, under what the search and sort
   * controls hold now.
   */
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
    return stockLabel(stockOf(product.quantityAvailable));
  }
}
