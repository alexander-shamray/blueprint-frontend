import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { noSuchOrder, orderPathSegment } from './order-path';
import { CancelOrderReason, CancelOrderRequest, PlaceOrderCommand } from './types';

/**
 * Ordering.Api/Endpoints/OrderEndpoints.cs, through the gateway. Ordering exposes
 * no read: the buyer's order read is the BFF's projection, on `OrdersApi`
 * (`client-architecture.md` §7, backend ADR-051).
 */
@Injectable({ providedIn: 'root' })
export class OrderingApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(ENVIRONMENT).gatewayBaseUrl}/api/v1/orders`;

  /** Requires `orders:write`. Replies 200 with the new order's id. */
  place(command: PlaceOrderCommand): Observable<string> {
    return this.http.post<string>(this.base, command);
  }

  /**
   * Requires `orders:cancel`. Replies 204. Any reason but `customer_request` is a
   * 400 keyed `Reason` (backend ADR-087), so the parameter is typed to that one;
   * `OrderDetailPage.USER_REASON` says why it is the customer's.
   */
  cancel(orderId: string, reason: CancelOrderReason): Observable<void> {
    const body: CancelOrderRequest = { reason };

    // One path segment or no request at all: `orderPathSegment` says why a
    // '.' or '..' id is refused rather than encoded.
    const segment = orderPathSegment(orderId);
    if (segment === null) return noSuchOrder();

    return this.http.post<void>(`${this.base}/${segment}/cancel`, body);
  }
}
