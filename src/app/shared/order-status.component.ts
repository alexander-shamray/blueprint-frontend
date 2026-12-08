import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IonChip, IonLabel } from '@ionic/angular';
import { BuyerStatus } from '@core/api/types';

/**
 * The words for the buyer statuses of backend §10.7. The BFF computes the status
 * and this only names it (`client-architecture.md` §7), so a status missing from
 * its vocabulary is an ask of the backend and not a row to add.
 */
const LABELS: Readonly<Record<BuyerStatus, string>> = {
  placed: $localize`:@@status.placed:Placed`,
  confirmed: $localize`:@@status.confirmed:Confirmed`,
  dispatched: $localize`:@@status.dispatched:Dispatched`,
  delivered: $localize`:@@status.delivered:Delivered`,
  cancelled: $localize`:@@status.cancelled:Cancelled`,
  out_of_stock: $localize`:@@stock.out:Out of stock`,
  declined: $localize`:@@status.declined:Payment declined`,
};

/**
 * An unhappy ending is how the order finished and not a fault on the screen, so
 * none takes the danger colour, which would read as an error
 * (`client-architecture.md` §7).
 */
const COLOURS: Readonly<Record<BuyerStatus, string>> = {
  placed: 'medium',
  confirmed: 'primary',
  dispatched: 'tertiary',
  delivered: 'success',
  cancelled: 'medium',
  out_of_stock: 'warning',
  declined: 'warning',
};

/**
 * A status outside the closed set is rendered as sent rather than guessed at.
 * Own keys only, because a plain index answers `constructor` with what the
 * object literal inherits.
 */
export function statusLabel(status: string): string {
  return Object.hasOwn(LABELS, status) ? LABELS[status as BuyerStatus] : status;
}

function statusColour(status: string): string {
  return Object.hasOwn(COLOURS, status) ? COLOURS[status as BuyerStatus] : 'medium';
}

/** One buyer status as a chip, so that every screen words and colours it alike. */
@Component({
  selector: 'app-order-status',
  standalone: true,
  imports: [IonChip, IonLabel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-chip [color]="colour()" [outline]="true" data-testid="order-status">
      <ion-label>{{ label() }}</ion-label>
    </ion-chip>
  `,
})
export class OrderStatusComponent {
  readonly status = input.required<string>();

  protected readonly label = computed(() => statusLabel(this.status()));
  protected readonly colour = computed(() => statusColour(this.status()));
}
