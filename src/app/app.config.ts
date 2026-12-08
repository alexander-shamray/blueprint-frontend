import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
  inject,
  isDevMode,
  provideAppInitializer,
} from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, RouteReuseStrategy } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { Capacitor } from '@capacitor/core';
import { IonicRouteStrategy, provideIonicAngular } from '@ionic/angular';
import { routes } from './app.routes';
import { authInterceptor } from '@core/auth/auth.interceptor';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { requestTimeoutInterceptor } from '@core/errors/request-timeout.interceptor';
import { provideAuth } from '@core/auth/auth.providers';
import { CartOwnership } from '@core/cart/cart-ownership';
import { CartStore } from '@core/cart/cart.store';
import { AppearanceStore } from '@core/theme/appearance.store';
import { environment } from '@core/config/environment';
import { ENVIRONMENT } from '@core/config/environment.token';
import { serviceWorkerEnabled } from '@core/config/service-worker';
import { ShellUpdates } from '@core/config/shell-updates';
import { clientLogInterceptor } from '@core/log/client-log.interceptor';
import { provideClientLog } from '@core/log/client-log.providers';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    // A build configuration in `angular.json` may replace the module this value
    // comes from, which is how each build gets its own hosts.
    { provide: ENVIRONMENT, useValue: environment },
    // Without it an unhandled rejection, or an error thrown outside Angular, does
    // not reach `ErrorHandler`.
    provideBrowserGlobalErrorListeners(),
    provideIonicAngular(),
    // `provideIonicAngular()` does not install this. Angular's default strategy
    // ignores route params, so going from `placed/A` to `placed/B` would keep the
    // first order's page instance (client-architecture.md §12).
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
    provideRouter(routes),
    // The first three may stand in any order, since none reads what another
    // writes on the request. `requestTimeoutInterceptor` is last, nearest the
    // backend, so that the others see the error it ends a request with, and a
    // command nobody answered is logged (client-architecture.md §20).
    provideHttpClient(
      withInterceptors([
        authInterceptor,
        rateLimitInterceptor,
        clientLogInterceptor,
        requestTimeoutInterceptor,
      ]),
    ),
    provideAuth(),
    provideClientLog(),
    // The promise is returned so that bootstrap waits for it. Otherwise the tab
    // badge starts at nought, and a change made before the read lands is stored
    // over the cart not yet read. Ownership is judged after the restore, or the
    // stored basket would refill one that a sign-in had just emptied.
    provideAppInitializer(() => {
      const ownership = inject(CartOwnership);
      return inject(CartStore)
        .restore()
        .then(() => ownership.follow());
    }),
    // On the web `index.html` has already applied the stored choice. On native the
    // choice is not in localStorage, so this is where it is first read, and
    // returning the promise has it read before the first screen is built.
    provideAppInitializer(() => inject(AppearanceStore).restore()),
    // The worker keeps the shell for offline and nothing the platform answers;
    // `src/ngsw-config.json` is the cache boundary (client-architecture.md §16).
    // It is registered once the app is stable, or after 30 seconds, so that its
    // install does not compete with the first screen.
    provideServiceWorker('ngsw-worker.js', {
      enabled: serviceWorkerEnabled(isDevMode(), Capacitor.isNativePlatform()),
      registrationStrategy: 'registerWhenStable:30000',
    }),
    // Nothing else injects it, so it is constructed here. It takes a newer shell
    // at a navigation to the products tab with nobody signed in
    // (client-architecture.md §16).
    provideAppInitializer(() => void inject(ShellUpdates)),
  ],
};
