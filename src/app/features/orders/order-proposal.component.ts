import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { IonButton, IonItem, IonLabel, IonList, IonListHeader, IonNote } from '@ionic/angular';
import { ProposalAnswer } from '@core/api/ordering.api';
import { OrderDetail, ProposalFacts, ProposalLine } from '@core/api/types';
import { MoneyPipe } from '@shared/money.pipe';
import { PerUnitPipe, QuantityPipe } from '@shared/quantity.pipe';

/**
 * The change the packer put to the buyer, and the two answers to it. The time limit is
 * the platform's and is shown as sent: this clock may be wrong, so the buttons stay and
 * a late answer is the platform's to refuse (`client-architecture.md` §23).
 */
@Component({
  selector: 'app-order-proposal',
  standalone: true,
  imports: [
    DatePipe,
    IonButton,
    IonItem,
    IonLabel,
    IonList,
    IonListHeader,
    IonNote,
    MoneyPipe,
    PerUnitPipe,
    QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- Around the list and not on it: Ionic gives its own list the list role. -->
    <section
      data-testid="proposal"
      aria-label="Proposed change"
      i18n-aria-label="@@proposal.region"
    >
      <ion-list>
        <ion-list-header>
          <ion-label i18n="@@proposal.heading">Do you agree to this change?</ion-label>
        </ion-list-header>

        @for (line of proposal().lines; track $index) {
          <ion-item data-testid="proposal-line">
            <ion-label>
              <h3>{{ line.productName ?? unnamedProduct }}</h3>
              @if (replacedBy(line); as replaced) {
                <p i18n="@@proposal.inPlaceOf">In place of {{ replaced }}</p>
              }
              @if (line.quantity === 0) {
                <p i18n="@@proposal.lineRemoved">
                  {{ line.currentQuantity | quantity: line.unit }} taken out of the order
                </p>
              } @else if (line.currentQuantity === 0) {
                <p i18n="@@proposal.lineAdded">
                  {{ line.quantity | quantity: line.unit }} ×
                  {{ line.unitPrice.amount | money: line.unitPrice.currency
                  }}{{ line.unit | perUnit }}
                </p>
              } @else {
                <p i18n="@@proposal.lineChanged">
                  {{ line.quantity | quantity: line.unit }} instead of
                  {{ line.currentQuantity | quantity: line.unit }}, at
                  {{ line.unitPrice.amount | money: line.unitPrice.currency
                  }}{{ line.unit | perUnit }}
                </p>
              }
            </ion-label>
            <ion-note slot="end">{{
              line.lineTotal.amount | money: line.lineTotal.currency
            }}</ion-note>
          </ion-item>
        }

        <ion-item data-testid="proposal-total">
          <ion-label>
            <h3 i18n="@@proposal.total">The order would come to</h3>
            @if (order().total; as now) {
              <p i18n="@@proposal.totalNow">It is {{ now.amount | money: now.currency }} now</p>
            }
          </ion-label>
          <ion-note slot="end"
            ><strong>{{
              proposal().total.amount | money: proposal().total.currency
            }}</strong></ion-note
          >
        </ion-item>

        @switch (answered()) {
          @case ('accept') {
            <ion-item>
              <ion-note data-testid="proposal-answered" role="status" i18n="@@proposal.accepted">
                You accepted this. The items above change once the order read records it.
              </ion-note>
            </ion-item>
          }
          @case ('decline') {
            <ion-item>
              <ion-note data-testid="proposal-answered" role="status" i18n="@@proposal.declined">
                You declined this. The order stays as it is.
              </ion-note>
            </ion-item>
          }
          @default {
            <ion-item>
              <ion-note data-testid="proposal-expiry" i18n="@@proposal.expiry">
                Answer by {{ proposal().expiresAt | date: 'medium' }}. With no answer, the order
                stays as it is.
              </ion-note>
            </ion-item>
            <div class="answers">
              <ion-button
                expand="block"
                [disabled]="disabled()"
                (click)="answer.emit('accept')"
                i18n="@@proposal.accept"
                >Accept</ion-button
              >
              <ion-button
                expand="block"
                fill="outline"
                [disabled]="disabled()"
                (click)="answer.emit('decline')"
                i18n="@@proposal.decline"
                >Decline</ion-button
              >
            </div>
          }
        }
      </ion-list>
    </section>
  `,
  styles: `
    .answers {
      display: flex;
      gap: 0.5rem;
      padding: 0 1rem;
    }
    .answers ion-button {
      flex: 1;
    }
  `,
})
export class OrderProposalComponent {
  readonly order = input.required<OrderDetail>();
  readonly proposal = input.required<ProposalFacts>();
  /** The answer the platform has taken, which the read may not show yet. */
  readonly answered = input.required<ProposalAnswer | null>();
  readonly disabled = input.required<boolean>();

  readonly answer = output<ProposalAnswer>();

  protected readonly unnamedProduct = $localize`:@@orders.unnamed:Unnamed product`;

  private readonly names = computed(
    () =>
      new Map(
        [...this.order().lines, ...this.proposal().lines].map((line) => [
          line.productId,
          line.productName,
        ]),
      ),
  );

  /** The product a line is offered in place of, by name; null where it replaces nothing. */
  protected replacedBy(line: ProposalLine): string | null {
    if (line.replacesProductId === null) return null;
    return this.names().get(line.replacesProductId) ?? this.unnamedProduct;
  }
}
