# Blueprint frontend — design

**A reference client for `blueprint-backend`: one Angular codebase that runs
as a web app, an Android app and an iOS app, and exercises every endpoint the
backend exposes.**

| | |
|---|---|
| **Status** | Approved design, 2026-09-10. Implementation plan follows. |
| **Backend** | `alexander-shamray/blueprint-backend`, checked out beside this repository at `../blueprint-backend` |
| **Toolkit** | Angular 22.1, Ionic 9.0, Capacitor 8.5, TypeScript, Vitest, Playwright |
| **Identity** | Keycloak realm `commerce`; PKCE code flow; `web-app` on the web, `mobile-app` on Android and iOS |
| **Prerequisite** | Node 22.22 or newer (Angular 22's CLI floor). The workstation has Node 20 and must upgrade first |

## 1. Purpose

The backend is a reference architecture whose blueprint and code are one
artefact in two representations. This repository is that artefact's client: a
thin, well-documented application whose only job is to call the platform the
way the blueprint says a client should. It is not a storefront and not an admin
tool. Where the backend makes a decision that a client can observe — an
anonymous route, a five-minute token, an idempotent command, a stated
cancellation vocabulary — this client shows the decision rather than papering
over it.

Three properties follow, and each design choice below is argued against them:

1. **Every endpoint the backend exposes is reachable from every platform.**
   A mobile shell that can only browse is not a client.
2. **Nothing is invented on the client that the backend owns.** Error text,
   permission names, reason codes and DTO shapes are cited from the backend by
   file and symbol, never restated in the client's own words.
3. **One codebase.** Platform differences are isolated behind interfaces; a
   screen never asks which platform it is on.

## 2. What the backend exposes

The gateway (`Gateway.Api`, port 5000 under Compose) is the only host the
client calls, but for one: a product image's bytes go to the object store at
the pre-signed URL the BFF returns (§5.5; `client-architecture.md` §11 argues
the exception). The paths below are the gateway's; the gateway strips the
first segment before forwarding.

| Method and path | Host | Auth at the edge | Body or query | Reply |
|---|---|---|---|---|
| `GET /api/v1/catalog/products?cursor=&limit=20&q=&sort=` | Catalog | anonymous, rate limited | — | `CursorPage<ProductSummaryDto>`: `{ items: [...], nextCursor: string \| null }`; `q` searches names, `sort` is `newest` (the default) or `name`, and a cursor is refused under another `q` or `sort` (ADR-073) |
| `POST /api/v1/catalog/products` | Catalog | `catalog:write` | `PublishProductCommand`: `{ commandId, name, thumbnailUrl?, amount, currency }` | `201` with the product id |
| `GET /api/v1/catalog/products/mine?cursor=&limit=20` | Catalog | `catalog:write` | — | `CursorPage<OwnProductDto>`: the listing's row and `withdrawnAt`, withdrawn ones included |
| `POST /api/v1/catalog/products/{id}/withdrawal` | Catalog | `catalog:write` | `WithdrawProductRequest`: `{ commandId }` | `204`; `404` for another seller's product, `422` `product.withdrawn` for a second one |
| `POST /bff/v1/product-images` | Web.Bff | `catalog:write` | `{ contentType, sizeBytes }` | `{ uploadUrl, headers, key, expiresAt }`: a pre-signed `PUT` to the object store, whose `key` the publish carries |
| `GET /bff/v1/checkout/quote?productId=&productId=&currency=` | Web.Bff | authenticated | repeated `productId`, one `currency` | `QuoteResponse`: `{ currency, lines: [{ productId, name, amount }], total, unpriced: [guid] }` |
| `POST /api/v1/orders` | Ordering | `orders:write` | `PlaceOrderCommand`: `{ commandId, items: [{ productId, quantity }], shippingAddress: { line1, line2?, city, postalCode, country }, currency }` | `201` with the order id |
| `POST /api/v1/orders/{id}/cancel` | Ordering | `orders:cancel` | `{ reason }`, one of `out_of_stock`, `stock_timeout`, `payment_declined`, `payment_timeout`, `customer_request` | `204` |
| `GET /bff/v1/orders?cursor=&limit=20` | Web.Bff | authenticated | — | `CursorPage<OrderSummary>`: `{ orderId, status, timeline, refunded, refundedAt, cancellable, total, lines, asOf }` |
| `GET /bff/v1/orders/{id}` | Web.Bff | authenticated | — | `OrderDetail`: the summary's members, lines with `quantity` and `unitPrice`, and `payment` and `shipment` |

Ordering still exposes no endpoint that reads an order back. The buyer's order
read is the BFF's — a projection it owns (backend ADR-051, §10.7 of its
`10-api-gateway.md`, built in blueprint-backend#501) — and it binds the
subject from the principal, so it asks for a session and no permission.
`client-architecture.md` §7 owns how this client reads it.

Owners, for the citation rule in §1: `ProductSummaryDto`,
`PublishProductCommand` and `OwnProductDto` in `Catalog.Application`;
`WithdrawProductRequest` in `Catalog.Api.Endpoints`;
`ProductImageUploadRequest` and `ProductImageUpload` in
`Web.Bff.ProductImages`; `CursorPage<T>` in
`Common.Application`; `PlaceOrderCommand`, `PlaceOrderItem`, `AddressDto` and
`CancellationReasons` in `Ordering.Application`; the reason codes in
`Common.Contracts.Ordering.V1.CancelReasons`; `QuoteResponse` and `QuoteLine`
in `Web.Bff.Endpoints`; `OrderSummary`, `OrderDetail` and their parts in
`Web.Bff.Orders.OrderResponses`, and the status vocabulary in
`Web.Bff.Orders.BuyerStatuses`; the permission names in `CatalogPermissions` and
`OrderingPermissions`; the status mapping in `Common.Web.ResultExtensions`.

### 2.1 Facts the client must honour

- **Commands are idempotent by `commandId`.** The backend keys
  `IdempotencyBehavior` on subject, operation and `commandId`. A retry with
  the same id is a replay, not a duplicate; a concurrent second request with
  the same id is refused with 409. The client therefore mints the id once per
  form, not once per click (§5.3).
- **The access token lives five minutes and the browser gets no refresh
  token.** `web-app` carries `use.refresh.tokens: "false"` by decision. The
  web strategy renews through a silent code flow; it does not, and cannot, use
  a refresh token (§4.1).
- **Permissions are claims, not roles.** The `commerce-api` client scope maps
  a `permission` claim; `RequireClaim` reads it. The client reads the same
  claim for guards and button visibility, and treats a 403 as the backend's
  answer rather than a bug (§4.3).
- **CORS admits `http://localhost:5173` in development.** The Angular dev
  server is configured to serve on 5173 rather than its default 4200, because
  the backend's Compose file and the realm's `webOrigins` both name 5173 and a
  client should not require the backend to change for it to run.

## 3. Repository and application shape

One repository, `alexander-shamray/blueprint-frontend`, default branch `main`,
one Angular standalone application generated by the Ionic CLI, with Capacitor's
native projects committed.

```
blueprint-frontend/
  src/app/
    core/
      config/          environment.ts, environment.development.ts:
                       gateway base URL, Keycloak authority, client id per platform
      api/             catalog.api.ts, ordering.api.ts, checkout.api.ts, orders.api.ts,
                       types.ts
      auth/            auth.service.ts (interface + factory), web-auth.strategy.ts,
                       native-auth.strategy.ts, auth.interceptor.ts,
                       permission.guard.ts, signed-in.guard.ts, current-user.ts
      orders/          order-poll.ts — the poll's intervals and when it stops
      errors/          problem-details.ts, error-mapper.ts
      cart/            cart.store.ts (signals), cart.persistence.ts (Capacitor Preferences)
    features/
      products/        products.page.ts — list, infinite scroll, add to cart
      cart/            cart.page.ts — lines, quantities, quote
      checkout/        checkout.page.ts — address, currency, place order
      order-placed/    order-placed.page.ts — id, polled status, link to tracking
      orders/          orders.page.ts — history; order-detail.page.ts — timeline, cancel
      publish/         publish.page.ts — publish product form
      account/         account.page.ts — sign in/out, username, permissions
    app.routes.ts, app.component.ts, tabs
  android/             Capacitor Android project, committed
  ios/                 Capacitor iOS project, generated on Windows, built on a Mac
  e2e/                 Playwright smoke test
  docs/
    client-architecture.md   how each backend decision shows up in this client
    superpowers/specs/       this document and its successors
  .github/workflows/ci.yml
  .gitattributes             `* text=auto eol=lf`
```

**Boundaries.** `core/api` knows HTTP and the wire types and nothing about
screens. `core/auth` knows tokens and claims and nothing about HTTP calls to
the platform beyond attaching a header. `features/*` know their page and the
two core services they use. A feature never imports another feature; the cart
store is in core because two features share it. The rule is checked by an
ESLint `no-restricted-imports` rule per feature folder rather than trusted.

**Types.** `core/api/types.ts` hand-writes the shapes in §2, one interface per
backend record, each with a one-line comment naming the backend file and
symbol it mirrors. Generation from the Catalog and Ordering OpenAPI documents
was considered and deferred: the BFF publishes no document, a handful of
endpoints do not pay for the tooling, and a citing comment is enough for grep
to find drift in either direction. The `e2e` job also holds the shapes against
the services' OpenAPI documents (`e2e/wire-drift.spec.ts`;
`client-architecture.md` §14), so a field the backend moves fails a build and
is not left to a person running grep.

**Cart.** The backend has no cart, so the cart is client state: a signals
store of `{ productId, name, amount, currency, quantity }` lines, persisted
through Capacitor Preferences on every change and restored at startup. Prices
in the cart are the listing prices and are labelled as such; the quote is the
price that counts.

## 4. Identity

One `AuthService` interface — `signIn()`, `signOut()`, `accessToken()`,
`user()`, `hasPermission(name)` — with two implementations. A factory picks
one at startup from Capacitor's `isNativePlatform()`; nothing else in the
application asks which platform it is on.

### 4.1 Web strategy

- Library: `angular-oauth2-oidc` 22.
- Client: the realm's existing `web-app`. Authorization code with PKCE S256,
  redirect to `http://localhost:5173/` in development; production origins are
  a deployment concern and are read from `environment.ts`.
- Tokens are held in memory only. Nothing is written to `localStorage` or
  `sessionStorage`. A page reload signs the user out, and the account page
  says so, because that is the honest consequence of the realm's decision.
- **Renewal.** The realm issues no refresh token, so the strategy schedules a
  silent code-flow renewal in a hidden iframe at 75% of the access token's
  lifetime, using `prompt=none`. If Keycloak answers `login_required` the
  session is gone and the next protected action prompts an interactive
  sign-in. The five-minute lifetime is read from the token's `exp` claim, not
  hard-coded, so a realm change moves the schedule without a client release.
- Sign-out ends the Keycloak session through the end-session endpoint and
  clears memory.

> **Superseded in part on 2026-12-25.** The renewal bullet's "read from the token's `exp` claim" is overtaken by
> `docs/client-architecture.md` §2: the life is `exp` less `iat`, counted from receipt. The bullet is kept as written.

> **Superseded in part on 2026-12-28.** `docs/client-architecture.md` §2 also overtakes what the renewal bullet says of
> the schedule and of the next protected action: the renewal point is kept by the clock, a 401 tries a silent renewal
> before any sign-in page, and an interactive sign-in sends `prompt=login`. The bullet is kept as written.

### 4.2 Native strategy

- Client: a new `mobile-app` public client, added by the backend PR in §9.
- Flow: authorization code with PKCE S256 through the **system browser**
  (`@capacitor/browser`), never a web view, returning on the custom scheme
  `blueprint://auth/callback`, which `@capacitor/app`'s `appUrlOpen` event
  delivers to the strategy. The code verifier is generated per attempt and
  never leaves memory.
- Tokens: the access token is held in memory. The refresh token is stored in
  platform secure storage — Android Keystore-backed and iOS Keychain — through
  `@aparajita/capacitor-secure-storage`, and never in Preferences. Rotation is on
  at the realm, so each refresh replaces the stored token and a reused one is
  refused by Keycloak, which the strategy treats as sign-out.
- Renewal: refresh at 75% of lifetime; on a refresh failure, clear both tokens
  and require an interactive sign-in.
- Sign-out revokes the refresh token at Keycloak's revocation endpoint before
  clearing storage.

> **Superseded in part on 2026-11-16.** The sign-out bullet is overtaken by
> `docs/client-architecture.md` §12, *Native sign-out ends the realm session,
> and a native sign-in always asks*: revoking the refresh token left the SSO
> session alive in the system browser. The bullet is kept as written.
>
> **Superseded in part on 2026-11-19.** The renewal bullet is overtaken by
> `docs/client-architecture.md` §12, *A native renewal that cannot reach the
> realm keeps the credential and asks again*: only a refusal of the grant
> clears the stored token. The bullet is kept as written.

### 4.3 Shared

- `auth.interceptor.ts` attaches `Authorization: Bearer` to requests whose URL
  starts with the gateway base URL, and to nothing else. A request to the
  Keycloak host never carries the platform's token.
- `current-user.ts` decodes the access token's `preferred_username`, `sub` and
  `permission` claims into a signal. Permission-gated routes and controls
  read `hasPermission`; a route or tab that needs only a principal, which is
  the order read's (§5.7), checks for a signed-in user instead. Either way
  the guard hides; the backend decides. A 403 that reaches
  the client is rendered as a banner naming the permission the route needed,
  because a hidden button and a refused call are two different facts.
- The demo user in the realm export holds `catalog:write`, `orders:write` and
  `orders:cancel`; the `browser` user holds none. Both are used by the tests.

## 5. Screens

Ionic tabs: **Products**, **Cart**, **Account**, with **History**, which
appears only while signed in, and **Publish**, which appears only when
`catalog:write` is held. Checkout and Order placed are pushed onto the Cart
tab's stack; an order's tracking detail is pushed onto History's. The
assistant (§5.8) is a sheet over every tab, not a tab of its own.

> **Amended on 2026-12-14.** A quantity is in the product's own unit on §5.1's,
> §5.2's and §5.3's screens, and is added and moved by the product's own step;
> the quote's upper amount is shown before payment; checkout asks for a
> substitution policy; and the tracking detail (§5.7) shows ordered beside
> packed quantities, takes an answer to a proposed change, and is read again on
> a timer while the order can still change. `docs/client-architecture.md` §23
> owns all of it. The subsections below are kept as written.
>
> The tabs gain **Packing**, after Publish, which appears only when
> `orders:fulfil` is held; the demo user holds that as well. Its screens are
> `2026-12-14-packing-workspace-design.md`'s, and
> `docs/client-architecture.md` §24 owns the reasons.

### 5.1 Products

Loads the first page with `limit=20`, renders `name`, `amount` and `currency`
per row with the thumbnail when `thumbnailUrl` is present, and appends pages
through `ion-infinite-scroll` with the reply's `nextCursor` until it is null.
Anonymous, so this is the landing tab and works before sign-in. Add-to-cart
changes the local store only.

A search box and a sort control (newest or by name) sit above the list, and
both are the server's: a change sends `q` and `sort` and restarts the listing
at its first page, and every later page is asked under the same query. Nothing
loaded is filtered or reordered on the client, because the loaded pages are
not the catalogue. Typing is debounced, a change inside a 429 window is held
until it closes, and a search that finds nothing says so in its own empty
state.

### 5.2 Cart

Lists lines with quantity steppers and a currency selector. **Get quote** calls
the BFF with one `productId` parameter per distinct product and the selected
currency. Lines the reply names in `unpriced` are marked as such rather than
hidden, because the BFF states the gap instead of failing. The reply's `total`
is shown, never a client-side sum. Requires sign-in; the button prompts for
it. **Checkout** is enabled when a quote exists with no unpriced lines.

> **Superseded on 2026-12-23** by `docs/client-architecture.md` §25 (#845).
> The cart asks for no quote. It takes the currency, and **Checkout** asks for
> a sign-in where there is none and opens the next page.

### 5.3 Checkout

Address form bound to `AddressDto`'s five fields with the same required set
(`line2` optional), the currency carried from the quote, and one **Place
order** button.

> **Extended on 2026-12-23** by `docs/client-architecture.md` §25 (#845). The
> currency is carried from the cart, a discount code may be entered, and **Get
> quote** asks Ordering's `POST /api/v1/orders/quote` for the whole breakdown.
> **Place order** needs a quote of the form as it stands, and a total that has
> changed since is shown and agreed to again.

**Command id lifecycle.** A UUID is minted when the page is entered and stored
with the form. Every submission uses that id. A network failure or a 5xx keeps
the id so the retry is a replay. A 409 means the earlier submission won; the
client treats it as success pending confirmation and moves to Order placed
with a note that the id was already committed. A success or any edit to the
form after a failed validation mints a new id. The form and its id belong to
the buyer signed in when the page was entered, or to the first to sign in if
nobody was. A different buyer signing in mints a new id too, and empties the
form, its field messages and the banner: on native the page outlives a
sign-out, and each of them was the previous buyer's. A sign-out alone, or the
same buyer signing back in, changes nothing, so a held id is still the
retry's; a reply that lands while its buyer is not the one signed in is
dropped, and spends nothing. This is the one place the
client holds state across requests on purpose, and `client-architecture.md`
explains why in terms of `IdempotencyBehavior`.

> **Superseded in part on 2026-11-08.** "Any edit to the form after a failed
> validation mints a new id" is overtaken by `docs/client-architecture.md`
> §12, *A validation refusal does not prove the id never committed*: after a
> network failure or a 5xx, a later validation refusal leaves the id held, and
> only a success or a new buyer mints. The paragraph is kept as written.

### 5.4 Order placed

Shows the returned order id, the buyer status the order read reports for it,
and a link to the order's tracking detail (§5.7). **Cancel is not here**: it
is on the tracking detail, so there is one cancel button and not two.

The status is polled, because the read is a projection and nothing pushes: at
once, then on the back-off `ORDER_POLL` in `core/orders/order-poll.ts`
defines, stopping on a terminal status (`isTerminal` in the same file), while
the page is hidden, and when Ionic reports the page is being left. No poll is
sent while the `authenticated` rate-limit window is blocked, and a 429 on a
poll stretches the interval rather than raising a banner for a request the
buyer did not make. A 404 straight after placing is the projection not having
absorbed `OrderPlaced` yet, so it reads as "not recorded yet" and the poll
carries on. A reply for an id the page has since left is dropped. The page is
for the buyer who was signed in when it was handed the id: while anyone else
is signed in, or nobody is, it shows neither the id nor a status and polls
nothing, and when that buyer is back the poll starts again from nothing. A
page handed its id while nobody was signed in is for the first buyer to sign
in after it.

Some of §6's rows read differently on a poll, for the same reason. A 401 or a
403 stops it and shows the banner without calling `AuthService.signIn()`; a
401 stops it only until a session is back, when the next entry to the page
resumes it, while a 403 stays a stop. A 5xx, a network failure or a timeout
is a note under the status while the poll keeps trying, not §6's retry
banner.

The `already-committed` sentinel has no id to show, so the page points at
History, where the order is listed.

### 5.5 Publish

Form for `name`, an image (optional), `amount` and `currency`, submitted as
`PublishProductCommand` with the same command-id lifecycle as checkout. On
success the products tab refreshes from the first page. A different buyer
signing in also clears the published note, as checkout's rule clears the
banner.

The image is uploaded when it is chosen, through the BFF's pre-signed `PUT`,
and the command carries the key the upload returned rather than a URL
(`client-architecture.md` §11 and §12, *Publish has no thumbnail URL*). Publish
waits while an image is chosen and not yet stored, so a failed upload never
publishes a bare product. The BFF's 400 for the image is shown under it.

Below the form, the seller's own products, cursor-paged as §5.1 pages the
catalogue, with a skeleton while the first page loads, an empty state and an
end-of-list line, and withdrawn ones marked with when. Each product not yet
withdrawn can be withdrawn, after a second press because nothing undoes one,
under a command id of its own; a withdrawal refreshes the products tab as a
publish does.

### 5.6 Account

Sign in and out, `preferred_username`, the permissions held as chips, and the
platform's token posture in one line: on the web, "session ends on reload, no
refresh token"; on native, "refresh token in secure storage, rotated".

### 5.7 History and the tracking detail

**History** is a tab, shown only while signed in, listing the buyer's orders
from `GET /bff/v1/orders`, cursor-paged with the shared skeleton, empty-state
and end-of-list rows. Each row names its products — a line whose name never
resolved reads "Unnamed product", since backend §10.7 makes that null
ordinary — its total through the money pipe, when it was placed, and a status
chip. The chip's words name the BFF's closed vocabulary and nothing else: the
client maps no saga state. History is a tab root, so it reloads on every entry
(`ionViewWillEnter`) and forgets a list the moment the signed-in subject
changes. An entry while the `authenticated` rate-limit window is blocked reads
nothing and keeps what is shown, as Order placed holds its poll. A signed-out
navigation to it is refused to Account with a stated reason.

The **tracking detail**, `GET /bff/v1/orders/{id}`, is pushed from a row. It
draws a timeline from the BFF's timestamps — placed, confirmed, dispatched,
delivered — and draws an order that ended in `cancelled`, `out_of_stock` or
`declined` as a finished timeline with that ending as its last step, not as an
error. A refund is a further step beside the status. It shows the lines with
their quantity and unit price, the total, the payment outcome where there is
one, the carrier's tracking number where one is stored, and the time the
platform last recorded anything (`asOf`). It does no date arithmetic and
derives no step from another. Like History, it reads the order again on every
entry after the first, except into a blocked window, and forgets it the moment
the signed-in subject changes.

A 401 on the History list or on the tracking detail's read shows §6's sign-in
banner but neither calls `AuthService.signIn()` nor replays, because a read is
not an action the buyer started. Cancel's replay, below, is the one §6
describes.

**Cancel lives here.** It is offered while the read's `cancellable` is true,
which backend §10.7 calls a hint and not an authority, so the command's own
422 is still handled and shown as sent. After despatch the button is absent
and a sentence says why. Cancel posts `{ reason: 'customer_request' }`, the
only reason a customer can truthfully carry (`client-architecture.md` §12, *A
customer may not name the platform's reasons*), with an in-flight guard, a
reply dropped if it belongs to an order or a buyer the page has since left,
and one replay after a sign-in on a 401, sent only when the same buyer is
signed in afterwards. After a 204 the page reads the order again and says the
progress follows once the read records it.

> **Extended on 2026-12-23** by `docs/client-architecture.md` §25 (#845). The
> detail shows what makes up the total, and, once one is issued, the order's
> receipts from `GET /api/v1/receipts/{orderId}`.

### 5.8 Assistant

> **Added on 2026-10-25 (#326).** The argument, and what the client shares
> with `blueprint-admin`'s console, are `docs/client-architecture.md` §19.

A signed-in customer whose BFF has the assistant on sees one more control over
every tab: a button that opens the assistant in a sheet. It is not a tab and
not a route. While the BFF's status read says the assistant is off, or nobody
is signed in, nothing of it renders. The sheet holds one conversation per
browser tab, names the provider the questions go to and waits for the
customer to acknowledge that before the first message, shows each reply as it
streams and each tool call in words, says a refusal plainly, and offers Stop
while a turn runs and Start over otherwise. The assistant reads only what the
BFF lets it read for that customer, and the tools it may call in the client
open a product, an order, the cart or one of the tabs — they change the view
and nothing else.

## 6. Error handling

`error-mapper.ts` is the only place a failed `HttpErrorResponse` becomes
something a screen shows. It returns a display model
`{ kind, title, detail, fields?, retryAfter? }`.

| Response | Mapping |
|---|---|
| 400 with `errors` object | `kind: validation`; each key becomes a field message. Bodies from `Results.ValidationProblem` and from FluentValidation both carry `errors` keyed by field |
| 400 without `errors` | `kind: banner` with the backend's `title` and `detail` |
| 401 | `kind: signIn`; the caller invokes `AuthService.signIn()` and replays after, only when the subject that was refused is the one signed in |
| 403 | `kind: forbidden`; the banner names the permission the route needed, taken from the route's own metadata, not from the response |
| 404 | `kind: banner` with the backend's text |
| 409 | `kind: alreadyCommitted`; see §5.3. Never resubmitted with a new id automatically |
| 422 | `kind: rule`; banner with the backend's `title` and `detail` verbatim |
| 429 | `kind: rateLimited`; `Retry-After` parsed, the action disabled for that long with a countdown |
| 503 | `kind: unavailable`; retry banner |
| other 5xx, network, timeout | `kind: retry`; generic banner plus the correlation id from the response's `X-Correlation-Id` header when present, so a report can be matched to a log line |

No banner text is authored on the client beyond the six generic banners for
`signIn`, `forbidden`, `alreadyCommitted`, `rateLimited`, `unavailable` and
`retry`. Any other error text the client writes is a note on the page it
concerns, such as §5.4's poll notes. Where the backend sends
`title` and `detail`, they are shown as sent. The one other authored banner is a
sign-in that completes with nothing left to send (`client-architecture.md` §12,
*A sign-in that sends nothing says so*).

## 7. Testing

- **Unit** (Vitest, Angular 22's default runner): `catalog.api`, `ordering.api`
  and `checkout.api` against `HttpTestingController`, asserting the exact path,
  query shape and body for each endpoint; `error-mapper` over one fixture per
  row of §6; `cart.store` and its persistence; the command-id lifecycle in
  §5.3 as a state machine; both auth strategies behind the interface with a
  fake token endpoint, including the `login_required` and rotated-refresh
  paths.
- **Component**: one test per page with the Angular testing harness and Ionic's
  test utilities, driving the page through the mapped errors.
- **End-to-end** (Playwright, `e2e/`): one smoke against the backend's Compose
  stack — sign in as `demo`, browse a page of products, add two, quote, place,
  follow the order read to the status the platform ends it at and the tracking
  detail that draws it; then sign in as `browser` and assert the publish tab
  is absent, History is present, and a direct navigation to either guarded
  route is refused once the session has gone. The order's products are never
  stocked, so the saga ends it `out_of_stock` and no Cancel is offered: the
  smoke cannot press Cancel on this stack, and the unit suite covers it.
  Requires Docker and the backend checkout. It is never skipped silently:
  without the stack it fails on connection, matching the backend's rule that a
  skip fails open.
- **Import boundaries**: the ESLint rule in §3 runs in `lint`.

## 8. Continuous integration

`.github/workflows/ci.yml`, on push and pull request:

1. Node 22 from `.nvmrc`, `npm ci`.
2. `npm run lint`, `npm test`, `npm run build` (production web build).
3. `npx cap sync android` and `./gradlew assembleDebug` in `android/`, on the
   Ubuntu runner with the Android SDK the runner ships.
4. `npx cap sync ios` on the same runner as a configuration check only. A
   macOS job that runs `xcodebuild` is written and disabled with a comment
   naming the cost, so enabling it is one line.
5. The Playwright smoke runs in a separate job that checks out the backend,
   starts its Compose stack, waits on the gateway's health endpoint, then runs
   `e2e/`. This job is `continue-on-error: false` and is the one that needs
   Docker.

## 9. Backend dependency: the `mobile-app` client

One pull request against `blueprint-backend`, before the native strategy
in §4.2 is implemented:

- `deploy/compose/keycloak/realm-export.json` gains a public client
  `mobile-app`: `standardFlowEnabled`, `pkce.code.challenge.method: S256`,
  `use.refresh.tokens: "true"`, redirect URI `blueprint://auth/callback`, the
  `commerce-api` default scope, no direct access grants, no implicit flow.
  Refresh-token rotation is a realm setting — `revokeRefreshToken: true`,
  `refreshTokenMaxReuse: 0` — and applies to every client, which is
  acceptable because `web-app` receives no refresh token to rotate.
- `deploy/keycloak/realm_check.py` learns a second named client and asserts
  the attributes above on it, with the same test shape `web-app` has.
- §11's flow diagram and the "no refresh token reaches the browser" decision
  gain a paragraph stating that a native client is different because its
  storage is, and citing this document.

The frontend can be built and the web strategy shipped without that PR. The
native strategy is implemented against it and its tests use the client id it
introduces.

## 10. Out of scope

> **Superseded in part on 2026-10-18.** The product detail *route* in the first
> bullet and the whole of the second are overtaken by
> `docs/client-architecture.md` §12, *Product detail is a route, because
> Catalog serves a product by id*: Catalog now serves one product by id, the
> detail is a route, and the sheet is gone. The first bullet's "images upload"
> is overtaken too: the BFF now issues a pre-signed upload (ADR-106), and
> Publish attaches an image through it (§5.5, and `docs/client-architecture.md`
> §11 on the one request that is not the gateway's). So is its "search", by
> `docs/client-architecture.md` §12, *Search and sort are the server's,
> because the listing is a cursor*: the listing takes `q` and `sort`, and the
> Products tab sends them (§5.1). Both bullets are kept as written.

- A mobile BFF, a product detail *route*, search, images upload or any screen
  without an endpoint behind it.
- **Product detail as a sheet is in scope, and needs no endpoint of its own**,
  because the listing's endpoint already supplies the row it shows. It opens
  over a row of the listing and shows only what that row's `ProductSummary`
  already carries — a larger image, the name, the price, the stock — with a
  quantity stepper that adds to the local cart. Nothing is fetched, so no `GET`
  by id is wanted. It is not a route and cannot be deep-linked: a link to one
  product would have to read that product from the platform, and Catalog
  serves no product by id.
- Push notifications, offline mode beyond the persisted cart, deep links other
  than the auth callback.
- Store publication, signing, and iOS builds on this workstation.
- Generated API types (§3, deferred).
- Theming beyond Ionic's defaults and a light and dark palette.

## 11. Versions

Pinned exactly in `package.json`, recorded here so the choice is dated:

| Package | Version |
|---|---|
| `@angular/core`, `@angular/cli` | 22.1.x |
| `@ionic/angular` | 9.0.x |
| `@capacitor/core`, `cli`, `android`, `ios` | 8.5.x |
| `@capacitor/browser`, `app`, `keyboard`, `preferences` | 8.x |
| `@capacitor/camera` | 8.2.x, from 8.2.5: `takePhoto` and `chooseFromGallery` arrived in 8.1 |
| `@aparajita/capacitor-secure-storage` | 8.0.x |
| `angular-oauth2-oidc` | 22.0.x |
| Node | 22.22 or newer, in `.nvmrc` |
