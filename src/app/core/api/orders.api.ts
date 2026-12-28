import { HttpClient, HttpEventType, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { EMPTY, Observable, concatMap, defer, from } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { OrderStreamEvent, readOrderEvents } from './order-events';
import { noSuchOrder, orderPathSegment } from './order-path';
import { CursorPage, OrderDetail, OrderSummary } from './types';

/** What a customer bought and paid is theirs alone, so no read of an order is left in a shared device's cache. */
const UNSTORED = { cache: 'no-store' } as const;

/**
 * Web.Bff/Endpoints/OrderEndpoints.cs, through the gateway: the buyer's order
 * read, a projection the BFF owns (`client-architecture.md` §7). Reads only:
 * placing and cancelling are Ordering's commands, on `OrderingApi`.
 */
@Injectable({ providedIn: 'root' })
export class OrdersApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(ENVIRONMENT).gatewayBaseUrl}/bff/v1/orders`;

  /**
   * Authenticated at the edge and at the BFF's route group. `limit` is
   * clamped server-side (`OrderPage.Clamp`), so nothing here bounds it.
   */
  list(cursor: string | null, limit = 20): Observable<CursorPage<OrderSummary>> {
    let params = new HttpParams().set('limit', limit);
    if (cursor !== null) params = params.set('cursor', cursor);

    return this.http.get<CursorPage<OrderSummary>>(this.base, { ...UNSTORED, params });
  }

  /**
   * A 404 is an unknown order, another buyer's, or one the projection has not yet
   * attributed, and nothing in it says which (backend §10.7). A read straight
   * after placing can meet the last for as long as the projection lags.
   */
  get(orderId: string): Observable<OrderDetail> {
    // One path segment or no request at all: `orderPathSegment` says why.
    const segment = orderPathSegment(orderId);
    if (segment === null) return noSuchOrder();

    return this.http.get<OrderDetail>(`${this.base}/${segment}`, UNSTORED);
  }

  /**
   * The order as it stands, then each change (backend ADR-108). `EventSource` cannot
   * send the bearer, and the token does not go in a query string; `HttpClient` also
   * keeps the interceptors on the request (`client-architecture.md` §12).
   */
  stream(orderId: string, lastEventId: string | null = null): Observable<OrderStreamEvent> {
    const segment = orderPathSegment(orderId);
    if (segment === null) return noSuchOrder();

    let headers = new HttpHeaders({ Accept: 'text/event-stream' });
    if (lastEventId !== null) headers = headers.set('Last-Event-ID', lastEventId);

    return defer(() => {
      let consumed = 0;

      return this.http
        .get(`${this.base}/${segment}/events`, {
          headers,
          ...UNSTORED,
          observe: 'events',
          reportProgress: true,
          responseType: 'text',
        })
        .pipe(
          concatMap((event) => {
            // The final response repeats the whole text; whatever progress
            // events already delivered is behind `consumed`.
            const text =
              event.type === HttpEventType.DownloadProgress
                ? event.partialText
                : event.type === HttpEventType.Response
                  ? event.body
                  : null;
            if (text == null) return EMPTY;

            const read = readOrderEvents(text, consumed);
            consumed = read.consumed;
            return from(read.events);
          }),
        );
    });
  }
}
