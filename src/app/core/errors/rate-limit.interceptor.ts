import {
  HttpContextToken,
  HttpErrorResponse,
  HttpInterceptorFn,
  HttpResponse,
} from '@angular/common/http';
import { inject } from '@angular/core';
import { tap } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { isGatewayUrl, isPublicCatalogueRead } from '../config/gateway-url';
import { mapError } from './error-mapper';
import { RateLimitWindows } from './rate-limit';

/**
 * Set on a request whose service behind the gateway has a limiter of its own,
 * as the BFF's assistant does. Its 429 carries a problem `code`, the gateway's
 * never does, and it opens no window here (`client-architecture.md` §10).
 */
export const SERVICE_LIMITER = new HttpContextToken<boolean>(() => false);

/**
 * The `code` of a problem body, whichever form `HttpClient` left it in: parsed
 * for a JSON request, text for one asking `responseType: 'text'`, as every
 * assistant request does. Anything that is not a non-empty string is none.
 */
function problemCode(body: unknown): string | null {
  let parsed = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const code: unknown = (parsed as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? code : null;
}

/**
 * Opens and closes the rate-limit windows from what the gateway answers. Not
 * left to the pages, because a refusal one page provokes has to disable the
 * actions of every page on the same bucket (`client-architecture.md` §10).
 */
export const rateLimitInterceptor: HttpInterceptorFn = (request, next) => {
  const { gatewayBaseUrl } = inject(ENVIRONMENT);
  if (!isGatewayUrl(request.url, gatewayBaseUrl)) return next(request);

  const window = inject(RateLimitWindows).forPartition(
    isPublicCatalogueRead(request.method, request.url, gatewayBaseUrl)
      ? 'catalogue'
      : 'authenticated',
  );

  // Read before the request goes out, so a response that lands after some
  // other request was refused cannot close a window it never saw.
  const epoch = window.epoch;

  return next(request).pipe(
    tap({
      next: (event) => {
        // A response means the limiter admitted this request. Keeping the
        // action disabled for the rest of the window would be this client
        // enforcing a limit the gateway is not.
        if (event instanceof HttpResponse) window.close(epoch);
      },
      error: (error: unknown) => {
        if (!(error instanceof HttpErrorResponse)) return;

        // A network failure, a timeout or a CORS rejection says nothing about
        // the bucket, and closing the window on it would release the action
        // straight into another refusal.
        if (error.status === 0) return;

        // The service's own refusal, so the gateway admitted the request. Told
        // by its `code` and not by a missing `Retry-After`, which the gateway's
        // own 429 can lose on the way.
        if (
          error.status === 429 &&
          request.context.get(SERVICE_LIMITER) &&
          problemCode(error.error) !== null
        ) {
          window.close(epoch);
          return;
        }

        // `mapError` owns the `Retry-After` parsing and its fallback. A second
        // parse here would let the banner and the countdown disagree about how
        // long the wait is.
        const mapped = mapError(error);
        if (mapped.kind === 'rateLimited') window.open(mapped);
        else window.close(epoch);
      },
    }),
  );
};
