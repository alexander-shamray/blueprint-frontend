import { ChangeDetectionStrategy, Component, LOCALE_ID, computed, inject, input, output, signal } from '@angular/core';
import {
  IonButton,
  IonInfiniteScroll,
  IonInfiniteScrollContent,
  IonInput,
  IonItem,
  IonLabel,
  IonList,
  IonNote,
  IonSearchbar,
} from '@ionic/angular';
import { MAX_PACKING_SEARCH_LENGTH, PackingApi } from '@core/api/packing.api';
import { PERMISSIONS, PackingLine, PackingOrder, PackingPrice, PackingProduct } from '@core/api/types';
import { stepQuantity } from '@core/cart/quantity-step';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { PagedList } from '@core/flows/paged-list';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { LoadUntilFullDirective } from '@shared/load-until-full.directive';
import { MoneyPipe } from '@shared/money.pipe';
import { PerUnitPipe, QuantityPipe } from '@shared/quantity.pipe';
import { SkeletonListComponent } from '@shared/skeleton-list.component';
import { PackingDraft, PickedProduct, parseQuantity } from './packing-draft';
import { packedLabel, productNameOf } from './packing-words';

/**
 * Choosing a product to put on the order, and how much of it (the packing spec's §5.2).
 * A row that cannot be chosen says why, which saves a refusal: what may go on the order
 * is the platform's to say.
 */
@Component({
  selector: 'app-product-picker',
  standalone: true,
  imports: [
    IonButton,
    IonInfiniteScroll,
    IonInfiniteScrollContent,
    IonInput,
    IonItem,
    IonLabel,
    IonList,
    IonNote,
    IonSearchbar,
    ErrorBannerComponent,
    LoadUntilFullDirective,
    MoneyPipe,
    PerUnitPipe,
    QuantityPipe,
    SkeletonListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-item>
      <ion-label>
        @if (replacing(); as line) {
          <h2 i18n="@@packing.pickReplacement">In place of {{ nameOf(line) }}</h2>
        } @else {
          <h2 i18n="@@packing.pickAddition">Add a product</h2>
        }
      </ion-label>
      <ion-button slot="end" fill="clear" (click)="cancelled.emit()" i18n="@@packing.cancel">Cancel</ion-button>
    </ion-item>

    @if (chosen(); as product) {
      <ion-item data-testid="chosen-product">
        <ion-label>
          <h3>{{ product.name }}</h3>
          <p i18n="@@packing.step">Sold in steps of {{ product.quantityStep | quantity: product.unit }}</p>
        </ion-label>
      </ion-item>
      <ion-item>
        <ion-input
          type="number"
          inputmode="decimal"
          [label]="amountLabel(product)"
          [value]="amount()"
          (ionInput)="amount.set($event.detail.value ?? '')"
          data-testid="picked-amount"
        ></ion-input>
      </ion-item>
      <ion-button
        expand="block"
        data-testid="use-product"
        [disabled]="quantity() === null"
        (click)="use(product)"
        i18n="@@packing.use"
        >Use this product</ion-button
      >
      <ion-button expand="block" fill="clear" (click)="chosen.set(null)" i18n="@@packing.chooseAnother"
        >Choose another</ion-button
      >
    } @else {
      <ion-searchbar
        placeholder="Search products"
        i18n-placeholder="@@products.search"
        aria-label="Search products"
        i18n-aria-label="@@products.search"
        [debounce]="300"
        [attr.maxlength]="maxSearchLength"
        [value]="typed()"
        (ionInput)="search($event.detail.value)"
      />

      <app-error-banner [error]="list.error()" [retryInSeconds]="rateLimit.remaining()" />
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
      @if (list.showSkeleton()) {
        <app-skeleton-list [rows]="3" />
      }
      @if (list.isEmpty()) {
        <ion-item>
          <ion-note i18n="@@packing.noProducts">No product's name holds those words.</ion-note>
        </ion-item>
      }

      <ion-list>
        @for (product of list.items(); track product.productId) {
          <ion-item data-testid="pickable">
            <ion-label>
              <h3>{{ product.name }}</h3>
              @if (priceOf(product); as price) {
                <p>{{ price.amount | money: price.currency }}{{ product.unit | perUnit }}</p>
              } @else {
                <p i18n="@@packing.notPriced">Not priced in {{ order().currency }}</p>
              }
              @if (held().has(product.productId)) {
                <p i18n="@@packing.alreadyHeld">Already on this order</p>
              }
            </ion-label>
            <ion-button
              slot="end"
              fill="clear"
              [disabled]="priceOf(product) === null || held().has(product.productId)"
              [attr.aria-label]="chooseLabel(product)"
              (click)="choose(product)"
              i18n="@@packing.choose"
              >Choose</ion-button
            >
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
    }
  `,
})
export class ProductPickerComponent {
  private readonly api = inject(PackingApi);
  private readonly locale = inject(LOCALE_ID);

  readonly order = input.required<PackingOrder>();
  readonly draft = input.required<PackingDraft>();
  /** The line it goes in place of, or null for one beside the lines. */
  readonly replacing = input.required<PackingLine | null>();

  readonly picked = output<PickedProduct>();
  readonly cancelled = output<void>();

  protected readonly rateLimit = inject(RateLimitWindows).authenticated;
  protected readonly maxSearchLength = MAX_PACKING_SEARCH_LENGTH;
  protected readonly nameOf = productNameOf;

  /** What the box holds, put back into it when it is drawn again after a choice. */
  protected readonly typed = signal('');
  /** What the pages on screen were asked under. */
  private query = '';

  protected readonly list = new PagedList<PackingProduct>({
    fetch: (cursor) => this.api.products(this.query, cursor),
    rateLimit: this.rateLimit,
    permission: PERMISSIONS.ordersFulfil,
  });

  protected readonly chosen = signal<PackingProduct | null>(null);
  protected readonly amount = signal('');
  /** Null for nought too: a product is put on in some quantity or not at all. */
  protected readonly quantity = computed(() => parseQuantity(this.amount()) || null);

  /** On the order in some quantity, or chosen already; the order takes neither a second time. */
  protected readonly held = computed(
    () =>
      new Set([
        ...this.order()
          .lines.filter((line) => line.quantity > 0)
          .map((line) => line.productId),
        ...this.draft()
          .picked()
          .map((product) => product.productId),
      ]),
  );

  constructor() {
    this.list.restartOrHold();
  }

  protected search(value: string | null | undefined): void {
    const typed = value ?? '';
    this.typed.set(typed);
    const query = typed.trim().slice(0, MAX_PACKING_SEARCH_LENGTH);
    if (query === this.query) return;
    this.query = query;
    this.list.restartOrHold();
  }

  protected priceOf(product: PackingProduct): PackingPrice | null {
    return product.prices.find((price) => price.currency === this.order().currency) ?? null;
  }

  protected choose(product: PackingProduct): void {
    this.amount.set(String(this.firstAmount(product)));
    this.chosen.set(product);
  }

  protected use(product: PackingProduct): void {
    const quantity = this.quantity();
    if (quantity === null) return;
    const { productId, name, unit } = product;
    const replacesLineId = this.replacing()?.lineId ?? null;
    this.picked.emit({ productId, name, unit, quantity, replacesLineId });
  }

  protected amountLabel(product: PackingProduct): string {
    return packedLabel(product.unit, this.locale);
  }

  protected chooseLabel(product: PackingProduct): string {
    return $localize`:@@packing.chooseNamed:Choose ${product.name}:product:`;
  }

  /** The replaced line's, on the product's own step, where both are sold in one unit. */
  private firstAmount({ unit, quantityStep }: PackingProduct): number {
    const line = this.replacing();
    if (line === null || line.unit !== unit) return quantityStep;
    return stepQuantity(line.quantity || line.orderedQuantity, quantityStep, 0) || quantityStep;
  }
}
