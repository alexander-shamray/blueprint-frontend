import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { noSuchOrder, orderPathSegment } from './order-path';
import { OrderReceipts } from './types';

/**
 * Receipts.Api/Endpoints/ReceiptEndpoints.cs, through the gateway. Asks for a session
 * and no permission: Receipts answers only the order's own customer, and a 404 is an
 * unknown order and another buyer's alike (backend ADR-366).
 */
@Injectable({ providedIn: 'root' })
export class ReceiptsApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(ENVIRONMENT).gatewayBaseUrl}/api/v1/receipts`;

  /** Never through the browser's cache: what verifies a receipt opens it too. */
  forOrder(orderId: string): Observable<OrderReceipts> {
    const segment = orderPathSegment(orderId);
    if (segment === null) return noSuchOrder();

    return this.http.get<OrderReceipts>(`${this.base}/${segment}`, { cache: 'no-store' });
  }
}
