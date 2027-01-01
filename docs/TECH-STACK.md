# Tech stack

What this client is written in, built with and checked by, and where each
piece shows. Versions are not restated here:
[`package.json`](../package.json) owns every npm pin. What the client does is
[`FEATURES.md`](FEATURES.md)'s, and why it is shaped as it is belongs to
[`client-architecture.md`](client-architecture.md) (§N below).

## Languages

- **TypeScript** for the application, its packages and the browser suites
  ([`src/`](../src/), [`projects/`](../projects/), [`e2e/`](../e2e/)).
- **HTML and CSS** in Angular templates, inline in every component but the
  root shell, over Ionic's theme variables
  ([`src/theme/variables.css`](../src/theme/variables.css),
  [`style-guide.md`](style-guide.md)).
- **Python** for the CI gates and the repository's tools
  ([`.github/`](../.github/), [`tools/`](../tools/)), and **Bash** beside it
  for the agent harness ([`.claude/scripts/`](../.claude/scripts/)).
- **Kotlin and Swift** in the thin native shells, built by Gradle and by Xcode
  with Swift Package Manager ([`android/`](../android/), [`ios/`](../ios/)).

## Frameworks and libraries

- **Angular**: standalone components, zoneless change detection, signals, the
  router, reactive forms, and `HttpClient` with functional interceptors and
  guards ([`app.config.ts`](../src/app/app.config.ts),
  [`app.routes.ts`](../src/app/app.routes.ts)).
- **`@angular/service-worker`** for the installable web shell
  ([`ngsw-config.json`](../src/ngsw-config.json), §16).
- **`@angular/localize`** for marked strings, with one locale shipped and no
  translation yet ([`src/locale/`](../src/locale/), §17).
- **Ionic** for the tabs, the page stacks and the mobile components
  ([`tabs.page.ts`](../src/app/tabs/tabs.page.ts)).
- **Capacitor** for the Android and iOS shells, with its App, Browser, Camera,
  Keyboard and Preferences plugins and a secure-storage plugin
  ([`capacitor.config.ts`](../capacitor.config.ts), §15).
- **`angular-oauth2-oidc`** for the web sign-in and its silent renewal
  ([`web-auth.strategy.ts`](../src/app/core/auth/web-auth.strategy.ts), §2).
- **RxJS** for HTTP and genuine event streams; state is signals
  ([`style-guide.md`](style-guide.md), *Settled choices*).
- **ng-packagr** for the npm packages cut from core
  ([`projects/`](../projects/), §21).

## Protocols

- **HTTP and JSON** through the platform's gateway. Two kinds of call go
  elsewhere: OpenID Connect to the realm, and an image's signed `PUT` to the
  object store ([`src/app/core/api/`](../src/app/core/api/), §11).
- **OAuth 2.0 and OpenID Connect** against Keycloak: an authorisation code
  with PKCE on both platforms, in the page on the web and in the system
  browser on native, with a custom-scheme return
  ([`src/app/core/auth/`](../src/app/core/auth/), §2, §15).
- **Server-sent events**, read through `HttpClient` so that the interceptors
  stay on the request, for an order's status and the assistant's replies
  ([`sse.ts`](../src/app/core/api/sse.ts), §12, §19).
- **Problem Details** for errors, told apart by status and `code` and never by
  prose ([`error-mapper.ts`](../src/app/core/errors/error-mapper.ts), §5).
- **HTTP semantics the client honours**: `Retry-After`, retries made safe by a
  command id, and the correlation id carried in a problem body (§4, §10).
- **OpenAPI**: the wire types of Catalog and Ordering are held to the documents
  those services publish. The BFF publishes none, so its types are not
  ([`wire-drift.ts`](../e2e/wire-drift.ts), §14).
- **The assistant protocol**, a streamed conversation with tools the client
  runs, pinned by golden files copied from the backend
  ([`src/app/core/assistant/`](../src/app/core/assistant/), §19).
- **Model Context Protocol** for development only: it serves the local code
  index to the coding agent ([`.mcp.json`](../.mcp.json)).

## Data, storage and messaging

The client has no database and no broker; those are the backend's. What it
keeps on a device is small:

- **Capacitor Preferences**, which is `localStorage` on the web, for the cart
  and its owner, the chosen appearance and the assistant's acknowledged notice
  ([`cart.persistence.ts`](../src/app/core/cart/cart.persistence.ts),
  [`appearance.store.ts`](../src/app/core/theme/appearance.store.ts)).
- **The device's secure storage** for the native refresh token; the web keeps
  its tokens in memory
  ([`native-auth.strategy.ts`](../src/app/core/auth/native-auth.strategy.ts),
  §2).
- **`sessionStorage`** for what a sign-in redirect must survive and for the
  tab's assistant conversation id (§2, §19).
- **The service worker's cache** for the application shell, never for an
  answer from the platform (§16).

## Infrastructure and containers

- **Docker Compose**: the browser suites run against the backend's own stack,
  which CI starts ([`ci.yml`](../.github/workflows/ci.yml), §14). This
  repository builds no container image of its own.
- **Gradle and Xcode builds** of both shells in CI. Android compiles to a debug
  APK and iOS to an unsigned simulator build; no job signs or ships a store
  release (§12, §14).
- **GitHub Packages** as the npm registry for the packages, published by hand
  ([`publish-packages.yml`](../.github/workflows/publish-packages.yml), §21).

## Observability

- **A client log** of each command's outcome, every other gateway failure and
  each navigation, with the correlation id where the answer carries one
  ([`client-log.interceptor.ts`](../src/app/core/log/client-log.interceptor.ts),
  §10).
- It writes to the console. It is a port with one adapter, which is where a
  vendor's or OpenTelemetry's would go; neither is built (§10).

## Testing

[`testing.md`](testing.md) owns what each suite needs.

- **Vitest** on jsdom for unit and component specs, each beside the file it
  covers, with a V8 coverage floor ([`angular.json`](../angular.json), §14).
- **Playwright** against the real stack in Chromium, WebKit and a phone
  profile: the shopping smoke, one order followed to delivery, publishing,
  search, the packing queue and the assistant ([`e2e/`](../e2e/),
  [`playwright.config.ts`](../playwright.config.ts)).
- **axe-core** over every route in both palettes, failing on serious and
  critical violations ([`a11y.spec.ts`](../e2e/a11y.spec.ts), §14).
- **Contract drift**: the wire types against the backend's OpenAPI, and the
  assistant's golden files against the backend's
  ([`wire-drift.spec.ts`](../e2e/wire-drift.spec.ts),
  [`assistant-drift.spec.ts`](../e2e/assistant-drift.spec.ts)).
- **Game days**: a failure is caused on the running stack, and the app's answer
  and its recovery are checked. They are started by hand
  ([`e2e/game-day/`](../e2e/game-day/README.md), §14).
- **Screenshot baselines**: every page in both palettes at two sizes, drawn in
  CI's browser image over stubbed data and compared with a committed image
  ([`e2e/screenshots/`](../e2e/screenshots/README.md), §14).
- **Architecture as tests**: the import boundaries, the translation markers,
  the service worker's cache boundary and the Content-Security-Policy are specs
  ([`boundaries.spec.ts`](../src/app/core/boundaries.spec.ts),
  [`i18n-coverage.spec.ts`](../src/app/core/i18n-coverage.spec.ts),
  [`cache-boundary.spec.ts`](../src/app/core/config/cache-boundary.spec.ts),
  [`csp.spec.ts`](../src/app/core/config/csp.spec.ts)).
- **Python `unittest`** for the gates and the tools
  ([`test_release_check.py`](../tools/release-check/test_release_check.py) is
  one).

## CI and quality gates

[`ci.yml`](../.github/workflows/ci.yml) and
[`gates.yml`](../.github/workflows/gates.yml) hold the jobs, and §14 says what
each proves.

- **GitHub Actions** on Linux, Windows and macOS runners, for the web build,
  the native shells, the browser suites, the dependency audit and the harness's
  own suite. The actions are pinned by commit.
- **ESLint** with `angular-eslint` and `typescript-eslint`: import boundaries,
  template accessibility, translation markers and file length
  ([`eslint.config.js`](../eslint.config.js)). **Prettier** owns the layout,
  and no job checks it yet ([`style-guide.md`](style-guide.md)).
- **Every commit builds**: each commit of a pull request is linted and built,
  not its head alone (§14).
- **Supply chain**: exact pins, an audit of the whole tree, no install scripts,
  every lockfile entry held to its registry, Gradle artefacts held to
  checksums, and Dependabot
  ([`tools/lockfile-check/`](../tools/lockfile-check/README.md),
  [`verification-metadata.xml`](../android/gradle/verification-metadata.xml),
  [`dependabot.yml`](../.github/dependabot.yml), §14, §15).
- **Code scanning** with CodeQL, over the TypeScript, the Python and the
  workflows ([`codeql.yml`](../.github/workflows/codeql.yml), §14).
- **A bundle budget** that fails the production build
  ([`angular.json`](../angular.json), §13).
- **A release check** that refuses a bundle still naming placeholder hosts, or
  inline scripts its Content-Security-Policy does not match
  ([`tools/release-check/`](../tools/release-check/README.md)).
- **Repository gates**, each holding one stated claim:
  [closures](../.github/closure-gate/README.md),
  [commit form](../.github/commit-gate/README.md),
  [comments and prose width](../.github/comment-gate/README.md),
  [duplication](../.github/duplication-gate/README.md),
  [harness drift](../.github/harness-drift/README.md),
  [issue forms](../.github/issue-form-gate/README.md),
  [plan size](../.github/plan-size-gate/README.md) and
  [workflow lint](../.github/workflow-lint/README.md).
- **Selective end-to-end runs**: a pull request that reaches nothing the
  browser suites test skips them, and `main` never does
  ([`tools/e2e-reach/`](../tools/e2e-reach/README.md)).
- **A cache-scope gate**: a workflow that runs a pull request's code in `main`'s
  scope is capped to a cache it cannot write
  ([`tools/cache-scope/`](../tools/cache-scope/README.md)).
- **A red `main`** is rerun once, and an issue is opened when it stays red
  ([`main-red-rerun.yml`](../.github/workflows/main-red-rerun.yml),
  [`change-locality.md`](change-locality.md) §6).

## Architecture and practices

- **Slices over a core**: a feature never imports another, and core knows no
  screen; lint and a spec refuse both
  ([`boundaries.spec.ts`](../src/app/core/boundaries.spec.ts)).
- **Platform differences behind interfaces**: one `AuthService` over a web and
  a native strategy, and one image source over a file chooser and the camera
  ([`auth.providers.ts`](../src/app/core/auth/auth.providers.ts),
  [`image-source.ts`](../src/app/features/publish/image-source.ts), §12).
- **An interceptor pipeline** for the bearer, the rate-limit windows, the log
  and the timeout ([`app.config.ts`](../src/app/app.config.ts), §20).
- **Injected configuration**, which is what lets core be packaged
  ([`environment.token.ts`](../src/app/core/config/environment.token.ts), §21).
- **Shared flows written once**: the paged list and the single replay after a
  sign-in ([`src/app/core/flows/`](../src/app/core/flows/), §22).
- **Decision records**: one numbered argument per decision, and a section for
  what the design got wrong ([`client-architecture.md`](client-architecture.md),
  §12).
- **A change contract**: change classes, touch sets, and one owner for each
  fact ([`change-locality.md`](change-locality.md)).

## Developer tooling and the agent harness

Claude Code agents work this repository under a harness it shares with its
sibling repositories, synced from `blueprint-harness`.

- **Commands** for branching, committing, pull requests, review, shipping,
  sweeps, dependency landing and dispatch
  ([`.claude/commands/`](../.claude/commands/)).
- **Subagents** for review and audits, read-only by their tool lists
  ([`.claude/agents/`](../.claude/agents/)).
- **Hooks** that guard git arguments and edit targets and keep the code index
  fresh ([`.claude/hooks/`](../.claude/hooks/),
  [`harness-boundaries.md`](harness-boundaries.md)).
- **A local code index**, queried before files are read
  ([`.claude/skills/codebase-index/`](../.claude/skills/codebase-index/)).
- **A drift gate** that holds every shared file to its recorded hash
  ([`.harness/manifest.json`](../.harness/manifest.json)).
- **A token-usage report** behind the plan to cut a session's cost
  ([`tools/token-usage/`](../tools/token-usage/README.md),
  [`token-plan.md`](token-plan.md)).

## Skills the work shows

- **A client for a distributed backend**: safe retries, event streams, reads
  that lag their commands, and rate limits, each answered from the backend's
  stated contract (§4, §7, §10, §12).
- **Security and identity**: OpenID Connect on web and native, short-lived
  tokens, permissions read as claims, a Content-Security-Policy and no client
  secret (§2, §3, §15, §16).
- **Cross-platform delivery**: one codebase built as an installable web
  application and as Android and iOS apps. §15 says what no device has run.
- **Test strategy**: unit, component, browser, accessibility, contract-drift
  and failure testing, each saying what a pass proves (§14).
- **Library design**: core cut into packages with injected configuration, and a
  consumer compiled against them
  ([`tools/packages/`](../tools/packages/README.md), §21).
- **CI and supply-chain care**: exact pins, checksums, and gates that each hold
  one claim (§14, §15).
- **Engineering process**: decision records, a written change contract, and
  agent automation that is guarded and reviewed
  ([`harness-boundaries.md`](harness-boundaries.md)).
- **Accessibility and readiness for translation**: axe scans in a browser, and
  every string a user reads marked (§14, §17).
