// `$localize` is not loaded here: the unit-test builder runs the build target's
// `polyfills` before this file, and an import of the module here draws its
// "Direct import of '@angular/localize/init'" warning on every run.

// Ionic's web components are custom elements; registering them once here keeps
// every component test from doing it, and keeps a page test from silently
// rendering an empty <ion-content> that asserts nothing.
import { defineCustomElements } from '@ionic/core/loader';
import { TestBed } from '@angular/core/testing';
import { environment } from '@core/config/environment';
import { ENVIRONMENT } from '@core/config/environment.token';
import { beforeEach } from 'vitest';

// No binding is used: the import puts Ionic's gesture-controller chunk in the
// module registry before any test runs. `ion-router-outlet` reaches that chunk
// through a lazy `import()`, which can land after Vitest has torn a finished
// file's environment down. That is an `EnvironmentTeardownError`, and the run
// exits 1 with every test passing.
import '@ionic/core';

// A window that already holds Ionic's elements is another spec file's. Once a file in the worker
// has called `vi.resetModules()`, a later one evaluates a second Stencil runtime, and the old
// tags load their components against it: the render throws, Stencil only logs it, and the host
// stays empty under a passing test. `isolate` prevents it.
if (customElements.get('ion-app')) {
  throw new Error(
    'spec files share a window: "isolate" is off in angular.json, or --debug turned it off; ' +
      'debug one file at a time, with --include',
  );
}

// Awaited, because Stencil's bootstrap runs inside the promise and would
// otherwise still be in flight when the first test starts.
await defineCustomElements(window);

// With no component connected yet, Stencil's bootstrap emits `appload` from a
// 30 ms timer. A spec file that ends sooner is torn down first, and the emit on
// its dead window is an unhandled error: exit 1 with every test passing. The
// timeout is there so that an Ionic which stops emitting `appload` cannot hang
// the suite.
await new Promise<void>((resolve) => {
  window.addEventListener('appload', () => resolve(), { once: true });
  setTimeout(resolve, 500);
});

// jsdom has no layout and so no `ResizeObserver`, which `LoadUntilFullDirective` builds.
const unreported = (): void => undefined;
globalThis.ResizeObserver ??= class {
  readonly observe = unreported;
  readonly unobserve = unreported;
  readonly disconnect = unreported;
};

// The configuration `app.config.ts` provides, which a spec that resets the
// `TestBed` provides itself (client-architecture.md §21). The builder's
// `providersFile` would serve as well; a hook keeps the setup in one file.
beforeEach(() => {
  TestBed.configureTestingModule({ providers: [{ provide: ENVIRONMENT, useValue: environment }] });
});
