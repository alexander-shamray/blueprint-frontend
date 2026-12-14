import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { noSuchOrder, orderPathSegment } from './order-path';
import {
  AmendOrderRequest,
  CursorPage,
  PackingOrder,
  PackingProduct,
  PackingQueueOrder,
} from './types';

/** `FindPackingProductsValidator.MaxQueryLength`; a longer search is a 400. */
export const MAX_PACKING_SEARCH_LENGTH = 200;

/** No answer of the workspace's is left in the browser's cache (`client-architecture.md` §24). */
const UNSTORED = { cache: 'no-store' } as const;

/**
 * Ordering.Api/Endpoints/PackingEndpoints.cs, through the gateway: the packing
 * workspace, every route of it behind `orders:fulfil`. Each command answers 204 and
 * changes nothing when it is repeated, so none carries a command id.
 */
@Injectable({ providedIn: 'root' })
export class PackingApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(ENVIRONMENT).gatewayBaseUrl}/api/v1/packing`;

  /** The confirmed orders nobody has packed yet, oldest first. */
  queue(cursor: string | null): Observable<CursorPage<PackingQueueOrder>> {
    return this.http.get<CursorPage<PackingQueueOrder>>(`${this.base}/orders`, {
      ...UNSTORED,
      params: cursor === null ? {} : { cursor },
    });
  }

  /** A 404 is an unknown order, one not confirmed yet and one that has left the workspace alike. */
  order(orderId: string): Observable<PackingOrder> {
    return this.at(orderId, (url) => this.http.get<PackingOrder>(url, UNSTORED));
  }

  /** The products an order could be placed for now whose names hold every word of `query`. */
  products(query: string, cursor: string | null): Observable<CursorPage<PackingProduct>> {
    let params = new HttpParams().set('query', query);
    if (cursor !== null) params = params.set('cursor', cursor);

    return this.http.get<CursorPage<PackingProduct>>(`${this.base}/products`, {
      ...UNSTORED,
      params,
    });
  }

  /** Takes the order, or renews the caller's own claim on it. */
  claim(orderId: string): Observable<void> {
    return this.at(orderId, (url) => this.http.post<void>(`${url}/claim`, null));
  }

  release(orderId: string): Observable<void> {
    return this.at(orderId, (url) => this.http.delete<void>(`${url}/claim`));
  }

  /** Applied, or put to the customer: a 204 either way, and the next read says which. */
  amend(orderId: string, amendment: AmendOrderRequest): Observable<void> {
    return this.at(orderId, (url) => this.http.post<void>(`${url}/amendments`, amendment));
  }

  withdraw(orderId: string, proposalId: string): Observable<void> {
    const proposal = orderPathSegment(proposalId);
    if (proposal === null) return noSuchOrder();
    return this.at(orderId, (url) => this.http.delete<void>(`${url}/proposals/${proposal}`));
  }

  packed(orderId: string): Observable<void> {
    return this.at(orderId, (url) => this.http.post<void>(`${url}/packed`, null));
  }

  /** One path segment or no request at all: `orderPathSegment` says why. */
  private at<T>(orderId: string, send: (url: string) => Observable<T>): Observable<T> {
    const segment = orderPathSegment(orderId);
    return segment === null ? noSuchOrder() : send(`${this.base}/orders/${segment}`);
  }
}
