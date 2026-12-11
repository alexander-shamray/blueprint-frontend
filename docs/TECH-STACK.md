# Tech stack

The technical profile of this repository: what it is written in, what it is
built with, what it speaks and how it is checked. Versions are not restated
here: [`package.json`](../package.json) owns every pin, exact and with its
lockfile. What the client does for its users is [`FEATURES.md`](FEATURES.md),
and why each piece is shaped as it is lives in
[`docs/client-architecture.md`](client-architecture.md).

## Languages

- **TypeScript** for the application, its packages and the e2e suites
  ([`src/`](../src/), [`projects/`](../projects/), [`e2e/`](../e2e/)).
- **HTML and CSS** in Angular templates, inline in every component but the
  root shell, and Ionic's theme variables ([`src/theme/`](../src/theme/),
  [`src/styles.css`](../src/styles.css); [`docs/style-guide.md`](style-guide.md)).
- **Python** for the CI gates and repository tools
  ([`.github/`](../.github/), [`tools/`](../tools/)), and **Bash** for the
  harness scripts ([`.claude/scripts/`](../.claude/scripts/)).
- **Gradle with Kotlin, and Swift Package Manager**, in the committed native
  shells ([`android/`](../android/), [`ios/`](../ios/)).

## Frameworks and libraries

Each is a dependency in [`package.json`](../package.json).

- **Angular**: standalone components, zoneless change detection, signals,
  the router, reactive forms, `HttpClient` and functional interceptors and
  guards ([`src/app/app.config.ts`](../src/app/app.config.ts)).
- **`@angular/service-worker`**: the installable shell
  ([`src/ngsw-config.json`](../src/ngsw-config.json)).
- **`@angular/localize`**: marked strings and one shipped locale
  ([`src/locale/`](../src/locale/)).
- **Ionic** for Angular: tabs, page stacks and mobile UI components.
- **Capacitor**: the Android and iOS shells, with the App, Browser, Camera
  and Preferences plugins and a secure-storage plugin for the native refresh
  token ([`capacitor.config.ts`](../capacitor.config.ts)).
- **`angular-oauth2-oidc`**: the web code flow and silent renewal
  ([`web-auth.strategy.ts`](../src/app/core/auth/web-auth.strategy.ts)).
- **RxJS**: HTTP and genuine event streams; state is signals
  ([`docs/style-guide.md`](style-guide.md), *Settled choices*).
- **ng-packagr**: builds the published npm packages
  ([`projects/`](../projects/)).

## Protocols

- **HTTP/REST** to the platform through its gateway, beside the realm's
  OpenID Connect calls and the image upload's signed `PUT` to the object
  store ([`src/app/core/api/`](../src/app/core/api/); `client-architecture.md`
  §11).
- **OAuth 2.0 and OpenID Connect** against Keycloak: authorisation code with
  PKCE on the web, the system browser and a custom-scheme redirect on native,
  bearer tokens attached by an interceptor
  ([`src/app/core/auth/`](../src/app/core/auth/); `client-architecture.md` §2
  and §15).
- **Server-sent events** for the order status, parsed over `HttpClient`
  ([`sse.ts`](../src/app/core/api/sse.ts),
  [`order-events.ts`](../src/app/core/api/order-events.ts)).
- **Problem Details** error bodies, mapped by status and meaning
  ([`problem-details.ts`](../src/app/core/errors/problem-details.ts)).
- **HTTP semantics the client honours**: `Retry-After`, idempotency keyed on
  a command id, and a correlation id readable through CORS
  (`client-architecture.md` §4 and §10).
- **OpenAPI**: the backend's documents are what the wire types are held to
  ([`e2e/wire-drift.ts`](../e2e/wire-drift.ts)).
- **The assistant protocol**, a streamed conversation over the BFF, pinned by
  golden files ([`src/app/core/assistant/`](../src/app/core/assistant/);
  `client-architecture.md` §19).
- **Model Context Protocol**: the local code index is served to the agent
  over MCP ([`.mcp.json`](../.mcp.json)).

## Data, storage and messaging

The client holds no database; the platform's stores and broker are the
backend's. On the device it keeps only:

- **Capacitor Preferences and `localStorage`** for the cart, keyed to its
  customer ([`cart.persistence.ts`](../src/app/core/cart/cart.persistence.ts)).
- **Secure storage** for the native refresh token
  ([`native-auth.strategy.ts`](../src/app/core/auth/native-auth.strategy.ts)).
- **The service worker's cache** for the application shell, and never for an
  API response (`client-architecture.md` §16).
- **Direct upload to the object store** for product images, through a URL
  the BFF issues ([`product-images.api.ts`](../src/app/core/api/product-images.api.ts)).

## Infrastructure and containers

- **Docker Compose**: the e2e, journey and game-day suites run against the
  backend's Compose stack, started in CI
  ([`ci.yml`](../.github/workflows/ci.yml),
  [`game-day.yml`](../.github/workflows/game-day.yml)).
- **Gradle and Xcode** builds of the native shells in CI, on Linux and macOS
  runners.
- **GitHub Packages** as the npm registry the packages publish to
  ([`publish-packages.yml`](../.github/workflows/publish-packages.yml)).

## Observability

- **Client log interceptor** recording each gateway command's outcome and
  every other gateway failure, with the correlation id the gateway returns
  ([`client-log.interceptor.ts`](../src/app/core/log/client-log.interceptor.ts)).

## Testing

[`docs/testing.md`](testing.md) owns what a checkout needs for each.

- **Vitest** with jsdom and V8 coverage for unit and component specs, beside
  the file each covers.
- **Playwright** for the e2e smoke, a full fulfilment journey, the assistant
  and publishing flows, sharded in CI ([`e2e/`](../e2e/),
  [`playwright.config.ts`](../playwright.config.ts)).
- **axe-core** accessibility scans in a real browser
  ([`e2e/a11y.spec.ts`](../e2e/a11y.spec.ts)).
- **Contract-drift tests** of the wire types against the backend's OpenAPI
  ([`e2e/wire-drift.spec.ts`](../e2e/wire-drift.spec.ts)).
- **Game days**: failures caused on the running stack, and the app's response
  and recovery checked ([`e2e/game-day/`](../e2e/game-day/)).
- **Architecture as tests**: import boundaries, i18n coverage, lint coverage
  and the Content-Security-Policy are specs
  ([`boundaries.spec.ts`](../src/app/core/boundaries.spec.ts),
  [`csp.spec.ts`](../src/app/core/config/csp.spec.ts)).
- **Python `unittest`** suites for the gates and tools that carry one.

## CI/CD and quality gates

[`ci.yml`](../.github/workflows/ci.yml) and
[`gates.yml`](../.github/workflows/gates.yml) hold the jobs;
`client-architecture.md` §14 owns what each runs.

- **GitHub Actions** for the web build, the native shells, the e2e suites,
  the audit and the harness suite, whose jobs and runners §14 owns
  ([`tools/harness-slices/`](../tools/harness-slices/)).
- **ESLint** with `angular-eslint` and `typescript-eslint`, including the
  import boundaries and the template accessibility set
  ([`eslint.config.js`](../eslint.config.js)); **Prettier** for layout
  ([`.prettierrc`](../.prettierrc)).
- **Supply chain**: the build policy [`CLAUDE.md`](../CLAUDE.md) states and
  §14 argues, lockfile entries held to their registry, and Dependabot
  ([`tools/lockfile-check/`](../tools/lockfile-check/),
  [`.github/dependabot.yml`](../.github/dependabot.yml)).
- **Release check** refusing a production bundle with placeholder hosts or
  a script its CSP would block ([`tools/release-check/`](../tools/release-check/)).
- **Repository gates**, each defending one stated claim: closure, commit form,
  comment budget and prose width, duplication ratchet, harness drift, issue
  forms, plan size and workflow lint, each with a README under
  [`.github/`](../.github/).
- **Selective e2e** decided by a deny-by-default path list
  ([`tools/e2e-reach/`](../tools/e2e-reach/)), and a **red `main`** re-run once
  and filed ([`.github/main-red/`](../.github/main-red/)).

## Architecture and engineering practices

- **Standalone, zoneless, signal-based Angular**, in the forms
  [`docs/style-guide.md`](style-guide.md)'s *Settled choices* owns.
- **Layered slices**: features never import each other and `core` knows no
  screens, a lint failure rather than a review comment
  ([`eslint.config.js`](../eslint.config.js),
  [`boundaries.spec.ts`](../src/app/core/boundaries.spec.ts)).
- **Strategy behind interfaces**: one `AuthService` over web and native
  strategies, chosen by a provider factory
  ([`auth.providers.ts`](../src/app/core/auth/auth.providers.ts)).
- **Interceptor pipeline** for auth, rate limits, timeouts and logging
  ([`src/app/core/errors/`](../src/app/core/errors/),
  [`src/app/core/log/`](../src/app/core/log/)).
- **Injected configuration** through tokens, so the core is packageable
  ([`src/app/core/config/`](../src/app/core/config/); `client-architecture.md`
  §21).
- **Decision records**: one numbered argument per decision, and a section
  recording where the design spec proved wrong
  ([`docs/client-architecture.md`](client-architecture.md) §12).
- **Change-locality contract**: change classes, touch sets and one owner per
  fact ([`docs/change-locality.md`](change-locality.md)).

## Developer tooling and AI-agent harness

The repository is worked by Claude Code agents under a harness shared with its
sibling repositories and synced from `blueprint-harness`.

- **Slash commands** for branching, committing, pull requests, review rounds,
  shipping, style passes, sweeps, dependency landing and dispatch
  ([`.claude/commands/`](../.claude/commands/)).
- **Subagents** for review and audits, read-only by their tool lists
  ([`.claude/agents/`](../.claude/agents/)).
- **Hooks** guarding git arguments and edit targets, and keeping the code
  index fresh ([`.claude/hooks/`](../.claude/hooks/)).
- **A local hybrid code index** served over MCP
  ([`.claude/skills/codebase-index/`](../.claude/skills/codebase-index/)).
- **Managed-file drift checks** against the hashes in
  [`.harness/manifest.json`](../.harness/manifest.json).
- **Token-usage reporting** behind a plan to cut a session's cost
  ([`tools/token-usage/`](../tools/token-usage/),
  [`docs/token-plan.md`](token-plan.md)).

## Skills demonstrated

- **Client architecture against a distributed backend**: idempotent
  commands, event streams, lagging projections, problem details and rate
  limits, each handled from the backend's stated contract.
- **Security and identity**: OIDC on web and native, short-lived tokens,
  permission guards, a Content-Security-Policy held by a spec, and no
  secrets in the client.
- **Cross-platform delivery**: one codebase shipped as an installable web
  application and as Android and iOS apps.
- **Testing strategy**: unit, component, end-to-end, accessibility, contract
  drift and game days, each stating what a pass proves.
- **Library design**: core cut into npm packages with injected configuration
  and a consumer check ([`tools/packages/`](../tools/packages/)).
- **CI/CD and supply-chain hygiene**: exact pins, an audited clean install,
  lockfile provenance and gates that each defend one claim.
- **Engineering process**: decision records, a written change contract and
  guarded, reviewable AI-agent automation.
- **Accessibility and internationalisation**: automated axe scans and every
  user-facing string marked for translation.
