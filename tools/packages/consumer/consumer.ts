// Linked in the process: the packages are partially compiled, as a library is published.
import '@angular/compiler';
import assert from 'node:assert/strict';
import { HttpClient, HttpEvent, HttpRequest, HttpResponse } from '@angular/common/http';
import { Injector, runInInjectionContext } from '@angular/core';
import { AssistantTransport } from '@alexander-shamray/blueprint-assistant';
import { AuthService, authInterceptor } from '@alexander-shamray/blueprint-auth';
import { ENVIRONMENT, Environment, OrderingApi } from '@alexander-shamray/blueprint-core';
import { firstValueFrom, Observable, of } from 'rxjs';

const environment: Environment = {
  production: true,
  gatewayBaseUrl: 'https://gateway.consumer.test',
  auth: {
    issuer: 'https://keycloak.consumer.test/realms/commerce',
    webClientId: 'web-app',
    nativeClientId: 'mobile-app',
    redirectUri: 'https://app.consumer.test/',
    nativeRedirectUri: 'consumer://auth/callback',
    scope: 'openid',
  },
};

const posted: string[] = [];
const injector = Injector.create({
  providers: [
    { provide: ENVIRONMENT, useValue: environment },
    { provide: AuthService, useValue: { accessToken: () => 'token' } },
    {
      provide: HttpClient,
      useValue: {
        post: (url: string) => {
          posted.push(url);
          return of(null);
        },
      },
    },
    { provide: OrderingApi, useClass: OrderingApi, deps: [] },
    { provide: AssistantTransport, useClass: AssistantTransport, deps: [] },
  ],
});

/** The `Authorization` header a request to `url` leaves the auth package with. */
async function authorization(url: string): Promise<string | null> {
  let sent: string | null = null;
  const next = (request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> => {
    sent = request.headers.get('Authorization');
    return of(new HttpResponse({ status: 204 }));
  };
  await firstValueFrom(
    runInInjectionContext(injector, () => authInterceptor(new HttpRequest('GET', url), next)),
  );
  return sent;
}

// One `ENVIRONMENT` across the three: each package reads the value given to core's token.
await firstValueFrom(injector.get(OrderingApi).cancel('o1', 'customer_request'));
assert.deepEqual(posted, ['https://gateway.consumer.test/api/v1/orders/o1/cancel']);
const { base } = injector.get(AssistantTransport);
assert.equal(base, 'https://gateway.consumer.test/bff/v1/assistant');
assert.equal(await authorization('https://gateway.consumer.test/api/v1/orders'), 'Bearer token');
assert.equal(await authorization('https://elsewhere.test/api/v1/orders'), null);
console.log('the three packages compile and run in a consumer');
