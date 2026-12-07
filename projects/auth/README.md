# @alexander-shamray/blueprint-auth

Sign-in against the platform's realm behind one `AuthService`: a code flow with
silent renewal on the web, and the system browser with a refresh token in
secure storage under Capacitor. `@alexander-shamray/blueprint-core` is a peer
at exactly this version, and its README says how to install from GitHub
Packages.

```ts
import { authInterceptor, provideAuth } from '@alexander-shamray/blueprint-auth';

export const providers = [
  { provide: ENVIRONMENT, useValue: environment },
  provideHttpClient(
    withInterceptors([
      authInterceptor,
      rateLimitInterceptor,
      clientLogInterceptor,
      requestTimeoutInterceptor,
    ]),
  ),
  provideAuth(),
];
```

What the application supplies, because no package can:

- **`silent-refresh.html` beside `index.html`**, at the path
  `environment.auth.redirectUri` with that name after it. The web strategy
  renews in a hidden frame that lands there; copy `public/silent-refresh.html`
  from this repository.
- **The realm client's redirect URIs**, for the web origin, for the silent
  refresh page and for the native scheme.
- **The native scheme**, `environment.auth.nativeRedirectUri`, in the Android
  manifest's intent filter and the iOS URL types.
