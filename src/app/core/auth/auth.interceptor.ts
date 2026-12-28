import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { ENVIRONMENT, isGatewayUrl } from '@alexander-shamray/blueprint-core';
import { from, switchMap } from 'rxjs';
import { AuthService } from './auth.service';

/**
 * Attaches the bearer to gateway requests and to nothing else (spec §4.3): a token
 * sent to another host is leaked to it. `isGatewayUrl`, not a bare `startsWith`,
 * because `http://localhost:5000` is a prefix of `http://localhost:50001`.
 */
export const authInterceptor: HttpInterceptorFn = (request, next) => {
  if (!isGatewayUrl(request.url, inject(ENVIRONMENT).gatewayBaseUrl)) return next(request);

  const auth = inject(AuthService);
  const send = () => {
    const token = auth.accessToken();
    return next(token ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : request);
  };

  const renewal = auth.renewal?.() ?? null;
  return renewal === null ? send() : from(renewal).pipe(switchMap(send));
};
