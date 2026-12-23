import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { IonItem, IonLabel, IonList, IonListHeader, IonNote } from '@ionic/angular';
import { OrderQuote, QuotedLine } from '@core/api/types';
import { CartStore } from '@core/cart/cart.store';
import { AmountBreakdownComponent } from '@shared/amount-breakdown.component';
import { MoneyPipe } from '@shared/money.pipe';
import { QuantityPipe } from '@shared/quantity.pipe';

/**
 * What the order will cost, as its quote has it. Every number is read off the quote and
 * formatted, never added up here (`client-architecture.md` §9).
 */
@Component({
  selector: 'app-order-summary',
  standalone: true,
  imports: [
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    AmountBreakdownComponent,
    MoneyPipe,
    QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let q = quote();
    @if (changed()) {
      <ion-item data-testid="total-changed">
        <ion-note color="warning" i18n="@@checkout.totalChanged">
          The order was not placed, because its total has changed. Check the new figures below, and
          place the order again if you agree.
        </ion-note>
      </ion-item>
    }
    <ion-list data-testid="order-summary">
      <ion-list-header
        ><ion-label i18n="@@checkout.summary">Order summary</ion-label></ion-list-header
      >
      @for (line of q.lines; track line.productId) {
        <ion-item>
          <ion-label>
            {{ nameOf(line) }}
            @if (line.discount > 0) {
              <p data-testid="line-discount" i18n="@@amount.lineDiscount">
                Discount −{{ line.discount | money: q.currency }}
              </p>
            }
            @if (line.tax > 0) {
              <p data-testid="line-tax" i18n="@@amount.lineTax">
                Tax {{ line.tax | money: q.currency }}
              </p>
            }
          </ion-label>
          <ion-note slot="end">
            {{ line.quantity | quantity: line.unit }} × {{ line.unitPrice | money: q.currency }} =
            {{ line.lineTotal | money: q.currency }}
          </ion-note>
        </ion-item>
      }
      <app-amount-breakdown [amounts]="q" />
      <ion-item data-testid="order-total">
        <ion-label><strong i18n="@@detail.total">Total</strong></ion-label>
        <ion-note slot="end"
          ><strong>{{ q.total | money: q.currency }}</strong></ion-note
        >
      </ion-item>
      @if (q.upperBound > q.total) {
        <ion-item data-testid="up-to">
          <ion-label>
            <h3 i18n="@@checkout.upTo">Up to</h3>
            <p i18n="@@checkout.upToNote">
              You pay for what is packed. It can weigh more than you asked for, and never costs more
              than this unless you agree.
            </p>
          </ion-label>
          <ion-note slot="end">{{ q.upperBound | money: q.currency }}</ion-note>
        </ion-item>
      }
    </ion-list>

    <ion-item>
      <ion-note i18n="@@checkout.currency"
        >Ordering in {{ q.currency }}, as chosen in the cart.</ion-note
      >
    </ion-item>
  `,
})
export class OrderSummaryComponent {
  private readonly cart = inject(CartStore);

  readonly quote = input.required<OrderQuote>();
  /** It took the place of a quote the platform refused the order on. */
  readonly changed = input(false);

  /** The cart's own name for a product whose name has not reached Ordering. */
  protected nameOf({ productId, productName }: QuotedLine): string | null {
    if (productName !== null) return productName;
    return this.cart.lines().find((line) => line.productId === productId)?.name ?? null;
  }
}
