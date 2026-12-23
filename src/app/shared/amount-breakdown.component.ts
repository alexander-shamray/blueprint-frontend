import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IonItem, IonLabel, IonNote } from '@ionic/angular';
import { MoneyPipe } from './money.pipe';

/** One charge, named by the platform's open code. */
export interface AmountCharge {
  readonly kind: string;
  readonly amount: number;
}

/** What a total is made of, each figure the server's; a quote is one as it stands. */
export interface AmountBreakdown {
  readonly currency: string;
  readonly pricesIncludeTax: boolean;
  readonly subtotal: number;
  /** A positive amount. */
  readonly discount: number;
  readonly chargesTotal: number;
  readonly tax: number;
  readonly charges: readonly AmountCharge[];
}

/**
 * The rows above a total: what the lines come to, each charge, the discount and the tax.
 * Every figure is shown as sent (`client-architecture.md` §25), and one of zero has no row,
 * but for a charge, which can be free and still be said. The total itself is the host's.
 */
@Component({
  selector: 'app-amount-breakdown',
  standalone: true,
  imports: [IonItem, IonLabel, IonNote, MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let a = amounts();
    <ion-item data-testid="subtotal">
      <ion-label i18n="@@amount.subtotal">Items</ion-label>
      <ion-note slot="end">{{ a.subtotal | money: a.currency }}</ion-note>
    </ion-item>
    @for (charge of a.charges; track $index) {
      <ion-item data-testid="charge">
        <ion-label>
          @switch (charge.kind) {
            @case ('delivery') {
              <ng-container i18n="@@amount.delivery">Delivery</ng-container>
            }
            @case ('tip') {
              <ng-container i18n="@@amount.tip">Tip</ng-container>
            }
            @default {
              {{ charge.kind }}
            }
          }
        </ion-label>
        <ion-note slot="end">{{ charge.amount | money: a.currency }}</ion-note>
      </ion-item>
    }
    @if (a.charges.length > 1) {
      <ion-item data-testid="charges-total">
        <ion-label i18n="@@amount.chargesTotal">Charges in all</ion-label>
        <ion-note slot="end">{{ a.chargesTotal | money: a.currency }}</ion-note>
      </ion-item>
    }
    @if (a.discount > 0) {
      <ion-item data-testid="discount">
        <ion-label i18n="@@amount.discount">Discount</ion-label>
        <ion-note slot="end">−{{ a.discount | money: a.currency }}</ion-note>
      </ion-item>
    }
    @if (a.tax > 0) {
      <ion-item data-testid="tax">
        <ion-label>
          @if (a.pricesIncludeTax) {
            <ng-container i18n="@@amount.taxIncluded">Tax, included in the prices</ng-container>
          } @else {
            <ng-container i18n="@@amount.taxAdded">Tax</ng-container>
          }
        </ion-label>
        <ion-note slot="end">{{ a.tax | money: a.currency }}</ion-note>
      </ion-item>
    }
  `,
})
export class AmountBreakdownComponent {
  readonly amounts = input.required<AmountBreakdown>();
}
