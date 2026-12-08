import type { Environment } from './environment.model';

/**
 * The backend's Compose stack owns these hosts (client-architecture.md §11):
 * `gateway.yml` port 5000 and the CORS origin 5173, `infrastructure.yml`
 * Keycloak's 8080, and `realm-export.json` the redirect URIs it admits.
 */
export const environment: Environment = {
  production: false,
  gatewayBaseUrl: 'http://localhost:5000',
  auth: {
    issuer: 'http://localhost:8080/realms/commerce',
    webClientId: 'web-app',
    nativeClientId: 'mobile-app',
    redirectUri: 'http://localhost:5173/',
    nativeRedirectUri: 'blueprint://auth/callback',
    scope: 'openid profile email commerce-api',
  },
};
