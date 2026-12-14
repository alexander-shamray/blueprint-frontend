import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { Observable } from 'rxjs';
import { PERMISSIONS, PackingOrder } from '@core/api/types';
import { DisplayError, mapError } from '@core/errors/error-mapper';

export interface OrderReadSource {
  readonly fetch: () => Observable<PackingOrder>;
  /** An order landed and is about to show in place of `previous`. */
  readonly landed: (order: PackingOrder, previous: PackingOrder | null) => void;
}

/**
 * The order being packed, as last read. Only the latest read's reply is taken, and none
 * after `forget()`. A 404 is not a failure but an answer: the order is not waiting to be
 * packed, whether it never was, was packed or was cancelled.
 */
export class PackingOrderRead {
  private readonly orderState = signal<PackingOrder | null>(null);
  private readonly errorState = signal<DisplayError | null>(null);
  private readonly loadingState = signal(false);
  private readonly goneState = signal(false);
  private generation = 0;

  readonly order = this.orderState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly loading = this.loadingState.asReadonly();
  readonly gone = this.goneState.asReadonly();

  constructor(private readonly source: OrderReadSource) {}

  forget(): void {
    this.generation++;
    this.orderState.set(null);
    this.errorState.set(null);
    this.loadingState.set(false);
    this.goneState.set(false);
  }

  /** A standing failure stays up until a read lands, so the timer's reads do not blink it. */
  read(done?: () => void): void {
    const generation = ++this.generation;
    this.loadingState.set(true);

    this.source.fetch().subscribe({
      next: (order) => {
        if (generation === this.generation) {
          this.settle(null);
          this.source.landed(order, this.orderState());
          this.orderState.set(order);
        }
        done?.();
      },
      error: (failure: unknown) => {
        if (generation === this.generation) {
          const gone = failure instanceof HttpErrorResponse && failure.status === 404;
          this.settle(gone ? null : mapError(failure, { permission: PERMISSIONS.ordersFulfil }));
          if (gone) this.orderState.set(null);
          this.goneState.set(gone);
        }
        done?.();
      },
    });
  }

  private settle(error: DisplayError | null): void {
    this.loadingState.set(false);
    this.errorState.set(error);
    this.goneState.set(false);
  }
}
