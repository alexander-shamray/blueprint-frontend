# @alexander-shamray/blueprint-core

The typed clients of the platform's gateway, and what every request to it
passes through: the error mapper, the rate-limit windows, the request timeout,
the client log and the command id. No screens.

## Install

GitHub Packages asks for a token with `read:packages` even for a public
package. In the consumer's `.npmrc`:

```ini
@alexander-shamray:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

Then, at an exact version:

```bash
npm install --save-exact @alexander-shamray/blueprint-core@<version>
```

The peers are the versions the package was built with, so the consumer moves
its Angular major in step with the package.

## Use

`ENVIRONMENT` has no default. Provide it, and list the interceptors in this
order:

```ts
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ENVIRONMENT,
  clientLogInterceptor,
  provideClientLog,
  rateLimitInterceptor,
  requestTimeoutInterceptor,
} from '@alexander-shamray/blueprint-core';

export const providers = [
  { provide: ENVIRONMENT, useValue: environment },
  provideHttpClient(
    withInterceptors([rateLimitInterceptor, clientLogInterceptor, requestTimeoutInterceptor]),
  ),
  provideClientLog(),
];
```

`requestTimeoutInterceptor` goes last, nearest the backend, so the others see
the error it ends a request with.

The wire types mirror one backend. A consumer whose backend adds an endpoint
declares that endpoint's types on its own side.
