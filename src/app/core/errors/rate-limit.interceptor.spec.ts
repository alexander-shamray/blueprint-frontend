import { HttpClient, HttpContext, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '@core/config/environment';
import { RATE_LIMIT_FALLBACK_SECONDS } from './error-mapper';
import { RateLimitWindows } from './rate-limit';
import { SERVICE_LIMITER, rateLimitInterceptor } from './rate-limit.interceptor';

const BASE = environment.gatewayBaseUrl.replace(/\/+$/, '');

/**
 * `LISTING` and `PUBLISH` are one URL under two methods, as `catalog.api.ts`
 * builds them, and the gateway limits them by two different buckets.
 */
const LISTING = `${BASE}/api/v1/catalog/products`;
const PUBLISH = `${BASE}/api/v1/catalog/products`;
const QUOTE = `${BASE}/bff/v1/checkout/quote`;
const ORDERS = `${BASE}/api/v1/orders`;
const ASSISTANT = `${BASE}/bff/v1/assistant/conversations`;

describe('rateLimitInterceptor', () => {
  let http: HttpClient;
  let controller: HttpTestingController;
  let windows: RateLimitWindows;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([rateLimitInterceptor])),
        provideHttpClientTesting(),
      ],
    });

    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
    windows = TestBed.inject(RateLimitWindows);
  });

  afterEach(() => {
    controller.verify();
    vi.useRealTimers();
  });

  const refuse = (
    match: Parameters<HttpTestingController['expectOne']>[0],
    headers: Record<string, string> = { 'Retry-After': '30' },
    body: object | string | null = null,
  ) => {
    controller
      .expectOne(match)
      .flush(body, { status: 429, statusText: 'Too Many Requests', headers });
  };

  /** The BFF's limiter refusal (`AssistantEndpoints.RateLimitedCode`): a code, no header. */
  const BFF_REFUSAL = { status: 429, title: 'Too many requests', code: 'assistant.rate_limited' };

  it('files a refused catalogue listing under the catalogue window', () => {
    // `catalog-public` is the one route the gateway gives its `anonymous`
    // policy, and it does so whether or not the caller is signed in.
    http.get(LISTING).subscribe({ error: () => undefined });

    refuse((r) => r.url === LISTING && r.method === 'GET');

    expect(windows.catalogue.remaining()).toBe(30);
    expect(windows.authenticated.blocked()).toBe(false);
  });

  it('files a refused publish under the authenticated window, at the same URL', () => {
    // Only the method tells this from the listing: YARP's `catalog-write` route
    // matches POST and names the authenticated policy.
    http.post(PUBLISH, {}).subscribe({ error: () => undefined });

    refuse((r) => r.url === PUBLISH && r.method === 'POST');

    expect(windows.authenticated.remaining()).toBe(30);
    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('files a refused quote under the authenticated window', () => {
    http.post(QUOTE, {}).subscribe({ error: () => undefined });

    refuse(QUOTE);

    expect(windows.authenticated.remaining()).toBe(30);
    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('files a refused order under the authenticated window', () => {
    http.post(ORDERS, {}).subscribe({ error: () => undefined });

    refuse(ORDERS);

    expect(windows.authenticated.remaining()).toBe(30);
    expect(windows.catalogue.blocked()).toBe(false);
  });

  it("files a refused seller's own list under the authenticated window, though it is a catalogue GET", () => {
    // `catalog-own` is a literal route YARP prefers over the catch-all, and it
    // names the authenticated policy (backend ADR-074). The params are what
    // `CatalogApi.mine` sends, so the URL the interceptor sees carries a query.
    http.get(`${LISTING}/mine`, { params: { limit: 20 } }).subscribe({ error: () => undefined });

    refuse((r) => r.url === `${LISTING}/mine`);

    expect(windows.authenticated.remaining()).toBe(30);
    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('matches the own list by its path, with the query string written into the URL', () => {
    http.get(`${LISTING}/mine?limit=20`).subscribe({ error: () => undefined });

    refuse(`${LISTING}/mine?limit=20`);

    expect(windows.authenticated.blocked()).toBe(true);
    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('keeps a one-product read under the catalogue window', () => {
    http
      .get(`${LISTING}/0199b0c4-6f2e-7a31-8c5d-2e4f6a7b8c9d`)
      .subscribe({ error: () => undefined });

    refuse(`${LISTING}/0199b0c4-6f2e-7a31-8c5d-2e4f6a7b8c9d`);

    expect(windows.catalogue.blocked()).toBe(true);
    expect(windows.authenticated.blocked()).toBe(false);
  });

  it("files nothing for the object store's refusal, which is not a gateway limiter's", () => {
    const store = 'http://127.0.0.1:8333/product-images/uploads/s/k.png';
    http.put(store, new Blob()).subscribe({ error: () => undefined });

    refuse(store);

    expect(windows.authenticated.blocked()).toBe(false);
    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('falls back to a minute when the refusal carries no readable Retry-After', () => {
    // The parsing is `mapError`'s, so the window opens for the number the
    // banner shows, and not for `NaN` seconds or none.
    http.get(LISTING).subscribe({ error: () => undefined });

    refuse((r) => r.url === LISTING, {});

    expect(windows.catalogue.remaining()).toBe(RATE_LIMIT_FALLBACK_SECONDS);
  });

  it("opens no window for a service limiter's 429, which carries a code", () => {
    // The BFF's assistant limiter answers 429 with a problem `code`; the
    // gateway's never carries one. A request marked SERVICE_LIMITER reached
    // the service, so the gateway admitted it, and Cart, Checkout and History
    // stay usable.
    const context = new HttpContext().set(SERVICE_LIMITER, true);
    http.post(ASSISTANT, {}, { context }).subscribe({ error: () => undefined });

    refuse((r) => r.url === ASSISTANT, {}, BFF_REFUSAL);

    expect(windows.authenticated.blocked()).toBe(false);
  });

  it('reads the code from a text body too, as the assistant asks for one', () => {
    const context = new HttpContext().set(SERVICE_LIMITER, true);
    http
      .post(ASSISTANT, {}, { context, responseType: 'text' })
      .subscribe({ error: () => undefined });

    refuse(
      (r) => r.url === ASSISTANT,
      {},
      JSON.stringify({ ...BFF_REFUSAL, code: 'assistant.conversations_full' }),
    );

    expect(windows.authenticated.blocked()).toBe(false);
  });

  it("opens the fallback window for the gateway's 429 with neither code nor Retry-After (#350)", () => {
    // A header lost on the way (`client-architecture.md` §10). With no `code`
    // the refusal is the gateway's, marked request or not.
    const context = new HttpContext().set(SERVICE_LIMITER, true);
    http
      .post(ASSISTANT, {}, { context, responseType: 'text' })
      .subscribe({ error: () => undefined });

    refuse((r) => r.url === ASSISTANT, {}, 'Too Many Requests');

    expect(windows.authenticated.remaining()).toBe(RATE_LIMIT_FALLBACK_SECONDS);
  });

  it('takes a code that is not a non-empty string for none', () => {
    const context = new HttpContext().set(SERVICE_LIMITER, true);
    http.post(ASSISTANT, {}, { context }).subscribe({ error: () => undefined });

    refuse((r) => r.url === ASSISTANT, {}, { ...BFF_REFUSAL, code: '' });

    expect(windows.authenticated.remaining()).toBe(RATE_LIMIT_FALLBACK_SECONDS);
  });

  it('still opens the window for a coded 429 on an unmarked request', () => {
    http.post(ASSISTANT, {}).subscribe({ error: () => undefined });

    refuse((r) => r.url === ASSISTANT, {}, BFF_REFUSAL);

    expect(windows.authenticated.remaining()).toBe(RATE_LIMIT_FALLBACK_SECONDS);
  });

  it("still opens the window for the gateway's 429 on such a request, by its Retry-After", () => {
    const context = new HttpContext().set(SERVICE_LIMITER, true);
    http.post(ASSISTANT, {}, { context }).subscribe({ error: () => undefined });

    refuse((r) => r.url === ASSISTANT);

    expect(windows.authenticated.remaining()).toBe(30);
  });

  it('opens the fallback window for an unmarked 429 with no Retry-After, as before', () => {
    http.post(ASSISTANT, {}).subscribe({ error: () => undefined });

    refuse((r) => r.url === ASSISTANT, {});

    expect(windows.authenticated.remaining()).toBe(RATE_LIMIT_FALLBACK_SECONDS);
  });

  it('closes the window when a later request in the same partition succeeds', () => {
    http.get(LISTING).subscribe({ error: () => undefined });
    refuse((r) => r.url === LISTING);
    expect(windows.catalogue.blocked()).toBe(true);

    // An answer means the limiter admitted the request, whatever wait the
    // gateway's refusal predicted.
    http.get(LISTING).subscribe();
    controller.expectOne(LISTING).flush([]);

    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('closes the window on a failure that is not a refusal', () => {
    http.get(LISTING).subscribe({ error: () => undefined });
    refuse((r) => r.url === LISTING);

    // A 503 comes from behind the limiter: the request was admitted, and the
    // service failed it afterwards.
    http.get(LISTING).subscribe({ error: () => undefined });
    controller.expectOne(LISTING).flush(null, { status: 503, statusText: 'Service Unavailable' });

    expect(windows.catalogue.blocked()).toBe(false);
  });

  it('leaves the window alone when the request got no answer at all', () => {
    http.get(LISTING).subscribe({ error: () => undefined });
    refuse((r) => r.url === LISTING);

    // Status 0 says nothing about the bucket, so closing the window on it would
    // release the action straight into another refusal.
    http.get(LISTING).subscribe({ error: () => undefined });
    controller.expectOne(LISTING).error(new ProgressEvent('error'));

    expect(windows.catalogue.blocked()).toBe(true);
  });

  it('does not let a success that was already in flight close a newer refusal', () => {
    // The first request's 200 arrives after the second was refused. It is
    // evidence about the bucket as it stood before the refusal.
    http.get(LISTING).subscribe();
    http.get(LISTING).subscribe({ error: () => undefined });

    const [first, second] = controller.match(LISTING);
    second.flush(null, {
      status: 429,
      statusText: 'Too Many Requests',
      headers: { 'Retry-After': '30' },
    });
    first.flush([]);

    expect(windows.catalogue.blocked()).toBe(true);
    expect(windows.catalogue.remaining()).toBe(30);
  });

  it('ignores a refusal from a host that is not the gateway', () => {
    // angular-oauth2-oidc reaches Keycloak through this same `HttpClient`, so
    // the token endpoint's own rate limiting would otherwise disable Get quote
    // and Publish.
    const keycloak = 'https://identity.example.test/realms/commerce/protocol/openid-connect/token';
    http.get(keycloak).subscribe({ error: () => undefined });

    refuse(keycloak);

    expect(windows.catalogue.blocked()).toBe(false);
    expect(windows.authenticated.blocked()).toBe(false);
  });
});
