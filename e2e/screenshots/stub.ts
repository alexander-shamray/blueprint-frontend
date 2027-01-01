import { expect, type Page, type Request, type Route } from '@playwright/test';
import type { AssistantStatus } from '../../src/app/core/assistant/protocol';
import { GATEWAY, KEYCLOAK } from '../helpers';
import * as data from './fixtures';

/** A port of its own, so a dev server already running is neither photographed nor in the way. */
export const APP = 'http://localhost:5183';
const REALM = `${KEYCLOAK}/realms/commerce`;
const OPENID = '/realms/commerce/protocol/openid-connect';
/** Long enough that no renewal falls due while a page is drawn. */
const TOKEN_LIFE_S = 24 * 60 * 60;

const assistant: AssistantStatus = { enabled: true, provider: 'stub', model: 'stub', reason: null };

/** The gateway's answers, by method and path. What is not here fails the test that asked for it. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  'GET /api/v1/catalog/products': data.catalogue,
  [`GET /api/v1/catalog/products/${data.PRODUCT_ID}`]: data.product,
  'GET /api/v1/catalog/products/mine': data.ownProducts,
  'GET /api/v1/packing/orders': data.packingQueue,
  [`GET /api/v1/packing/orders/${data.PACKING_ID}`]: data.packingOrder,
  [`GET /api/v1/receipts/${data.DELIVERED_ID}`]: data.receipts,
  'POST /api/v1/orders': data.PLACED_ID,
  'POST /api/v1/orders/quote': data.quote,
  'GET /bff/v1/assistant': assistant,
  'GET /bff/v1/orders': data.orders,
  [`GET /bff/v1/orders/${data.DELIVERED_ID}`]: data.deliveredOrder,
  'GET /bff/v1/saved-address': data.address,
};

/** Unsigned, since the client decodes its tokens and leaves the signature to the hosts. */
function tokenOf(claims: Readonly<Record<string, unknown>>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.stub`;
}

/**
 * The whole platform as fixed data: the gateway's reads, and a realm that signs in the one user,
 * who holds every permission, without a page of its own. `unanswered` lists what no stub knew.
 */
export class StubbedPlatform {
  readonly unanswered: string[] = [];
  private nonce = '';

  constructor(private readonly page: Page) {}

  async install(): Promise<void> {
    await this.page.clock.setFixedTime(data.NOW);
    await this.page.route(
      (url) => url.protocol.startsWith('http') && url.origin !== APP,
      (route, request) => this.answer(route, request),
    );
  }

  async signIn(): Promise<void> {
    await this.page.goto('/tabs/account');
    await this.page.getByRole('button', { name: 'Sign in' }).click();
    await expect(this.page.getByRole('tab', { name: 'Publish' })).toBeVisible();
  }

  private answer(route: Route, request: Request): Promise<void> {
    const url = new URL(request.url());
    const headers = { 'access-control-allow-origin': '*' };
    const key = `${request.method()} ${url.pathname}`;

    if (url.origin === GATEWAY && Object.hasOwn(ANSWERS, key)) return route.fulfill({ headers, json: ANSWERS[key] });
    if (url.origin === GATEWAY && key === `GET /bff/v1/orders/${data.PLACED_ID}/events`) {
      const event = `id: 1\nevent: order\ndata: ${JSON.stringify(data.placedOrder)}\n\n`;
      return route.fulfill({ headers, contentType: 'text/event-stream', body: event });
    }
    if (url.origin === KEYCLOAK) {
      switch (key) {
        case 'GET /realms/commerce/.well-known/openid-configuration':
          return route.fulfill({ headers, json: this.discovery() });
        case `GET ${OPENID}/certs`:
          return route.fulfill({ headers, json: { keys: [] } });
        case `GET ${OPENID}/auth`:
          return this.authorise(route, url.searchParams);
        case `POST ${OPENID}/token`:
          return route.fulfill({ headers, json: this.tokens() });
      }
    }

    this.unanswered.push(`${key} at ${url.origin}`);
    return route.abort();
  }

  private discovery(): Readonly<Record<string, string>> {
    return {
      issuer: REALM,
      authorization_endpoint: `${KEYCLOAK}${OPENID}/auth`,
      token_endpoint: `${KEYCLOAK}${OPENID}/token`,
      jwks_uri: `${KEYCLOAK}${OPENID}/certs`,
      end_session_endpoint: `${KEYCLOAK}${OPENID}/logout`,
    };
  }

  /** Back to the application at once, at this suite's port and not the one the redirect URI names. */
  private authorise(route: Route, asked: URLSearchParams): Promise<void> {
    this.nonce = asked.get('nonce') ?? '';
    const back = new URL(APP);
    back.search = new URLSearchParams({ state: asked.get('state') ?? '', code: 'stub', iss: REALM }).toString();
    return route.fulfill({
      contentType: 'text/html',
      body: `<script>location.replace(${JSON.stringify(back.href)})</script>`,
    });
  }

  private tokens(): Readonly<Record<string, unknown>> {
    const iat = Date.parse(data.NOW) / 1000;
    const claims = { iss: REALM, sub: 'stub-user', preferred_username: 'demo', iat, exp: iat + TOKEN_LIFE_S };
    const permission = ['catalog:write', 'orders:write', 'orders:cancel', 'orders:fulfil'];
    return {
      access_token: tokenOf({ ...claims, permission }),
      id_token: tokenOf({ ...claims, aud: 'web-app', nonce: this.nonce }),
      token_type: 'Bearer',
      expires_in: TOKEN_LIFE_S,
      scope: 'openid profile email commerce-api',
    };
  }
}
