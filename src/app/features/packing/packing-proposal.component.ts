import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { IonButton, IonItem, IonLabel, IonList, IonListHeader, IonNote } from '@ionic/angular';
import { PackingOrder, PackingProposal, PackingProposalLine } from '@core/api/types';
import { MoneyPipe } from '@shared/money.pipe';
import { QuantityPipe } from '@shared/quantity.pipe';
import { outcomeSentence, productNameOf } from './packing-words';

/**
 * The last change put to the customer: what was asked and until when while it is open,
 * and how it ended after (the packing spec's §5.3). The limit is shown as sent and
 * counted by nobody here, as on the buyer's side (`client-architecture.md` §23).
 */
@Component({
  selector: 'app-packing-proposal',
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
    QuantityPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (proposal().state !== 'open') {
      <ion-item>
        <ion-note data-testid="outcome" role="status">{{ outcome() }}</ion-note>
      </ion-item>
    } @else {
      <!-- Around the list and not on it: Ionic gives its own list the list role. -->
      <section
        data-testid="open-proposal"
        aria-label="Change put to the customer"
        i18n-aria-label="@@packing.proposalRegion"
      >
        <ion-list>
          <ion-list-header>
            <ion-label i18n="@@packing.proposalHeading">Waiting for the customer</ion-label>
          </ion-list-header>
          @for (line of proposal().lines; track line.lineId) {
            <ion-item>
              <ion-label>
                <h3>{{ nameOf(line) }}</h3>
                @if (nameAt(line.replacesLineId); as replaced) {
                  <p i18n="@@packing.inPlaceOf">In place of {{ replaced }}</p>
                }
                @if (line.quantity === 0) {
                  <p i18n="@@packing.proposedOut">Taken out</p>
                } @else {
                  <p>{{ line.quantity | quantity: line.unit }}</p>
                }
              </ion-label>
            </ion-item>
          }
          <ion-item>
            <ion-label>
              <p i18n="@@packing.proposedTotal">
                The order would come to {{ proposal().total | money: order().currency }}
              </p>
              <p i18n="@@packing.proposalExpiry">
                With no answer by {{ proposal().expiresAt | date: 'medium' }}, the order stays as it
                is.
              </p>
            </ion-label>
          </ion-item>
        </ion-list>
        @if (editable()) {
          <ion-button
            expand="block"
            fill="outline"
            [disabled]="disabled()"
            (click)="withdraw.emit()"
            i18n="@@packing.withdraw"
            >Withdraw</ion-button
          >
        }
      </section>
    }
  `,
})
export class PackingProposalComponent {
  readonly order = input.required<PackingOrder>();
  readonly proposal = input.required<PackingProposal>();
  /** Whether the reader holds the order, and so may take the question back. */
  readonly editable = input.required<boolean>();
  readonly disabled = input.required<boolean>();

  readonly withdraw = output<void>();

  protected readonly outcome = computed(() => outcomeSentence(this.proposal().state));
  protected readonly nameOf = (line: PackingProposalLine): string => productNameOf(line);

  protected nameAt(lineId: string | null): string | null {
    const line = this.order().lines.find((held) => held.lineId === lineId);
    return line === undefined ? null : productNameOf(line);
  }
}
