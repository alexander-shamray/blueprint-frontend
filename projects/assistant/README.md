# @alexander-shamray/blueprint-assistant

The assistant's wire protocol, its conversation client and its transport over
`HttpClient`, with no panel. `@alexander-shamray/blueprint-core` is a peer at
exactly this version, and its README says how to install from GitHub Packages
and how to provide `ENVIRONMENT`.

```ts
import { AssistantTransport } from '@alexander-shamray/blueprint-assistant';

const client = inject(AssistantTransport).client();
```

Its endpoints require a bearer, so the application lists an interceptor that
attaches one, such as `authInterceptor` from
`@alexander-shamray/blueprint-auth`.
