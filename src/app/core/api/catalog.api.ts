import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import {
  ChangePriceRequest,
  CursorPage,
  OwnProduct,
  ProductSummary,
  PublishProductCommand,
  WithdrawProductRequest,
} from './types';

/**
 * The listing's closed set of orderings, `ProductSort.All` in
 * Catalog.Application/Products/GetProducts/ProductSort.cs. The server
 * answers any other value with a 400 keyed `Sort`.
 */
export const PRODUCT_SORTS = ['newest', 'name'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

/**
 * `GetProductsValidator.MaxSearchLength`: a published name's own ceiling
 * (`PublishProductValidator.MaxNameLength`), since a longer search can match
 * no product. The server refuses a longer `q` with a 400.
 */
export const MAX_SEARCH_LENGTH = 200;

/**
 * Not in `types.ts`, whose interfaces are the wire bodies `e2e/wire-drift.ts`
 * checks. A cursor is refused under another `q` or `sort`, so a caller that
 * changes either starts at the first page (`client-architecture.md` §12).
 */
export interface ProductQuery {
  readonly q?: string;
  readonly sort?: ProductSort;
}

/**
 * Catalog.Api/Endpoints/ProductEndpoints.cs, through the gateway, which strips
 * /api before forwarding, so the service sees /v1/catalog/products. Knows HTTP
 * and the wire types and nothing about screens (spec §3).
 */
@Injectable({ providedIn: 'root' })
export class CatalogApi {
  private readonly http = inject(HttpClient);
  private readonly base = `${inject(ENVIRONMENT).gatewayBaseUrl}/api/v1/catalog/products`;

  /**
   * Anonymous — the gateway's `catalog-public` route names YARP's reserved
   * `anonymous` policy and the endpoint itself says AllowAnonymous. This is
   * why the products tab works before sign-in (spec §5.1).
   */
  products(cursor: string | null, query: ProductQuery = {}, limit = 20): Observable<CursorPage<ProductSummary>> {
    let params = new HttpParams().set('limit', limit);
    if (cursor !== null) params = params.set('cursor', cursor);
    // Sent only when they say something: an absent `q` is no search, and an
    // absent `sort` is the server's default, newest first (ProductSort.cs).
    if (query.q) params = params.set('q', query.q);
    if (query.sort) params = params.set('sort', query.sort);

    return this.http.get<CursorPage<ProductSummary>>(this.base, { params });
  }

  /**
   * Anonymous, on the listing's own `catalog-public` route, so a deep link works
   * signed out. A withdrawn product is the same 404 `product.not_found` as an
   * unknown id (`client-architecture.md` §12, backend ADR-074).
   */
  product(id: string): Observable<ProductSummary> {
    return this.http.get<ProductSummary>(`${this.base}/${encodeURIComponent(id)}`);
  }

  /**
   * Requires `catalog:write`, on the gateway's `catalog-write` route, which is
   * separate from the anonymous `catalog-public` (`client-architecture.md` §11).
   * Replies 200 with the new id as the body, not 201 with a `Location` (§6).
   */
  publish(command: PublishProductCommand): Observable<string> {
    return this.http.post<string>(this.base, command);
  }

  /**
   * The caller's own products, withdrawn ones included (backend ADR-074). Requires
   * `catalog:write`, on the gateway's `catalog-own` route, so it draws on the
   * `authenticated` bucket. A cursor the listing minted reads as the first page.
   * Withdrawn products and drafts are the seller's alone, so the browser stores none.
   */
  mine(cursor: string | null, limit = 20): Observable<CursorPage<OwnProduct>> {
    let params = new HttpParams().set('limit', limit);
    if (cursor !== null) params = params.set('cursor', cursor);

    return this.http.get<CursorPage<OwnProduct>>(`${this.base}/mine`, { cache: 'no-store', params });
  }

  /**
   * Nothing undoes a withdrawal, and a second one, under any id, is the 422
   * `product.withdrawn`. Another seller's product is the 404 `product.not_found`
   * and not a 403, which would confirm that it exists (backend ADR-074).
   */
  withdraw(productId: string, request: WithdrawProductRequest): Observable<void> {
    return this.http.post<void>(`${this.base}/${encodeURIComponent(productId)}/withdrawal`, request);
  }

  /**
   * Requires `catalog:write`. A product this account does not own is the 404
   * `product.not_found`, for the reason a withdrawal's is; the 422s are
   * `product.withdrawn` and `product.currency_fixed`.
   */
  changePrice(productId: string, request: ChangePriceRequest): Observable<void> {
    return this.http.put<void>(`${this.base}/${encodeURIComponent(productId)}/price`, request);
  }
}
