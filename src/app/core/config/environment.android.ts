import type { Environment } from './environment.model';

/**
 * A stack on the development machine, which the Android emulator reaches at
 * `10.0.2.2`. Use `npm run emulator:android`: a plain `cap sync` leaves the
 * cleartext keys off, and every call here fails (client-architecture.md §15).
 */
export const environment: Environment = {
  production: false,
  gatewayBaseUrl: 'http://10.0.2.2:5000',
  auth: {
    // Not the `10.0.2.2` alias: Compose pins Keycloak's `KC_HOSTNAME` to
    // `localhost:8080`, so a login page served at the alias would post its form
    // to the emulator itself. `adb reverse tcp:8080 tcp:8080` makes this address
    // the host's (docs/testing.md).
    issuer: 'http://localhost:8080/realms/commerce',
    webClientId: 'web-app',
    nativeClientId: 'mobile-app',
    // Unused on a device, where the native strategy reads `nativeRedirectUri`;
    // `Environment` is one shape for both platforms.
    redirectUri: 'http://10.0.2.2:5173/',
    nativeRedirectUri: 'blueprint://auth/callback',
    scope: 'openid profile email commerce-api',
  },
};
