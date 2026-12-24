import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { DatePipe } from '@angular/common';
import { IonItem, IonLabel, IonList, IonListHeader } from '@ionic/angular';
import { CANCELLATION_STATUSES, OrderDetail } from '@core/api/types';
import { statusLabel } from '@shared/order-status.component';

/** One row of the timeline: a fact the BFF supplied, or a step it has not reached. */
export interface TimelineStep {
  readonly key: string;
  readonly label: string;
  /** The BFF's timestamp, displayed as sent; null for a step not reached yet. */
  readonly at: string | null;
  /** An unhappy ending or a refund, drawn as a step rather than as an error. */
  readonly ending: boolean;
}

/** The forward steps, in the BFF's rank order. Keyed by name, as `OrderTimeline` is. */
const FORWARD = [
  { key: 'placed', label: $localize`:@@status.placed:Placed` },
  { key: 'confirmed', label: $localize`:@@status.confirmed:Confirmed` },
  { key: 'dispatched', label: $localize`:@@status.dispatched:Dispatched` },
  { key: 'delivered', label: $localize`:@@status.delivered:Delivered` },
] as const;

/**
 * The BFF's timestamps where it keys them, with no step or date derived
 * (`client-architecture.md` §7). The status decides the shape: a cancelled order
 * shows the steps it reached and its ending, any other every forward step.
 */
export function timelineOf(order: OrderDetail): readonly TimelineStep[] {
  const ended = (CANCELLATION_STATUSES as readonly string[]).includes(order.status);
  const steps: TimelineStep[] = FORWARD.filter((step) => !ended || order.timeline[step.key] !== null).map((step) => ({
    ...step,
    at: order.timeline[step.key],
    ending: false,
  }));

  if (ended) {
    steps.push({
      key: order.status,
      label: statusLabel(order.status),
      at: order.timeline.cancelled,
      ending: true,
    });
  }

  if (order.refunded) {
    steps.push({
      key: 'refunded',
      label: $localize`:@@timeline.refunded:Refunded`,
      at: order.refundedAt,
      ending: true,
    });
  }

  return steps;
}

/** The order's progress, as `timelineOf` reads it. */
@Component({
  selector: 'app-order-timeline',
  standalone: true,
  imports: [DatePipe, IonItem, IonLabel, IonList, IonListHeader],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-list data-testid="timeline">
      <ion-list-header><ion-label i18n="@@detail.progress">Progress</ion-label></ion-list-header>
      @for (step of steps(); track step.key) {
        <ion-item [class.pending]="step.at === null" [class.ending]="step.ending">
          <ion-label>
            <h3>{{ step.label }}</h3>
            <p>
              @if (step.at; as at) {
                {{ at | date: 'medium' }}
              } @else {
                <ng-container i18n="@@detail.notReached">Not reached yet</ng-container>
              }
            </p>
          </ion-label>
        </ion-item>
      }
    </ion-list>
  `,
  styles: `
    .pending h3,
    .pending p {
      color: var(--ion-color-medium);
    }
    .ending h3 {
      font-weight: 600;
    }
  `,
})
export class OrderTimelineComponent {
  readonly order = input.required<OrderDetail>();

  protected readonly steps = computed(() => timelineOf(this.order()));
}
