import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from './auth.service';
import { authInterceptor } from './auth.interceptor';

class StubAuth {
  token = 'the-token';
  renewing: Promise<void> | null = null;
  accessToken = () => this.token;
  renewal = () => this.renewing;
}

describe('authInterceptor', () => {
  let http: HttpClient;
  let controller: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useClass: StubAuth },
      ],
    });

    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
  });

  afterEach(() => controller.verify());

  it('attaches the bearer token to gateway requests', () => {
    http.get('http://localhost:5000/api/v1/orders').subscribe();

    expect(controller.expectOne('http://localhost:5000/api/v1/orders').request.headers.get('Authorization')).toBe(
      'Bearer the-token',
    );
  });

  it('holds a gateway request for a renewal, and sends it with the renewed token', async () => {
    const auth = TestBed.inject(AuthService) as unknown as StubAuth;
    let renewed!: () => void;
    auth.renewing = new Promise((resolve) => (renewed = resolve));

    http.get('http://localhost:5000/api/v1/orders').subscribe();
    controller.expectNone('http://localhost:5000/api/v1/orders');

    auth.token = 'renewed';
    renewed();
    await auth.renewing;
    await Promise.resolve();

    expect(controller.expectOne('http://localhost:5000/api/v1/orders').request.headers.get('Authorization')).toBe(
      'Bearer renewed',
    );
  });

  it('does not hold a request to Keycloak, which the renewal itself waits for', () => {
    (TestBed.inject(AuthService) as unknown as StubAuth).renewing = new Promise(() => undefined);
    http.get('http://localhost:8080/realms/commerce/protocol/openid-connect/token').subscribe();
    controller.expectOne('http://localhost:8080/realms/commerce/protocol/openid-connect/token');
  });

  it('attaches nothing to the Keycloak host', () => {
    // The library's calls to Keycloak go through this same `HttpClient`, and
    // Keycloak is not an audience of the platform's token.
    http.get('http://localhost:8080/realms/commerce/protocol/openid-connect/token').subscribe();

    expect(
      controller
        .expectOne('http://localhost:8080/realms/commerce/protocol/openid-connect/token')
        .request.headers.has('Authorization'),
    ).toBe(false);
  });

  it('attaches nothing to a host that merely starts with the same characters', () => {
    http.get('http://localhost:50001/api/v1/orders').subscribe();

    expect(controller.expectOne('http://localhost:50001/api/v1/orders').request.headers.has('Authorization')).toBe(
      false,
    );
  });
});
