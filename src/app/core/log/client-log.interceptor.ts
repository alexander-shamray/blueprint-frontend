import { HttpErrorResponse, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { tap } from 'rxjs';
import { ENVIRONMENT } from '../config/environment.token';
import { isGatewayUrl } from '../config/gateway-url';
import { mapError } from '../errors/error-mapper';
import { ClientLog, pathOf } from './client-log';

/**
 * Records each gateway command's outcome, and every other gateway failure
 * (client-architecture.md §10). Keycloak's token calls and the object store's
 * signed `PUT` pass through this `HttpClient` too, and are not recorded at all.
 */
export const clientLogInterceptor: HttpInterceptorFn = (request, next) => {
  if (!isGatewayUrl(request.url, inject(ENVIRONMENT).gatewayBaseUrl)) return next(request);

  const log = inject(ClientLog);
  const path = pathOf(request.url);
  const commandId = commandIdOf(request.body);

  return next(request).pipe(
    tap({
      next: (event) => {
        if (!(event instanceof HttpResponse) || commandId === null) return;
        log.record({
          kind: 'command',
          method: request.method,
          path,
          commandId,
          outcome: 'accepted',
          status: event.status,
        });
      },
      error: (error: unknown) => {
        if (!(error instanceof HttpErrorResponse)) return;
        const mapped = mapError(error);
        const correlationId = mapped.correlationId;
        if (commandId !== null) {
          log.record({
            kind: 'command',
            method: request.method,
            path,
            commandId,
            outcome: mapped.kind,
            status: error.status,
            ...(correlationId === undefined ? {} : { correlationId }),
          });
        } else {
          log.record({
            kind: 'failure',
            method: request.method,
            path,
            status: error.status,
            errorKind: mapped.kind,
            ...(correlationId === undefined ? {} : { correlationId }),
          });
        }
      },
    }),
  );
};

/**
 * The id that marks a body as a command's. Nothing else is read from a body, so
 * an address, a name or a price never reaches the log.
 */
function commandIdOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('commandId' in body)) return null;
  return typeof body.commandId === 'string' ? body.commandId : null;
}
