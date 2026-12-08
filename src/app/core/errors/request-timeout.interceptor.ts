import { HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { throwError, timeout } from 'rxjs';

/**
 * How long a request may go unheard of (`client-architecture.md` §20). Longer
 * than the gateway's own deadline (backend `GatewayLimits.RequestTimeout`), so
 * a gateway that can be reached answers its 504 first, with a correlation id.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Set on a request that states a bound of its own, in milliseconds. */
export const REQUEST_TIMEOUT = new HttpContextToken<number>(() => REQUEST_TIMEOUT_MS);

/**
 * Ends a request nobody answered, which would hold every guard released only in
 * `next` or `error`. It fails as `HttpClient` fails one that reached nobody,
 * with status 0, so no caller meets a second shape (`client-architecture.md` §20).
 */
export const requestTimeoutInterceptor: HttpInterceptorFn = (request, next) =>
  next(request).pipe(
    timeout({
      // A bound on silence between events, so a stream that still reports
      // progress is never cut.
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
