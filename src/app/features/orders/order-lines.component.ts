import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IonItem, IonLabel, IonList, IonListHeader, IonNote } from '@ionic/angular';
import { OrderDetail } from '@core/api/types';
import { AmountBreakdown, AmountBreakdownComponent } from '@shared/amount-breakdown.component';
import { MoneyPipe } from '@shared/money.pipe';
import { PerUnitPipe, QuantityPipe } from '@shared/quantity.pipe';
import { changeOf, upperBound } from './order-changes';

/**
 * What the order holds and what it comes to. A line that differs from what was asked
 * for says both quantities, and one that does not reads as it always did
 * (`client-architecture.md` §23).
 */
@Component({
  selector: 'app-order-lines',
  standalone: true,
  imports: [
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    AmountBreakdownComponent,
    MoneyPipe,
    PerUnitPipe,
    QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-list>
      <ion-list-header><ion-label i18n="@@detail.items">Items</ion-label></ion-list-header>
      @for (line of order().lines; track $index) {
        <ion-item>
          <ion-label>
            <h3>{{ line.productName ?? unnamedProduct }}</h3>
            <p>
              {{ line.quantity | quantity: line.unit }} ×
              {{ line.unitPrice.amount | money: line.unitPrice.currency }}{{ line.unit | perUnit }}
            </p>
            @if (line.discount; as discount) {
              @if (discount.amount > 0) {
                <p data-testid="line-discount" i18n="@@amount.lineDiscount">
                  Discount −{{ discount.amount | money: discount.currency }}
                </p>
              }
            }
            @if (line.tax; as tax) {
              @if (tax.amount > 0) {
                <p data-testid="line-tax" i18n="@@amount.lineTax">
                  Tax {{ tax.amount | money: tax.currency }}
                </p>
              }
            }
            @switch (changeOf(line)) {
              @case ('changed') {
                @if (order().packedAt) {
                  <p data-testid="line-change" i18n="@@detail.linePacked">
                    Ordered {{ line.orderedQuantity ?? 0 | quantity: line.unit }}, packed
                    {{ line.quantity | quantity: line.unit }}
                  </p>
                } @else {
                  <p data-testid="line-change" i18n="@@detail.lineChanged">
                    Ordered {{ line.orderedQuantity ?? 0 | quantity: line.unit }}, now
                    {{ line.quantity | quantity: line.unit }}
                  </p>
                }
              }
              @case ('removed') {
                <p data-testid="line-change" i18n="@@detail.lineRemoved">
                  Ordered {{ line.orderedQuantity ?? 0 | quantity: line.unit }}, taken out of the
                  order
                </p>
              }
              @case ('added') {
                <p data-testid="line-change" i18n="@@detail.lineAdded">
                  Added while the order was packed
                </p>
              }
            }
          </ion-label>
          <ion-note slot="end">{{
            line.lineTotal.amount | money: line.lineTotal.currency
          }}</ion-note>
        </ion-item>
      } @empty {
        <ion-item>
          <ion-note i18n="@@detail.noItems"
            >The platform has not recorded this order's items yet.</ion-note
          >
        </ion-item>
      }
      @if (breakdown(); as amounts) {
        <app-amount-breakdown [amounts]="amounts" />
      }
      @if (order().total; as total) {
        <ion-item>
          <ion-label><strong i18n="@@detail.total">Total</strong></ion-label>
          <ion-note slot="end"
            ><strong>{{ total.amount | money: total.currency }}</strong></ion-note
          >
        </ion-item>
      }
      @if (upTo(); as most) {
        <ion-item data-testid="up-to">
          <ion-label>
            <h3 i18n="@@checkout.upTo">Up to</h3>
            <p i18n="@@checkout.upToNote">
              You pay for what is packed. It can weigh more than you asked for, and never costs more
              than this unless you agree.
            </p>
          </ion-label>
          <ion-note slot="end">{{ most.amount | money: most.currency }}</ion-note>
        </ion-item>
      }
    </ion-list>
  `,
})
export class OrderLinesComponent {
  readonly order = input.required<OrderDetail>();

  protected readonly upTo = computed(() => upperBound(this.order()));
  protected readonly changeOf = changeOf;

  /** Ordering's own figures, reshaped to the quote's and none of them computed. */
  protected readonly breakdown = computed<AmountBreakdown | null>(() => {
    const facts = this.order().breakdown;
    if (!facts) return null;

    return {
      currency: facts.subtotal.currency,
      pricesIncludeTax: facts.pricesIncludeTax,
      subtotal: facts.subtotal.amount,
      discount: facts.discount.amount,
      chargesTotal: facts.chargesTotal.amount,
      tax: facts.tax.amount,
      charges: facts.charges.map(({ kind, amount }) => ({ kind, amount: amount.amount })),
    };
  });

  /** The name a line shows when the read carries none. */
  protected readonly unnamedProduct = $localize`:@@orders.unnamed:Unnamed product`;
}
