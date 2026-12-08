import { EnvironmentProviders, inject, makeEnvironmentProviders, provideAppInitializer } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { provideOAuthClient } from 'angular-oauth2-oidc';
import { AuthService } from './auth.service';
import { NativeAuthStrategy } from './native-auth.strategy';
import { WebAuthStrategy } from './web-auth.strategy';

/**
 * Picks the strategy by platform; only such a factory may ask which platform it is
 * on (client-architecture.md §12). Both are registered and only the one picked is
 * constructed, so the web never reaches for the Keychain.
 */
export function provideAuth(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideOAuthClient(),
    WebAuthStrategy,
    NativeAuthStrategy,
    {
      provide: AuthService,
      useFactory: () =>
        Capacitor.isNativePlatform() ? inject(NativeAuthStrategy) : inject(WebAuthStrategy),
    },
    // Bootstrap waits on this promise, so `initialize()` must never reject.
    provideAppInitializer(() => inject(AuthService).initialize()),
  ]);
}
