import { HttpErrorResponse } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';

/**
 * An order id, from a route param, as one path segment, or null when it cannot be
 * one. Encoding leaves '.' and '..' alone and the URL parser resolves them, so '..'
 * would read `/bff/v1/` with the bearer attached. An empty id is the list route.
 */
export function orderPathSegment(orderId: string): string | null {
  if (orderId === '' || orderId === '.' || orderId === '..') return null;
  return encodeURIComponent(orderId);
}

/**
 * What a refused id answers instead of a request: the 404 the platform gives
 * an order it will not show, so every caller's existing handling applies — the
 * detail's banner, and Order placed's "not recorded yet" note.
 */
export function noSuchOrder<T>(): Observable<T> {
  return throwError(() => new HttpErrorResponse({ status: 404, statusText: 'Not Found' }));
}
