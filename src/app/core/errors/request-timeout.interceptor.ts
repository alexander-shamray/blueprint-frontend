import { HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { throwError, timeout } from 'rxjs';

/**
 * How long a request may go with nothing heard of it: from the start, and then
 * since its last `HttpEvent` (`docs/client-architecture.md` §20). Longer than
 * the gateway's own deadline (backend `GatewayLimits.RequestTimeout`), so where
 * the gateway can be reached its 504, with its correlation id, arrives first.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Set on a request that states a bound of its own, in milliseconds. */
export const REQUEST_TIMEOUT = new HttpContextToken<number>(() => REQUEST_TIMEOUT_MS);

/**
 * Ends a request nobody answered. Without it an XHR or a `fetch` waits until
 * the operating system gives up on the connection, and a guard released only in
 * `next` or `error` stays held with nothing shown (#697).
 *
 * `each` is an idle bound: a request that reports no progress emits nothing
 * between `Sent` and its response, so for it the bound is a total one, and a
 * stream is cut only when it falls silent.
 *
 * It fails as `HttpClient` fails a request that reached nobody, an
 * `HttpErrorResponse` of status 0, so `mapError`, the streams' reconnection and
 * the other interceptors need no second shape. That holds for the interceptors
 * listed before this one, which is why it is listed last (`app.config.ts`).
 */
export const requestTimeoutInterceptor: HttpInterceptorFn = (request, next) =>
  next(request).pipe(
    timeout({
      each: request.context.get(REQUEST_TIMEOUT),
      with: () =>
        throwError(
          () =>
            new HttpErrorResponse({
              // The name is all a reader needs; the banner's words are not here.
              error: new DOMException('', 'TimeoutError'),
              status: 0,
              url: request.urlWithParams,
            }),
        ),
    }),
  );
