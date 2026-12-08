import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { QuoteRequest, QuoteRequestLine, QuoteResponse } from './types';

/**
 * Web.Bff/Endpoints/CheckoutEndpoints.cs. The gateway has two namespaces, and
 * strips either before forwarding: /bff for answers aggregated for a screen, and
 * /api for the service APIs.
 */
@Injectable({ providedIn: 'root' })
export class CheckoutApi {
  private readonly http = inject(HttpClient);
  private readonly url = `${inject(ENVIRONMENT).gatewayBaseUrl}/bff/v1/checkout/quote`;

  /**
   * Requires a session. The lines go over as they are given: the BFF merges a
   * product named twice, and deduplicating them here would discard a quantity and
   * price a smaller basket (`client-architecture.md` §12, backend ADR-045).
   */
  quote(lines: readonly QuoteRequestLine[], currency: string): Observable<QuoteResponse> {
    const request: QuoteRequest = { currency, lines };

    return this.http.post<QuoteResponse>(this.url, request);
  }
}
