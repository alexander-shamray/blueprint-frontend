import {
  EnvironmentProviders,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
} from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { ClientLog, pathOf } from './client-log';

/**
 * Records each completed navigation by its path alone, because the OAuth return
 * lands on `/?code=…&state=…`. Requests are recorded by `clientLogInterceptor`,
 * which is listed with the other interceptors and not provided here.
 */
export function provideClientLog(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideAppInitializer(() => {
      const log = inject(ClientLog);
      inject(Router)
        .events.pipe(filter((event) => event instanceof NavigationEnd))
        .subscribe((event) =>
          log.record({ kind: 'navigation', path: pathOf(event.urlAfterRedirects) }),
        );
    }),
  ]);
}
