# The client's arguments

This document explains why this client is shaped the way it is. Every section
below starts from a decision somebody else made — in the gateway's route file,
in a service's endpoint, in a FluentValidation rule, in the realm export, or in
a library this application depends on — and ends at the file here that answers
it. Nothing in it is a preference. Where this client does something that looks
odd, the oddity is downstream of a fact, and the fact is cited so a reader can
check it at both ends.

**What it was checked against.** The backend at
`alexander-shamray/blueprint-backend`, branch `main`, commit `c9d6d9c` (the
merge of PR #201). Library behaviour was read out of this repository's own
`node_modules`: `@ionic/angular@9.0.3`, `@angular/core@22.1.6`,
`@angular/build@22.1.8`, `angular-oauth2-oidc@22.0.2`. Where a claim depends on
a version, the version is named.

**The one part that was moving has landed.** Section 12's first deviation —
the quote's total — was a deviation because the endpoint could not price a
basket. Backend PR #201 (ADR-045, "The checkout quote takes quantities")
changed that contract and is on `main`; this client speaks the new one, and
that section now records what the old contract was, what the client did about
it, and what replaced it. Nothing here is known to be in flight.

This client's own spec is
`docs/superpowers/specs/2026-09-10-blueprint-frontend-design.md`; references of
the form "spec §5.2" point there. References of the form "§11.4" are the
backend's own chapter numbers, quoted from the comments that use them.

---

## 1. The catalogue is anonymous, so Products is the landing tab

The gateway's route file (`src/Gateway/Gateway.Api/appsettings.json`) has
exactly one public route, and it says so in a comment before it says it in
configuration: `catalog-public` matches `/api/v1/catalog/{**catch-all}` with
`"Methods": [ "GET" ]`, names `"AuthorizationPolicy": "anonymous"` — YARP's own
reserved value for `AllowAnonymous` — and rate-limits under a policy of the
same name. The comment explains why the key is present at all rather than
omitted: `Common.Web` sets a fallback authorization policy, so a route with no
`AuthorizationPolicy` would inherit it and this public GET would start
answering 401.

The endpoint agrees, and also states itself. In
`Catalog.Api/Endpoints/ProductEndpoints.cs` the route group carries
`.RequireAuthorization()` so anything added later arrives closed, and the
listing GET then carries an explicit `.AllowAnonymous()` with a comment arguing
that an anonymous endpoint has to say so out loud, so that "the reader can tell
a decision from a forgotten line". `CatalogPermissions.cs` closes the loop from
the third side: it holds one constant, `Write`, and records that there is no
`catalog:read` because "a permission nothing requires is a name in a realm
nobody can act on".

So Products is the landing screen and works signed out. `app.routes.ts`
redirects `''` to `tabs/products`; `ProductsPage` issues its first
`CatalogApi.products()` from its constructor and does not reference
`AuthService` anywhere in the file; and `auth.interceptor.ts` attaches a bearer
only when one exists, so the same call is made with or without a session. A
client that demanded a token here would be refusing to show what the platform
publishes.

Two smaller consequences follow from the same route. Pagination is the
backend's cursor shape — `Common.Application/CursorPage.cs`, where a null
`nextCursor` is the last page — so `ProductsPage` sets `hasMore` from
`page.nextCursor !== null` and nothing asks past it. And the anonymous limiter
is a fixed window of 100 requests per minute per remote address
(`Gateway.Api/Program.cs`), which is why a failed page load stops the infinite
scroll asking again on its own: retrying into a 429 is how a rate limit becomes
a loop.

Those are two different facts and the page keeps them in two places, because
conflating them cost the user the rest of the catalogue. `hasMore` is what the
platform said; a failure is what this attempt did. The error branch used to set
`hasMore` false, which reads as "there is nothing more to fetch" — so one 429 or
one 503 on page two ended pagination for the session, and no retry window
closing could bring it back. Now the failure is recorded as an error,
`ProductsPage.canLoadMore` keeps the scroll quiet while one stands —
`PagedList.canLoadMore` holds each reason it stops — and a
**Try again** control resumes from the cursor that failed (on a first-page
failure that cursor is null, so resuming and restarting are the same request).
The control is itself disabled for the length of a 429's window, which is the
other half of spec §6's 429 row — see §10.

## 2. Five minutes, and no refresh token in the browser

Two settings in `deploy/compose/keycloak/realm-export.json` decide the whole
session design. The realm sets `"accessTokenLifespan": 300`. The `web-app`
client is public, requires PKCE (`"pkce.code.challenge.method": "S256"`), and
carries `"use.refresh.tokens": "false"`.

That last one is load-bearing, and it is a decision rather than an accident.
Keycloak issues this client no refresh token, so there is nothing for a refresh
grant to redeem. What does survive is the SSO session:
`ssoSessionIdleTimeout` is 1800 seconds and `ssoSessionMaxLifespan` 36000, both
far longer than the token — which is exactly what makes an interaction-free
renewal possible at all.

`core/auth/web-auth.strategy.ts` is the consequence, in three parts.

*Tokens live in memory.* `HybridOAuthStorage` routes precisely three keys —
`PKCE_verifier`, `nonce`, `requested_route` — to `sessionStorage`, and
everything else the library asks to store, every token and every derived claim,
into a `Map` that dies with the page. That list is an allowlist and the
direction is deliberate: a key a future library version adds falls through to
the memory branch, which is safe, whereas under a denylist an unrecognised new
key would default to web storage — a credential leaking because nobody reviewed
a dependency bump. The three that are written out are written because
`initCodeFlow()` performs a real top-level navigation, which destroys the heap
before Keycloak redirects back; without a surviving PKCE verifier the code
exchange omits `code_verifier`, a client with PKCE required is refused, and the
user completes the login screen only to land back signed out.

*Renewal is a silent code flow, not a refresh.* `renew()` calls
`silentRefresh()`, which builds a fresh authorization-code-plus-PKCE URL,
appends `prompt=none` and loads it in a hidden iframe. Keycloak answers a code
flow in the query, and the library reads only a message that opens with `#`, so
`public/silent-refresh.html` posts the query behind a `#` unless the hash
already carries the response (#373); posting the bare hash left every renewal
to time out and sign the user out. `refreshToken()` would perform a grant
this realm never issues. The schedule comes from the token's own
`exp` claim, at 75% of its remaining life (`WebAuthStrategy.RENEW_AT`), so
moving `accessTokenLifespan` in the realm moves the client's schedule without a
client release — the number 300 appears nowhere in this repository. Only a
`prompt=none` refusal such as `login_required` drops the token; a timeout or a
failed exchange keeps a still-valid one and tries again at 75% of the life left,
as the native strategy does for an unreachable realm (#661).

> **Superseded on 2026-12-25 as to whose clock the schedule reads** (#981). `exp` is the realm's clock and the timer
> was set by the device's, so a slow device renewed after the gateway had begun to refuse the token and a fast one
> never renewed. Both strategies now count the token's own life, `exp` less `iat`, from its receipt (`tokenEndsAt`),
> and fall back to `exp` alone for a token without `iat`. The realm still moves the schedule, as the paragraph says.

> **Superseded on 2026-12-28 as to what fires the renewal** (#1002). A timer alone may stand still while the machine
> sleeps, so the first request on waking could carry an expired token, and its 401 left for the sign-in page with the
> address, the discount code and the quote. The renewal point is now also a time by the clock
> (`WebAuthStrategy.renewalDueAt`), looked at when the page becomes visible, when the network returns and before a
> gateway request. A request waits for the renewal only once its token has expired (`AuthService.renewal`). `signIn()`
> called while somebody is signed in tries the silent renewal first, and `ReplayOnce` (§22) sends the refused command
> again without a redirect.

*What a renewal may not do.* One that falls due offline is not begun, since it could only time out over an expired
token and sign the customer out; it stays due until the network returns. The one `signIn()` makes is not held back so,
since a browser that wrongly reports itself offline would then never let anybody sign in again. A network that is
reported up and does not yet answer still ends an expired session at the library's time-out. A renewal answered for
another subject, signed in from another tab, ends the session here rather than send a waiting command as somebody
else. How late a browser's timer runs after a sleep was read about and not measured.

*The answer is taken from this origin only.* The library's listener for the iframe's message does not refuse another
origin, so a page that opened the shop could post `login_required` and end the session. `WebAuthStrategy` stops such a
message before the library reads it (#981); §16 says what the host can add.

*The realm has to be same-site with the app.* The iframe is another origin's page inside ours, so where the issuer is
on another registrable domain its session cookie is a third-party one. A browser that blocks those answers
`login_required`, and every web session ends at its first renewal. It depends on the hosts a release is given, so
`tools/release-check/` warns of a pair that shares no parent domain. No deployed pair has been tried (#981).

*A reload signs you out, and the account page says so.*
`AccountPage.tokenPosture` renders "Session ends on reload, no refresh token."
from `AuthService.sessionEndsOnReload`. It is one sentence about a realm
decision rather than reassurance, and it is more useful than a silent sign-out
the user is left to explain to themselves.

*And the sign-in after it asks for the password* (#1004). The reload drops the token and not the realm's session, so
without a prompt Keycloak would answer the next sign-in from its cookie, whoever is at the keyboard. `signIn()` sends
`prompt=login`, and the cost falls on the rightful customer, who types the password again after a reload. It goes on
that call alone: `customQueryParams` would put it on the silent renewal's URL as well, beside `prompt=none`.

*A sign-out ends every tab's session* (#1003). Each tab holds a token of its own in memory, so ending the realm's
session left the others signed in until their next renewal, with the customer's data on screen.
`WebAuthStrategy.signOut()` tells them over a `BroadcastChannel`, and each drops its session with no redirect. The
message carries nothing, and only this origin can send one.

## 3. Permissions are claims, not roles

The realm's `commerce-api` client scope carries two protocol mappers. One is an
`oidc-audience-mapper` setting `included.client.audience` to `commerce-api`,
which is why `environment.model.ts` documents the scope as mandatory: without
it every service refuses the token. The other is named `permission` — an
`oidc-usermodel-client-role-mapper` with `"multivalued": "true"`,
`"claim.name": "permission"`, `"jsonType.label": "String"` and
`usermodel.clientRoleMapping.clientId` of `commerce-api`. The vocabulary it
projects is five client roles — `catalog:write`, `orders:write`,
`orders:cancel`, `inventory:admin`, `orders:admin` — and the realm's two users
differ precisely there: `demo` holds the first three, `browser` holds none.

The fifth is the one that makes this section's title literal, so it is worth
naming rather than leaving to a reader who checks. `orders:admin` is described
in the realm as "Act on an order the caller does not own (§11.4). A claim
`CancelOrderHandler` reads, never an endpoint policy. Grantable and granted to
nobody" — and `Ordering.Api/OrderingPermissions.cs`, which holds `orders:write`
and `orders:cancel` as constants, deliberately does not hold this one and
spends a paragraph on why: it is "a *claim* that `CancelOrderHandler` checks
against a loaded aggregate, not a *policy* an endpoint names — a question no
endpoint could answer, because the order is not loaded when the policy runs."
So the same realm role reaches the two hosts as two different kinds of thing:
one an endpoint can require before it does any work, one only a handler can
answer with the order in front of it. Nothing in this client reads it — no
screen acts on an order the user does not own — but it is the sharpest
illustration of what the `permission` claim is, which is why the count above
has to be right.

> **Superseded on 2026-12-14.** The vocabulary and `demo`'s share of it have
> grown since, and the backend's `deploy/compose/keycloak/realm-export.json`
> owns both lists. This client reads one of the newer roles, `orders:fulfil`,
> which `demo` holds and §24 is about. The count above is kept as written.

Roles go in; a claim comes out; the services read the claim. That is what
`core/auth/current-user.ts` mirrors: `decodeUser()` reads `permission` and the
three other claims this client actually uses, and nothing else. It does not
verify the signature, deliberately — every host validates its own tokens, and a
client that checked one would be asserting something it cannot enforce. What is
read here decides what is *shown*, never what is *allowed*.

`toPermissions()` exists because of one detail of that mapper: Keycloak's
multivalued mapper emits an array for two or more values and a bare string for
one. Spreading the scalar case would turn `"orders:write"` into twelve
single-character permissions, none of which match anything — a button that
silently stays hidden for exactly the user who has one grant.

The claim then shows up three times, and the repetition is the point:

- `tabs.page.ts` hides the Publish tab unless `hasPermission('catalog:write')`.
- `app.routes.ts` puts `permissionGuard(PERMISSIONS.catalogWrite)` on
  `tabs/publish`, so a typed URL is refused even though the tab is absent.
- `mapError`'s 403 branch produces a banner that names the permission.

A hidden button and a refused call are two different facts, and only the third
layer — the backend — decides anything. Note where that banner gets its text:
the permission comes from the route's own metadata
(`mapError(failure, { permission: PERMISSIONS.catalogWrite })`), never from the
response, because the response deliberately names none. Echoing one would be the
backend describing its own policy to a caller it has just refused.

The guard's redirect carries the name forward as a query parameter
(`/tabs/account?denied=catalog:write`), which is why the account page reads that
parameter reactively — see section 12.

## 4. Idempotency is keyed on the command id, so the id belongs to the form

`Common.Application/IdempotencyBehavior.cs` builds its key as
`$"{Subject()}:{TCommand.OperationName}:{command.CommandId}"`, where `Subject()`
is the authenticated principal's id (or the literal `"system"` when there is
none), and `OperationName` is a `static abstract` member each command declares
explicitly — `"catalog.product.publish"`, `"ordering.order.place"` — so that
renaming a CLR type cannot change a live key. The claim survives 24 hours
(`IdempotencyRetention.Window`), and a durable marker written inside the
transaction outlives it.

Three facts fall out of that key, and this client is built on all three:

1. **A retry under the same id is a replay**, not a second order.
2. **A concurrent second request under the same id is refused**, with 409
   `request.in_progress`.
3. **A retry after the result has expired** is refused with 409
   `command.already_committed` — the work happened, and the platform can no
   longer tell you what it produced.

Validation sits *outside* that behaviour, which is the fourth fact and the one
that shapes the state machine. `PublishProductValidator.cs` requires `CommandId`
to be non-empty and argues it in place: an omitted id binds as `Guid.Empty`, "a
single shared key rather than an absent one", and validation is the outer
behaviour, so its 400 is raised before any key is claimed.

`core/commands/command-id.ts` is that lifecycle written once, as a state
machine, rather than three lines scattered through two pages. `CommandIdentity`
mints an id per *form*. `onFailure()` records whether the failure was a
validation refusal (which claimed no key) or anything else (which may have
committed); `onEdit()` releases the id only in the first case; `onSuccess()`
mints a new one. A `command.already_committed` marks the identity permanently
spent, and no edit may release it — resubmitting changed data under a fresh id
is exactly the duplicate the mechanism exists to prevent.

One deliberate non-guard is worth naming. `CheckoutPage.placeOrder()` does not
block a double-click while a request is in flight. Two requests under one id is
the platform answering `request.in_progress` to the second, which is the
mechanism working as designed; suppressing it client-side would hide the thing
this client exists to demonstrate. `OrderDetailPage.cancel()` makes the opposite
choice for a reason specific to it: `CancelOrderRequest` carries no command id
at all — the wire body is `{ reason }` alone — so a second tap replays nothing,
it is a second uncorrelated write that can surface EF's
`request.concurrency_conflict`.

## 5. Four 409s, not one

`Common.Web` registers four exception handlers that all answer 409, and they
give contradictory instructions:

| `code` | Handler | What its `detail` tells a person |
|---|---|---|
| `request.in_progress` | `ConcurrentRequestExceptionHandler` | "A request with this command identifier is already in progress. Retry." |
| `command.already_committed` | `CommandAlreadyCommittedExceptionHandler` | "This command has already been applied and its result is no longer available; read the resource rather than retrying." |
| `request.concurrency_conflict` | `ConcurrencyExceptionHandler` | "The resource was modified by another request. Re-read it and retry." |
| `command.id_reused` | `CommandIdReusedExceptionHandler` | "This command identifier was already used for a different request; send a changed request under a new identifier." |

Two say retry. Two say do not. The handlers themselves argue that the
distinction must not be carried by the prose: RFC 9457 makes `detail`
human-readable, so a caller "switching on English prose breaks on a reword", and
each handler puts its discriminator in a `code` extension member instead. The
same member carries `Error.Code` on the failures `ResultExtensions` maps, so one
field answers the question on every problem response the platform produces.

`core/errors/error-mapper.ts` switches on `code` and never on `detail`. Its
`CONFLICT_KINDS` map is those four codes verbatim, and the fallback for a 409
with no readable code, or one it does not know, is `alreadyCommitted` — the
kind that forbids the retry. That asymmetry is deliberate: guessing "retry" on
a command that already committed is the one wrong answer that places a second
order, where guessing "already committed" on a retryable conflict merely makes
the user click again.

`error-banner.component.ts` then holds one sentence per kind, used only where
the backend sent no `title` of its own. Wherever the backend sent text, the text
is shown as sent.

**The fourth arrived after this section was written, and it carries more than
its `detail` says.** Until backend PR #371 merged ADR-057, "A command id is
bound to the fingerprint of the command that claimed it" (merge `7209b39`),
there were three handlers and this section said three. A second, different
command under an id already used was answered 200 with the first command's
result. ADR-057 stores only a *successful* command's result, behind a
fingerprint of that command, and refuses a different fingerprint without
running the handler. So `command.id_reused` proves two things: the id's first
command committed, and this one did not. Before the map knew the code, the
fallback read it as `alreadyCommitted`. That was safe, because the kind forbids
a retry, but it was wrong about the order: `alreadyCommitted` says this
request's work happened, and here the work that happened is the earlier
request's.

The realistic route to it is the one §4's state machine already argues about:
a failure after which the id is held, an edit the id survives, and a
resubmission when the first attempt had in fact committed.
`CommandIdentity.onFailure()` spends the id on `idReused` as it does on
`alreadyCommitted`. Under that id the form meets the same refusal for as long
as the result lives, and under a fresh one the edited request is a second
order. What the page does next depends on the page:

- **`CheckoutPage` stays where it is.** It keeps the edited address on screen,
  spends the basket (an order from it exists) and leaves Place order disabled.
  It does not route to the placed page, which would tell the customer that the
  order they just sent was placed. It does not offer the edited order under a
  fresh id either: that would certainly be a second order. Its note points at
  History, where the first is listed; until the order read landed it could
  point at nothing (§7, which records both). A deliberate second order goes
  back through the cart. This is the one terminal outcome on which checkout
  does not navigate away, the exception to
  "navigates away on both terminal outcomes" in §12's *State at a tab root
  never gets a teardown*: the way out is the back button, which pops the page
  and destroys it, so the next visit builds a fresh `CommandIdentity`.
- **`PublishPage` starts a new entry, as it does for `alreadyCommitted`, and
  for the same reason.** It never navigates, so a spent identity would leave
  the tab dead for the session. It refreshes the catalogue and keeps the
  edited values, and tells the user to check Products, where the product that
  does exist can be read, before publishing again.

Both pages say this in a note of their own under the form, because the
backend's `detail` ("send a changed request under a new identifier") is
written for a client, not for a customer.

## 6. 200, not 201

`Common.Web/ResultExtensions.cs` is, in its own words, "the one place §10.5's
status-code table is executed rather than remembered". `Result<TValue>` becomes
`Results.Ok(result.Value)`; a bare `Result` becomes `Results.NoContent()`; and
failures map `NotFound → 404`, `Rule → 422`, `Unavailable → 503`. There is no
`Created`, no `Location` header, and no overload that could produce one.

Both of this client's writes therefore answer **200 with a bare id in the body**
— `POST /api/v1/catalog/products` and `POST /api/v1/orders` — and the
cancellation answers 204. The spec this client was built from says 201 for both
writes (spec §2's table). The spec was wrong and the platform is right, so
`CatalogApi.publish()` and `OrderingApi.place()` are both typed
`Observable<string>` and read the id out of the body.

The absent `Location` is not an oversight either, and it leads directly into the
next section: a `Location` header has to point at something, and when the
results were written neither service exposed a per-resource GET. Catalog has
one since (§12, *Product detail is a route*); Ordering still has none.

## 7. There is no order read, and the client says so instead of inventing one

> **Superseded on 2026-10-05 by this section's last subsection, *What
> replaced it*.** The backend built a buyer's order read
> in blueprint-backend#501 (ADR-051, backend §10.7): a projection the BFF owns,
> served at `GET /bff/v1/orders` and `GET /bff/v1/orders/{id}`. Ordering still
> has no read, and `OrderingPermissions.cs` still has no `orders:read`; what
> stopped being true is that the *platform* has none. The section below is the
> claim as it stood, kept because its argument — say what is absent rather
> than invent it — is the one that subsection applies to a read that lags.
> It is a subsection rather than a section of its own so that the numbering
> other files cite stays whole.

`Ordering.Api/OrderingPermissions.cs` holds two constants and explains the
absence of a third: `orders:read` is "deliberately absent until there is a read
endpoint to require it — a service's vocabulary holds what its endpoints require
and nothing else, and a permission nothing requires is a dead name in the
realm". `OrderEndpoints.cs` bears that out: `POST /v1/orders` and
`POST /v1/orders/{id}/cancel`, and nothing else.

`core/api/ordering.api.ts` has `place()` and `cancel()` and no read, with the
omission recorded as the platform's rather than the file's. The consequence
lands on the screen: `OrderPlacedPage` renders the id it was navigated with,
states in one sentence that "the platform exposes no endpoint that reads an
order back, so no status is shown here", and does not poll. There is no spinner
waiting for a status that will never arrive, and no invented "Processing…".

The same absence explains the sentinel. When checkout's submission is answered
`command.already_committed`, the order exists, the platform no longer holds the
result, and there is no id — so `CheckoutPage` navigates to
`/tabs/cart/placed/already-committed` (`ALREADY_COMMITTED`, which lives in
`core/commands/command-id.ts` because two features need it and a feature never
imports another feature), and the placed page renders the honest paragraph: the
order exists, its id is not recoverable from here. With a read endpoint, that
page would look it up. Without one, saying so is the only truthful option.

### What replaced it: a projection, read as one

Backend ADR-051 and §10.7 of its `10-api-gateway.md` define the buyer's order
read, and blueprint-backend#501 built it: `Web.Bff/Endpoints/OrderEndpoints.cs`
maps `GET /v1/orders` and `GET /v1/orders/{id}` behind `RequireAuthorization()`
and calls nothing, answering from rows the BFF's own handlers write as
Ordering's, Payments' and Shipping's events arrive. This client speaks it
through `core/api/orders.api.ts`, and the four facts below are why the screens
over it are shaped as they are. They were checked against the backend as
blueprint-backend#501 merged it, which is later than the commit that *What it
was checked against*, at the top of this document, names for the rest.

**It asks for a session, not a permission.** The group requires an
authenticated principal and binds the subject from it, and there is still no
`orders:read` (§3). So History is shown while anybody is signed in and
`core/auth/signed-in.guard.ts` refuses a signed-out navigation to Account with
a reason — the tab hides, the guard refuses, the backend decides, as §3 has it
for permissions. Another buyer's order answers 404 rather than 403, and the
detail page shows the backend's own title and detail for it.

**It lags, so a 404 can mean "not yet".** A row exists once the projection has
absorbed an Ordering event, and an order nobody has attributed is invisible to
everyone, with the same 404 as one that does not exist. Order placed reads the
order the moment it arrives, which is exactly when the projection is most
likely to be behind, so `OrderPlacedPage` treats a 404 as "not recorded yet"
and keeps trying. It follows the order on the stream the BFF serves beside the
read (`OrdersApi.stream`, §12's *The order status is a stream, and the client
reads it with `HttpClient`*), and reopens it on the back-off `ORDER_STREAM`
in `core/orders/order-stream.ts` sets. The statuses it closes on are
`TERMINAL_STATUSES` in `core/api/types.ts`, read through `isTerminal` beside
the back-off. That list is `delivered` alone: `BuyerStatus.Of` ranks a
delivery above every cancellation and the projection absorbs Ordering and
Shipping events in whatever order they arrive, so a cancellation is not a
status nothing can outrank (#158). It never opens a stream inside a blocked
`authenticated` window, and a 429 on one lengthens the next wait instead of
raising a banner for a request the buyer did not make.

**`cancellable` is a hint.** The backend says so in as many words: the field
is computed from a projection that lags `Order.Cancel`, so it can read true
while the command answers 422. `OrderDetailPage` uses it to choose what to
offer, keeps the 422 handling `mapError()` already gives every rule, and after
a 204 reads the order again and says the progress follows — a cancellation the
command accepted is not yet one the read reports. Cancel moved to this page
from Order placed with everything §12's *A customer may not name the
platform's reasons* and *A response can outlive the state it was computed for*
argued about it.

**The status is the BFF's word, and the timeline is the BFF's timestamps.**
The vocabulary is closed — `placed`, `confirmed`, `dispatched`, `delivered`
and the three cancellation members `cancelled`, `out_of_stock` and
`declined` — and `BUYER_STATUSES` in `types.ts` mirrors it. The client maps no
saga state and derives no step: `shared/order-status.component.ts` names each
member, a member outside the set is rendered as sent, and the detail's
timeline draws each step where `OrderTimeline` keys it, with no date
arithmetic. An order that ended in a cancellation member is drawn as a
finished timeline whose last step is that ending, in no error colour, because
"payment declined" is how that order finished rather than a fault on this
screen. `refunded` is a flag beside the status, as the backend keeps it, so a
refund is a further step and never replaces the ending it followed.

## 8. The BFF names the gap rather than dropping the line

> **Superseded by §25.** The client no longer asks the BFF for a quote.
> Ordering refuses an order it cannot price and says how many products it had
> no price for, so the cart hints at a line listed in another currency and the
> quote's refusal is shown as sent. The section is kept as written.

`Web.Bff/Endpoints/QuoteResponse.cs` carries an `Unpriced` list, and documents
why: those are "the products asked about that Catalog returned no price for —
unknown, unpublished, or priced in another currency. Named rather than omitted:
a form that silently drops a line the customer chose is worse than one that says
it cannot price it."

A client is free to ignore that member, and would then show a quote silently
covering fewer lines than the cart holds. This one reads it twice.
`CartPage.isUnpriced()` marks the individual line — "Not priced in EUR" — and
`canCheckout()` requires `q.unpriced.length === 0`, so checkout is blocked
rather than proceeding with an order for a product the platform could not price.
The BFF went to the trouble of stating the gap; the screen is where stating it
has to mean something.

## 9. The total is the BFF's, and the client never computes money

> **Superseded in part by §25.** The rule stands: the client computes no
> money. The figures are Ordering's now and not the BFF's, and the currency
> comes from the cart through `checkoutGuard`, which took `quoteGuard`'s place.

`QuoteResponse.cs` says why the total is computed server-side at all: "the total
is computed here because every client would otherwise compute it, and two
clients computing a total is two places to get rounding wrong." That is the
rule, and this client follows it without exception: no page multiplies, divides,
sums or rounds an amount. Prices are rendered as the numbers they arrived as,
through one pipe, `shared/money.pipe.ts`: it hands the server's amount and
currency to `Intl.NumberFormat` and lifts `maximumFractionDigits`, so the
formatter pads `12.5` to `12.50` and never rounds a price held at
`PriceAmount`'s full scale (§12, "A product may cost nothing") to the
currency's minor unit. Writing a number differently is formatting; writing a
different number would be arithmetic, and the pipe's spec pins the difference.

It is worth seeing how much care the BFF puts into the arithmetic it is
protecting, because that is the argument for not duplicating it.
`CheckoutEndpoints.cs` parses Catalog's decimal strings with
`CultureInfo.InvariantCulture` and a deliberately narrow `NumberStyles` set —
`AllowThousands` is excluded, because under the invariant culture `"12,50"`
would otherwise parse as twelve hundred and fifty, "the exact hundredfold error
the invariant culture was supposed to rule out, arriving through the styles
argument instead". It then refuses a negative amount, refuses a reply whose
currency disagrees with the request, and refuses a product it did not ask about
or has already been answered — each a 500 naming the product, because each is a
contract violation between two services rather than a caller's mistake, and each
would otherwise surface only as a wrong total.

The client's side of that bargain is smaller and has the same shape. The
currency an order is placed in is carried from the quote rather than picked
again: `CheckoutPage.placeOrder()` sends the currency of the quote the handoff
holds, with no fallback, because a `?? 'EUR'` would be a guess about money — and
it would be read on exactly the path where the guess is certainly wrong, since
no quote means nothing priced this basket in any currency. `quoteGuard` refuses
the route without a quote, which is the reason that guard exists, and a press
after the quote is spent sends nothing.

The rule now buys the screen a basket total rather than costing it one.
`QuoteResponse.Total` is the sum of the line totals, `QuoteLine.LineTotal` is
`Amount * Quantity`, and both arrive computed — so the cart renders
"2 × 12.50 = 25.00" with all three of those numbers read off the reply, and its
total labelled `Total:`, every figure written by `MoneyPipe` rather than spelt
out here. The client multiplies nothing, which is
the same rule it followed when the arithmetic was not on offer. Section 12
records what it did then, and why.

## 10. `Retry-After`, the correlation id, and what CORS lets a browser see

`Gateway.Api/Program.cs` rejects over-limit requests through
`IProblemDetailsService` rather than writing JSON directly, "so a 429 is the
same shape as every other error the platform returns" —
`application/problem+json` carrying the `correlationId` and `traceId` members.
Its `OnRejected` handler sets `Retry-After` from the limiter lease's metadata
when the lease carries it.

Two headers then have to cross an origin boundary, and neither is
CORS-safelisted. The gateway's policy names both explicitly —
`.WithExposedHeaders("Retry-After", CorrelationIdExtensions.Header)` — and the
comment beside it makes the division of labour precise: the problem body carries
the same id as a `correlationId` member, but a body exists only where a problem
does, so "the header is what a 200 or a 204 still carries, so the body is the
fallback for whatever cannot read the header … and the header is the fallback
for every response the body does not exist on."

This client reads the body. `core/errors/problem-details.ts` documents
`correlationId` as one of `Common.Web`'s extension members, and
`mapError()` takes it from `body.correlationId` — never from `X-Correlation-Id`.
Every response this client shows an id for is a problem response by definition,
so the body is always there, and reading it depends on nothing but the response
being JSON. (The id itself is minted by the gateway's correlation middleware for
any request that arrives without one, so the client sends no such header
either.)

The id outlives the banner in the client's own log (#93). `ClientLog` is a
port in `core/log/` with one adapter, the console, and no network: it is the
seam a vendor or OpenTelemetry-web adapter goes into later.
`clientLogInterceptor` records each gateway failure as its mapped kind, with
this same body id. It records each command, which is a request whose body
carries a `commandId`, as accepted or as the kind of its refusal. The router
records each navigation's path. What it never records is fixed by its spec:
no query string, since the OAuth return carries its `code` in one; no body
field but the command id; no header, so no token; and no request that
`isGatewayUrl` (`core/config/gateway-url.ts`) says is not the gateway's,
which is where the requests that go elsewhere are named. An
accepted command carries no correlation id, for the reason above: the client
reads the body, and a 2xx has none.

`Retry-After` has no body equivalent, so it is read from the header, and read
defensively. `mapError`'s 429 branch handles a missing header, an empty or
whitespace-only one, and a non-numeric one — HTTP permits an HTTP-date form that
this gateway never sends, so a date is out of contract and must fall back rather
than be trusted as `NaN` seconds or, worse, `Number('')` coercing to a
false-fact zero. When the value cannot be read, the client substitutes
`RATE_LIMIT_FALLBACK_SECONDS` — 60, chosen because the authenticated policy is a
token bucket of 300 tokens replenished 300 per minute, so a minute is the honest
round number rather than a tuned guess — and sets `retryAfterIsFallback`, which
the banner renders as "the platform sent no readable Retry-After, so that is
this app's own estimate". A countdown presented as fact when it is a guess is a
lie the user cannot detect. Note what that sentence does *not* do: it does not
say why the value was unreadable. The response does not carry that, so naming a
cause would be the banner asserting a diagnosis it cannot make — which an
earlier wording did, blaming a CORS exposure that the next paragraph shows is in
place.

**What the backend's Task 0 changed.** That exposure is recent: it arrived with
`74539f9` ("feat(gateway): route catalog writes, expose Retry-After, add
mobile-app client"), merged to `main` in PR #200, alongside the correlation-id
exposure. Against a gateway at or after that commit, with `Cors__Enabled` set as
`deploy/compose/services/gateway.yml` sets it, the countdown a user sees is the
gateway's own number and the fallback is dead code on the happy path.

It stays, and the reasons are worth stating precisely, because one plausible
reason is not among them. A 429 from *this* gateway always carries the header:
`OnRejected` reads `MetadataName.RetryAfter` off the lease, and both policies —
a fixed window and a token bucket — leave `QueueProcessingOrder` at its default
`OldestFirst`, under which every rejection those two can produce carries that
metadata. The metadata-less lease the BCL can hand back needs `NewestFirst`,
which neither policy sets. So "the limiter rejected without saying for how
long" is not a case this client will meet, and the code comment on the constant
says so rather than claiming it.

What remains is everything between that gateway and `mapError`: a header that
arrives empty, whitespace-only, non-numeric or in HTTP's date form; an
intermediary that strips it; a deployment with `Cors__Enabled` off, where the
header is sent and the browser is not permitted to read it; and a gateway older
than `74539f9`, which is every gateway before the exposure landed. The header
forms are what `error-mapper.spec.ts` pins, one test each, alongside the header
being absent altogether — five cases, which is every shape `mapError` can be
handed. The client's answer to all of them is the same, and that is the point:
*unreadable* is a fact about the response, and saying what you do not know does
not require knowing why you do not know it.

**The scope the client models is the scope the gateway enforces, and for a
while it was not.** Reading the number right is only half of honouring a 429;
the other half is knowing what the refusal covers.

The gateway has two limiter policies and picks between them **by route**.
`Gateway.Api/appsettings.json` names a `RateLimiterPolicy` on each YARP route,
and `Program.cs` defines the two it names:

| Route | Match | Policy | Budget |
| --- | --- | --- | --- |
| `catalog-public` | `GET /api/v1/catalog/**` | `anonymous` | fixed window, 100/min, keyed on remote IP, no queue |
| `catalog-own` | `GET /api/v1/catalog/products/mine` | `authenticated` | token bucket, 300/min, keyed on the subject claim, queue of 10 |
| `catalog-write` | `POST /api/v1/catalog/**` | `authenticated` | " |
| `ordering` | `/api/v1/orders/**` | `authenticated` | " |
| `inventory-admin` | `/api/v1/inventory/**` | `authenticated` | " |
| `web-bff` | `/bff/**` | `authenticated` | " |

`catalog-own` is the one `GET` under the catalogue prefix that `catalog-public`
does not take: a seller's own list names a caller, so it has a literal route,
and YARP prefers a literal path over a catch-all (backend ADR-074).
`isPublicCatalogueRead` makes the same exception.

Two things in that table are easy to get wrong, and this client got both wrong
in turn. The first is that the *method* is part of the route: publish POSTs to
the exact URL the listing GETs — `catalog.api.ts` builds one `base` for both —
and the two are limited by different buckets with different keys and a
threefold difference in budget. The second is that `anonymous` names the
policy, not the caller. A signed-in customer's listing takes `catalog-public`
too, because the route is what selects the policy; their listing is limited at
100 a minute keyed on their IP, while their quote is limited at 300 a minute
keyed on their subject. (The authenticated policy's key falls back to the IP
when there is no signed-in user, which is reachable: `UseRateLimiter` runs
after `UseAuthentication` but *before* `UseAuthorization`, so an unauthenticated
request to an authenticated route is limited before it is refused.)

This client used to model all of that as one countdown per page: a
`RetryCountdown` field on Cart, Checkout, Order placed, Products and Publish,
each watching its own page's error signal. Five independent clocks over two
shared buckets, and the mismatch was visible to a customer. A 429 on Get quote
disabled Get quote; switching to Products left every control there live,
because that tab was constructed before the refusal and never heard about it;
the next publish hit the same empty bucket and was refused again. The client
knew that would happen and did not say so. Worse for Checkout and Order placed,
which are pushed routes rather than tab roots: leaving and returning mid-window
built a fresh countdown at zero, and the wait vanished without ever being
served.

So the windows moved to `core/errors/rate-limit.ts`, and there are exactly two
of them, because the gateway has exactly two policies. `RateLimitWindows`
provides `catalogue` and `authenticated` in root; Products binds the first and
every authenticated screen binds the second: Cart, Checkout, Order placed,
the History list and detail, and Publish. `catalogue` is named for what
it governs rather than for the gateway's own policy name, because "anonymous"
is actively misleading from this side — it is the window a signed-in customer's
listing lands in as well.

The intermediate version of this is worth recording, because it looked right
and was not. It partitioned by whether the request carried an `Authorization`
header, on the reasoning that `authInterceptor` attaches a bearer to every
gateway request once there is one. That rule files a signed-in catalogue
refusal — the tightest budget in the system, and the one the infinite scroll
draws on — against the ordering bucket, so Get quote, Place order, Cancel and
Publish would all go dead for a limit that does not govern them, and Products
would go dead for a Publish refusal it never shared a bucket with. Signed in,
the two windows collapse into one. That is the single-window design this
section's own reasoning rejects, arrived at by accident.

What opens a window is `rateLimitInterceptor`, not a page, and that is forced
rather than tidy: a refusal provoked by one page has to disable the actions on
every other page drawing on the same bucket, and a page reporting its own
errors can only ever silence itself. Because the partition comes from the route
and the method, the interceptor reads nothing another interceptor must have
written first — so its position in the chain does not matter, which is one
fewer invariant than the header-based version needed.

*Amended (#326).* One service behind the gateway now limits on its own: the
BFF's assistant answers 429 from its `assistant-start` policy and from its
conversation capacity, with no `Retry-After`
(`Web.Bff/Assistant/DependencyInjection.cs`). Filed as the gateway's, either
would open the `authenticated` window for the fallback minute and take Cart,
Checkout and History down for a limit that does not govern them. So a request
can carry `SERVICE_LIMITER` (an `HttpContextToken` beside the interceptor),
and the assistant's every request does: on such a request a 429 without
`Retry-After` is the service's, since the gateway's always carries one, and it
closes the window as any admitted request does. The gateway's 429 on the same
route still opens it. There are still exactly two windows; the token says
which refusals are not the gateway's, and adds no third. The residual is the
three cases above in which the gateway's own 429 arrives with no readable
header: on an assistant request it is taken for the BFF's and opens no window,
and the next refused request to the `authenticated` bucket from outside the
assistant opens the fallback one instead.

*Amended (#350).* That residual is closed. The BFF now marks its own
refusals: each is a problem body whose `code` is `assistant.rate_limited` or
`assistant.conversations_full`, still with no `Retry-After`, and the
gateway's 429 carries no `code` (blueprint-backend PR #1487, its §10.5's 429
row). So on a `SERVICE_LIMITER` request the token's exemption now keys on a
`code` being present, read from the parsed body or from the text the
assistant's `responseType: 'text'` requests leave it as, and no longer on the
header being missing. A gateway 429 whose header did not survive carries no
`code` either, and opens the fallback window on an assistant request as on
any other.

Three rules govern closing a window, and all three come from one observation:
the limiter either admits a request or rejects it with a 429, so anything else
coming back means this request was admitted. A response of any status closes
the window. A failure that is not a 429 closes it too — a 503 came from
*behind* the limiter, and keeping the action dead for the rest of the minute
would be this client enforcing a limit the gateway is not. A status of 0 — a
network failure, a timeout, a CORS rejection — changes nothing, because nothing
reached the limiter or nothing came back from it, and releasing an action on no
evidence just walks it into another refusal. (The authenticated policy's queue
of 10 is the one case where an admission is not proof the bucket had tokens
when the request arrived: a queued lease is granted at replenishment, which is
the moment the bucket refills, so the window is stale by then either way. The
anonymous policy queues nothing.)

Two smaller properties, both of which the per-page countdown could afford to
ignore and an app-scoped window cannot. The countdown is computed from a
deadline rather than decremented once per tick, because a tick is not a second:
a backgrounded tab throttles its timers to roughly one a minute and a suspended
Capacitor WebView stops them entirely, so counting ticks means coming back to
the app after a minute away and finding 29 seconds left on a window that
expired while you were gone. And a close carries the window's epoch as it stood
when its request went out, so a slow success cannot cancel a window some other
request's refusal opened while it was in flight.

The honest caveat: 300 requests a minute with a queue of 10, and 100 a minute
for the catalogue. No human tapping buttons reaches either. This was never a
bug users were hitting. It is the model being wrong in a way that becomes a
real one the moment a retry loop is added — and the catalogue's infinite
scroll and Order placed's stream reopening (`core/orders/order-stream.ts`, §7)
are the nearest things this client has to one. The reopening draws on the
`authenticated` window and consults it before sending; the scroll is why
`canLoadMore` consults the window and not just its own last error.

## 11. The gateway is the only host the client calls — and Publish needed a route for that to stay true

`catalog-public` matches `GET` alone, and the route file argues the restriction
rather than assuming it: a separate `catalog-write` route exists "because the
two differ in every field that matters — policy, limiter, and the reason each
exists", and keeping them apart is what stops "a public listing [becoming] a
public publish by widening one line".

That has a blunt consequence for this client. Until `catalog-write` existed,
`POST /api/v1/catalog/products` had no matching route at the edge at all: the
publish screen's request 404'd at the gateway without ever reaching Catalog.
That was true while the screen was being written. It is no longer: the route
landed on backend `main` in the same commit as the `Retry-After`
exposure, and the Playwright smoke now proves it end to end — the publish
succeeds and the product appears on the Products tab.

The alternative, during that window, was to call `catalog-api` directly.
Compose does publish it — `127.0.0.1:5102:8080` in
`deploy/compose/services/catalog.yml`, as it publishes `ordering-api` on 5101
and `web-bff` on 5200 — so the call would have worked on a developer's machine.
It was refused for three reasons, in increasing order of seriousness. Those
ports are a local debugging affordance and do not exist in a deployment where
the gateway is the ingress. Only the gateway is configured for CORS
(`Cors__Enabled` appears in `gateway.yml` and nowhere else under
`deploy/compose/`), so under this Compose configuration a browser could not
read the response. (Scoped deliberately: the grep behind that parenthesis covers
what Compose *configures*, and a service enabling CORS from its own `Program.cs`
would not appear in it.) And the edge is where the authorization policy, the
rate limiter and the correlation id are applied — a client that goes around it
is not exercising the platform, it is exercising one service with the platform
switched off.

So `environment.model.ts` holds exactly one `gatewayBaseUrl`, and
`auth.interceptor.ts` attaches the bearer to that origin and to nothing else.
The comparison is a boundary check rather than a bare `startsWith`, because
`http://localhost:5000` is a prefix of `http://localhost:50001` and a token sent
to the wrong host is a token leaked to it.

One configuration fact belongs here too, because it looks arbitrary and is not.
This application's dev server runs on port **5173**, not Angular's default 4200
(`angular.json`, `serve.options.port`). The realm's `web-app` client lists
`http://localhost:5173/*` in `redirectUris` and `http://localhost:5173` in
`webOrigins`, and `gateway.yml` sets
`Cors__Origins__0: "http://localhost:5173"`. A client that needed any of those
changed would be a client the backend has to accommodate, which is backwards.

**One request goes elsewhere, and it is the bytes of a product image (#108).**
The backend decided that no service carries an upload (its ADR-106): the BFF
signs a short-lived `PUT` for one key, and the client sends the file straight
to the object store at whatever host the URL names — `127.0.0.1:8333` under
Compose, a managed store in a deployment. So the rule above holds for every
call that reaches the platform's policy and stops at the store, and the
argument for keeping it does not reach there either: the store applies no
authorization policy, no limiter and no correlation of its own, and the
signature in the URL is the whole of its authorization. That is why
`ProductImagesApi.upload` is the one request *this client's own code* sends
that the two interceptors leave alone. `isGatewayUrl` answers no for the
store's host, so no bearer goes to it, and its refusals are not filed against
a gateway bucket. It is not the only request they pass over: the same test
leaves alone every request to a host other than the gateway's, and
`angular-oauth2-oidc` sends Keycloak's discovery, key and token calls through
this `HttpClient` to the identity provider's host. Those are left alone for
their own reasons: a bearer attached there is a token leaked to another host,
the token call is what obtains it, and a 429 from Keycloak's limiter is not a
gateway bucket and must not disable the app's actions. The URL is never built
here: it arrives in the BFF's answer, and the client sends `Content-Type` from
the headers the signature covers. `Content-Length` it cannot set, because the
browser forbids it, so the body is the file whose size was declared.

The browser still needs the store to admit this page's origin, and the
question is §15's one more time. Measured against the Compose stack on
2026-10-18: SeaweedFS answers a `PUT` preflight from `http://localhost:5173`,
`https://localhost` and `capacitor://localhost` alike, by reflecting the
origin, and nothing in the backend's tree configures that. A deployment's
store is the deployer's, and its CORS rule is one more line the deployer owes
this client, beside the gateway's and the realm's.

CORS is not the emulator's problem; the host is. The Compose BFF signs for
`127.0.0.1:8333` and the image edge serves from `127.0.0.1:9000`, and inside
an Android emulator both are the emulator itself (§15). So the round trip needs
`adb reverse` for both ports, as Keycloak's issuer needs it for 8080, or every
emulator upload ends `failed`. #77, the emulator round trip, carries that
until it is run.

## 12. Deviations from the spec, and what execution discovered

Each of these is written as the claim that turned out to be wrong, what is
actually true, and where in this client the truth shows.

### The quote's total was not the basket's total, and now it is

*The claim.* `QuoteResponse.Total` is the price of the cart, so the cart renders
it as one.

*What was true, and why the claim failed.* `GET /bff/v1/checkout/quote` took
repeated `productId` query parameters and one `currency`, and nothing else. The
request carried no quantities. `CheckoutEndpoints.cs` deduplicated the ids
(`productId.Distinct()`), asked Catalog for one price each, and returned
`lines.Sum(line => line.Amount)` as `Total`, where `QuoteLine.Amount` is the
price of one unit. For two of product A and one of B, the total was `A + B`.
Correct against its own contract, and not the basket.

*What the client did about it.* `CartPage` had two ways to present that number
and both were refused. Multiplying the line prices by the cart's quantities
would have been the client computing money, which is precisely what section 9
forbids and what the BFF computes server-side to prevent. Labelling the figure
"Total" would have been a false statement about the customer's basket. So the
cart labelled it for what it was — **"Quoted unit prices"**, with a note that
the platform prices products rather than baskets — and showed each line's
quoted unit price beside its quantity. The e2e smoke asserted that exact string
rather than the word "Total", which is how the mismatch was caught in the first
place.

*What is true now.* Backend PR #201 merged ADR-045, "The checkout quote takes
quantities". The endpoint is `POST /bff/v1/checkout/quote` with a body of
`{ currency, lines: [{ productId, quantity }] }` — a body rather than a
`quantity` array beside the `productId` one, because ASP.NET binds two repeated
parameters independently and nothing then enforces that the *n*th quantity
belongs to the *n*th id. `QuoteLine` gained `Quantity`, echoed from the request
so the reply stands alone, and `LineTotal`, which is `Amount * Quantity`
computed by the BFF; `Amount` keeps its name and its meaning as the unit price,
because a cart renders "£12.50 each" beside the line total. `Total` is the sum
of the line totals — the basket. A product named by more than one line is
**merged** rather than refused or dropped, because `Order.AddLine` merges the
same basket one service over, and the reply echoes the summed `Quantity` so the
merge is visible. The bounds moved to
`Common.Contracts.Ordering.V1.OrderLimits` — `MinQuantity` 1, `MaxQuantity` 999
checked against the *merged* quantity, `MaxLines` 100 — so that
`PlaceOrderValidator` and the BFF's `QuoteRequestValidator` read the same
numbers and a quote can never price a basket the order would refuse. `v1`
changed in place; there is no `/v2`.

*Where it shows now.* `CheckoutApi.quote()` takes the cart's lines and POSTs a
`QuoteRequest`; `CartPage.getQuote()` hands it `{ productId, quantity }` per
line — narrowed from `CartLine`, which also carries the listing price that the
pricing endpoint has no business being told, the same narrowing `CheckoutPage`
does when it builds `PlaceOrderItem`. Nothing deduplicates on the way out: the
`new Set(productIds)` the old client used was right when a repeated id carried
no information and would discard a quantity now. `CartPage.quotedLines` keys
the reply's lines by product id and the template renders
`{{ quantity }} × {{ amount }} = {{ lineTotal }}`, every figure read off the
reply; the total is labelled **`Total:`**, which is what the e2e smoke now
looks for. The bounds are not mirrored in `types.ts` and nothing here enforces
them: past them the platform answers a field-keyed 400 that `mapError()`
already surfaces, and a second copy of a limit is a copy that drifts from the
one actually enforced — the same argument `CheckoutEndpoints.cs` makes for not
re-checking Catalog's id ceiling.

The client's own rule did not change; what the platform could offer did. That
is the ADR's reading of it too — "the rule was right and the endpoint could not
honour it" — and this client's relabelling is the evidence it cites.

### A product may cost nothing

*The claim.* A price is a positive number, so a falsy price means "no price".

*What is true.* `PublishProductValidator.cs` requires `NotNull()` and
`GreaterThanOrEqualTo(0)`. Zero is a legal, publishable price. (The upper bound
is storage's — `PriceAmount` is `decimal(19,4)` — and the validator refuses at
`999_999_999_999_999.995m` so that `Money.Of`'s half-to-even rounding cannot
push a legal value into an overflow at `SaveChanges`.)

*Where it shows.* `CartPage.quotedLines` is a `Record<string, QuoteLine>` — a
record of *lines* rather than of amounts, and that is what makes the template's
`@if (quotedLines()[line.productId]; as quoted)` safe: a line object is never
falsy, so a missing lookup is the only thing the guard can mean. While the same
record held numbers it had to be tested with `!== undefined`, because
`@if (price; as p)` would hide a free product as though it had never been
quoted. A test pins it — a line quoted at zero renders. The same reasoning
appears one level down in the publish form — see `Validators.required`, below.

### A customer may not name the platform's reasons

*The claim.* `CancelReasons` is the wire vocabulary, so a cancel screen offers
the customer all five codes.

*What is true.* Four of the five are facts the platform discovers rather than
choices a person makes: `out_of_stock` and `stock_timeout` come from the
fulfilment saga, `payment_declined` and `payment_timeout` from Payments. And
`OrderEndpoints.cs` stamps every cancellation arriving through the HTTP route
with `CommandOrigin.User`, whatever code was sent — the origin is "not the
caller's to state".

*Where it shows.* `core/api/types.ts` mirrors all five codes, because that is
the wire vocabulary and the backend refuses a sixth with a 400 keyed `Reason`
("Not a known cancellation reason."). Since the backend's ADR-087 the cancel
route accepts `customer_request` alone and refuses the other four the same way,
so `CancelOrderReason` is that one code and `OrderingApi.cancel` takes it,
while `CancelReason` stays the platform's whole vocabulary.
`OrderDetailPage` offers none of them: it
sends `customer_request` and says so on screen ("Cancelling here is recorded as
the customer's own request"). The alternative would let a customer record
"cancelled because payment was declined, origin user" — a statement about an
incident that did not happen — and the backend's own comment notes that
`payment_declined` and `payment_timeout` are one dimension value apart on the
`orders.cancelled` metric and "a different incident", so a mis-picked code lands
in the data operators read during one.

### Navigating to a tab does not reload it

*The claim.* Going back to the Products tab after publishing re-runs the page
and shows the new product.

*What is true.* `IonRouterOutlet` delegates to Ionic's `StackController`, which
keeps a per-stack list of views and, for a URL it has already activated, returns
the cached `ComponentRef` (`StackController.getExistingView`, which also calls
`changeDetectorRef.reattach()`) rather than constructing a new one. A tab root's
constructor runs once per app session, not once per visit.

*Where it shows.* `core/catalog/catalog-refresh.ts` exists for exactly this. The
publish page cannot call `ProductsPage.reload()` — a feature never imports
another feature, enforced by an ESLint rule and by `core/boundaries.spec.ts` —
so it calls `CatalogRefresh.request()`, which bumps a version signal that
`ProductsPage` watches in an `effect()`. A publish must *ask* the catalogue to
reload; nothing about arriving there does it. A request that lands inside an
open catalogue window is held and taken when the window closes, so the listing
is not emptied into a limiter that is refusing (#161). The smoke proves the
mechanism rather than the outcome: the new product appears after a tab click,
with no `page.reload()` anywhere in the test.

`ProductsPage`'s `constructedAtVersion` watches through that idiom: it captures
the value it was built with and compares against it, because an `effect()`
runs once immediately over every signal it reads and that first run is the
construction's own work. A version counter never repeats, so the value it was
built with is the only one it needs. `OrdersPage`'s `lastSeen` starts from the
subject it was built for in the same way but moves with every change, because
a subject can come back — A, then B, then A again — and the return has to
clear B's list too. The subject effects of `OrderPlacedPage` and
`OrderDetailPage` take the same `lastSeen` form, for the same reason. What
`OrderPlacedPage` gave up is the idiom on its order-id effect, whose first run
has to start the poll.

History is the second tab root whose content changes behind it, and it answers
differently from Products, because nothing can ask it to: a placement, a
cancellation and the platform's own progress all change the list, and the last
has no caller. So `OrdersPage` reloads from `ionViewWillEnter`, on every
arrival but one into a blocked rate-limit window (spec §5.7).

### `provideIonicAngular()` does not install `IonicRouteStrategy`

*The claim.* Ionic's provider function sets up Ionic's routing behaviour.

*What is true.* `provideIonicAngular()`
(`@ionic/angular/dist/standalone/providers/ionic-angular.js`) provides the
config token, an initializer that boots the custom-elements build,
`provideComponentInputBinding()`, `AngularDelegate`, `ModalController` and
`PopoverController`. It does not provide a `RouteReuseStrategy`. Angular's
default strategy compares only `routeConfig` identity, so navigating
`placed/A → placed/B` hands the second order the same component instance and the
same `ActivatedRoute`, and a page that read `route.snapshot` once would show the
first order's id for ever after.

*Where it shows.* `app.config.ts` provides
`{ provide: RouteReuseStrategy, useClass: IonicRouteStrategy }` explicitly. That
is the app-wide fix; `OrderPlacedPage` additionally reads its id through
`toSignal(this.route.paramMap…)` rather than leaning on a fact maintained three
files away.

*And the limit, because it bit this client too.*
`IonicRouteStrategy.shouldReuseRoute`
(`@ionic/angular/dist/common/utils/routing.js`) compares `future.routeConfig`
against `curr.routeConfig`, then `future.params` against `curr.params`. Those
are **route** params. Query params are not compared at all, so
`/tabs/account` → `/tabs/account?denied=catalog:write` reuses the component by
design. That URL is precisely what `permissionGuard` redirects a refused
navigation to, and Account is a tab root whose constructor has usually already
run — so `AccountPage.denied` subscribes to `queryParamMap` instead of reading a
snapshot. Reading the snapshot would mean a user who had opened Account even
once was afterwards redirected there by the guard and shown nothing at all.

### State at a tab root never gets a teardown

*The claim.* Leaving a page and coming back rebuilds it, so per-page state gets
a fresh start eventually.

*What is true.* Ionic's `setBack` (`stack-utils.js`) keeps
`v.stackId !== view.stackId || v.id <= view.id` — it prunes only the views
*above* the one being returned to, within the same stack, and touches other
stacks not at all. `StackController.setActive` then destroys exactly the views
the new list dropped. A tab root has the lowest id in its stack, so nothing
above it ever includes it: it is reattached, never destroyed, for the life of
the app session.

*Where it shows.* Two pages hold a `CommandIdentity`, and they escape a spent
one differently because their positions differ. `CheckoutPage` sits deeper in
the Cart tab's stack and navigates away on both terminal outcomes, so it is
genuinely rebuilt — a later visit constructs a fresh identity and it needs no
in-place recovery. `PublishPage` is a tab root and never navigates anywhere, so
a spent identity there would be permanent and the Publish tab dead for the rest
of the session. It therefore recovers in place: `command.already_committed` is
treated as the completed submission it is — the platform is saying the product
exists and it no longer holds the result — so the handler clears the error,
records the published id as the `already-committed` sentinel, calls
`identity.onSuccess()` to mint a fresh id, resets the form, and asks the
catalogue to refresh. One backend code, two client answers, because one page can
be rebuilt and the other cannot.

`AccountPage` carries a smaller instance of the same fact, documented in place
and deliberately left: a failed sign-in banner survives a tab switch, because
nothing tears the page down. It stays because that loop is *open* — the Sign in
button that clears it is always enabled — where the publish page's spent
identity was a closed loop with a disabled affordance.

### A rejection is not an `HttpErrorResponse`

*The claim.* Everything a client catches is an HTTP error, so the error mapper
can take one.

*What is true.* `angular-oauth2-oidc@22.0.2` rejects `loadDiscoveryDocument()`
with a bare string in at least two places — `reject("issuer must use HTTPS…")`
and `reject('discovery_document_validation_error')`. There is no response to
read a status or a body from.

*Where it shows.* `mapError()` takes `unknown`, narrows internally, and returns
a `retry` kind for anything it does not recognise. That branch was added for
`CartPage`'s sign-in retry, the first call site that is not an `HttpClient`
error handler; `AccountPage`'s `signIn()`/`signOut()` catch blocks annotate the
failure `unknown` for the same reason — annotating it `HttpErrorResponse` would
be a claim the runtime does not honour.

### The auth initializer must never reject

*The claim.* If identity cannot start, the application cannot start.

*What is true.* `provideAppInitializer` hands its promise to bootstrap and a
rejection aborts bootstrap entirely; `main.ts`'s
`bootstrapApplication(...).catch((err) => console.error(err))` logs the failure
and does not recover from it. The whole application renders a blank page —
including the anonymous product catalogue, which has nothing to do with
identity.

*Where it shows.* `WebAuthStrategy.initialize()` catches, resolves, and leaves
the app in its signed-out state, and `AuthService.initialize()`'s contract says
so on the interface, so a future native strategy inherits the requirement. It
then distinguishes the two failures it caught, using
`OAuthService#discoveryDocumentLoaded` — the library sets it true once
`loadDiscoveryDocument()` has read the document, before it fetches the signing
keys, and never clears it. If the document was read and the key fetch or
`tryLogin()` failed, a stray `access_token` may already sit in
storage that this strategy never adopted, so `logOut(true)` clears it and makes
the two states agree. If discovery itself failed, `signIn()` must retry it:
`initCodeFlow()` with an empty `loginUrl` does not navigate — it subscribes to a
`discovery_document_loaded` event and returns, and since discovery already
failed, nothing will ever fire it. Without the retry, Sign in would be a button
that silently does nothing for ever, which is a worse bug than the blank page
that prompted the fix.

### A response can outlive the state it was computed for

*The claim.* A response answers the request that produced it, so applying it is
always safe.

*What is true.* It answers the state that existed when it was sent. Two places
here can invalidate that state mid-flight: `ProductsPage.reload()` (triggered by
a publish) starts a new pagination sequence while a `loadMore()` is outstanding,
and `CartPage.invalidateQuote()` (a currency change) supersedes a quote still in
flight.

A quote has a second, sharper version of the same problem, and it is answered in
the store rather than on the page. A quote is a statement about one basket, and
the basket can change from a screen that has never heard of quotes:
`ProductsPage.addToCart()` calls `CartStore.add()` directly. Invalidation that
hung off the cart page's own steppers and currency select therefore missed it,
and `quoteGuard` went on admitting `/tabs/cart/checkout` with a total priced for
a basket the customer no longer had. So `CartStore` carries a `version` bumped
by every mutation that changes the lines — the same shape as `CatalogRefresh` —
and both holders of a quote (`CheckoutHandoff`, which the guard reads, and
`CartPage`, which decides whether Checkout is enabled) record the version they
were quoted at and report nothing once it moves. They compare against one
counter, so they cannot disagree. The version is captured when the request is
ISSUED, not when the reply lands, or a reply overtaken by an `add()` from
another tab would stamp itself fresh.

*Where it shows.* Both carry a generation counter, captured when the request is
issued and re-checked when it lands; a response from a superseded generation is
dropped. The products page still calls the infinite scroll's `complete()` on the
dropped branch, because Ionic's `InfiniteScroll` will not fire again while its
internal `isLoading` flag stands — skipping it would reintroduce the hang the
guard exists to avoid. A `switchMap` was rejected because it hides the drop
rather than stating it, and because `load()` has three call sites with different
completion semantics.

`CartStore` closes a related race by object identity rather than a flag: its
persistence `effect()` refuses to write the exact array the store was
constructed with, so a flush landing while `restore()` is still awaiting storage
cannot persist `[]` over a real cart. A `hydrated` boolean was refused twice
over — set and cleared inside `restore()` it is a structural no-op under
zoneless change detection, and wired correctly it would make any `CartStore`
whose caller forgot to call `restore()` stop persisting silently.

### `Validators.required` accepts `0`

*The claim.* A required validator rejects a falsy value, so a required number
field cannot submit zero.

*What is true.* `@angular/forms`' `isEmptyInputValue` is
`value == null || lengthOrSize(value) === 0`, and `lengthOrSize` returns a
length only for strings, arrays and `Set`s — for the number `0` it returns
`null`, so `0` is *present*, not empty.

*Where it shows.* `PublishPage`'s amount control is
`new FormControl<number | null>(null, { validators: Validators.required })`.
That is what lets the form send the free product
`PublishProductValidator.cs`'s `GreaterThanOrEqualTo(0)` permits, while still
refusing a blank field — which binds `null` and is genuinely empty. The nullable
control type mirrors the backend's own `decimal?`, for the reason that field
states: a bare `decimal` cannot say "absent", and an omitted amount would bind
as 0 and publish a free product indistinguishable from a deliberate one.

### The listing carries stock, and null is not none

*The claim.* A listing row is `name`, `amount` and `currency` with an optional
thumbnail (spec §5.1), so the client learns that a product cannot be had only
after the order is placed, when the fulfilment saga cancels it as
`out_of_stock` (§12, "A customer may not name the platform's reasons").

*What is true.* `ProductSummaryDto.cs` ends in `int? QuantityAvailable`, which
its own summary calls "Inventory's level … null where never reported".
`GetProductsHandler.cs` LEFT JOINs `catalog.StockLevels`, and
`StockLevelProjection.cs` writes a row there only on a `StockLevelChanged`. So
a number is Inventory's level as Catalog last projected it, and null is a
product Inventory has never reported on — not one it has none of. Neither is a
reservation: that is Inventory's, taken when the order is placed.

*Where it shows.* `ProductSummary.quantityAvailable` mirrors the member, and
`features/products/stock.ts` reads it as four states: null says nothing, zero
or below is out of stock with Add disabled, at or under its named threshold
says how many are left, and above it says in stock.
`core/catalog/catalog-availability.ts` keeps the levels the listing has shown
this session so the cart can warn about a line that asks for more — and only
warn: the quote
and the order go ahead, because the level is a projection and the refusal, if
there is one, is the platform's to make on the path that already exists for it.

### Publish has no thumbnail URL

*The claim.* A published product may carry a `thumbnailUrl`, optional (spec
§5.1 and §5.5).

*What is true.* `PublishProductCommand.cs` takes `ImageKey` — "the key a BFF
upload returned and never a URL" — and has no `ThumbnailUrl`. The backend sets
no `UnmappedMemberHandling`, so a `thumbnailUrl` in the body is ignored and the
bind succeeds with `ImageKey` null: the seller pressed Publish, saw success,
and the product listed bare, with nothing in the client able to tell. The read
side is unchanged: `ProductSummaryDto` still serves `thumbnailUrl`.

*Where it shows.* `PublishProductCommand` in `core/api/types.ts` has no
`thumbnailUrl`, only an `imageKey` that stays unset until the upload (#108)
supplies one, and the Publish form has no such field. A spec asserts the
body's keys rather than only its values, because a value check cannot see an
extra member the backend would drop.

*Amended (#1003).* The photo behind the key is not the file the seller picked. The backend copies an upload's bytes to
a public address as they are, and a photo carries where it was taken. `image-reencoder.ts` therefore draws the image
and uploads the drawing, 4096 pixels on its longer edge at most, and an image the browser cannot draw is refused rather
than sent as it was. The cost is one more lossy step for a JPEG. Stripping the metadata alone was rejected, because it
needs a parser for each format, and one it reads wrongly leaks in silence.

### Tooling: `ng new`, not `ionic start`; Vitest 4, not 5

*The claim.* The spec says the application is "generated by the Ionic CLI"
(spec §3).

*What is true.* `@ionic/cli`'s latest published version is 7.2.1, last modified
2025-03-18, and its starter templates predate Angular 22.
`@ionic/angular@9.0.3` ships an `ng add` collection and peers
`@angular/core >=18`.

*Where it shows.* The workspace was generated with `ng new` and then
`ng add @ionic/angular@9.0.3`, which produces the same standalone application
against a current Angular. Two further scaffold facts came out of that. Angular
22's default schematic no longer wires ESLint at all, so it was added separately
(`ng add @angular-eslint/schematics@22.5.0`); and it installs no `zone.js` —
`@ionic/angular` lists it as an *optional* peer — so
`provideZonelessChangeDetection()` is stated explicitly in `app.config.ts`
rather than left implicit. Several comments in this repository turn on zoneless
scheduling being real, and that is not a fact worth inferring from a default.

The test runner is Vitest **4.1.11**, not 5: `@angular/build@22.1.8` declares
`"vitest": "^4.0.8"` in its peer dependencies, and `@angular/build:unit-test` is
what `ng test` runs. Its `coverage` option is a plain boolean rather than an
object — worth recording, because the obvious object form fails.

### The order status is a stream, and the client reads it with `HttpClient`

*The claim.* Spec §5.4: the status is polled, "because the read is a
projection and nothing pushes", and §7's paragraph on the lag said the polling
is deleted when a stream exists.

*What was true.* blueprint-backend `64225e0` serves
`GET /bff/v1/orders/{id}/events` (`OrderEndpoints`, `OrderEventStream`,
ADR-108): `text/event-stream`, an `order` event carrying the whole `OrderDetail`
with the row's `AsOf` as its `id:`, a `retry:` hint, a `: keep-alive` comment,
and resume from `Last-Event-ID`. The detail route's answer comes first, so a 404
is answered *before* a stream opens — the "not recorded yet" case is a failed
open, not an event. The server ends the stream on `delivered`, on its own
lifetime and on an erasure, and the client opens it again.

*Why not `EventSource`.* It cannot set `Authorization`, and the access token
does not go in a query string. A reader over `fetch` was the issue's suggestion;
`HttpClient` with `reportProgress` and a text response is the same thing one
layer up, because a download progress event carries the text received so far.
That keeps the auth interceptor, the rate-limit interceptor and `mapError` on a
request they would otherwise have to be re-implemented for, and it needs no
change to `app.config.ts`. The cost is that the response is held whole until
the stream ends, which its lifetime bounds. A text response also keeps an
error body as a string, so `OrdersApi.stream` parses it back into the object
`mapError` reads.

*What the client did.* `OrdersApi.stream` yields events,
`core/api/order-events.ts` frames them, and `OrderPlacedPage` closes the stream
on a terminal status, while
hidden and on leaving — the stops the polling had — and reopens it on
`core/orders/order-stream.ts`'s back-off, which starts again after an event. The
server's `retry:` hint is not read. When no stream can be opened the page says
so in a note and keeps trying at the cap until it is left. Spec §5.4's
description of polling is superseded by this entry and left as written. The
native WebViews (§15) are cross-origin to the gateway for this request as for
every other, and the gateway allows any header, so `Last-Event-ID` passes the
preflight. Measured on an Android emulator on 2026-10-18, over the `fetch`
that `provideHttpClient()` uses by default: the WebView delivers each event
while the response is open rather than at its end, and the resumed
request passes its preflight (`docs/testing.md`, *The emulator round trip*,
owns the run and its numbers). iOS has not run it.

> **Since 2027-01-01 the emulator walk holds the same through the page**
> (#243). Its `stream` step follows a real order on `OrderPlacedPage`: a
> status is drawn while the stream is open, the page opens it again after the
> server's lifetime ends it, and it opens none after `delivered`. iOS is still
> unobserved.

### Product detail is a route, because Catalog serves a product by id

*The claim.* Spec §10: a product detail *route* is out of scope, and the detail
is a sheet over the listing's row that "is not a route and cannot be
deep-linked", because Catalog serves no product by id.

*What is true.* blueprint-backend#469 added `GET /v1/catalog/products/{id}`
(`ProductEndpoints.cs`, `GetProduct`). It is anonymous, as the listing is, and
reached through the same `catalog-public` route (§1); it returns the
listing's own `ProductSummaryDto`, so there is no detail type to mirror; and a
withdrawn product is the same 404 `product.not_found` as an unknown id
(`GetProductHandler.cs`, ADR-074).

*What the client did.* `tabs/products/:id` is
`features/products/product.page.ts`, pushed on the Products tab's stack, and
each listing row is a link to it. The sheet is deleted rather than kept as an
in-list shortcut: #105 asked for one rendering of a product, and two would
drift. The page reads the product by id even when the listing holds its row,
because that row's stock is as old as its page. A 404, or an address whose id
is not a GUID — `GetProduct` maps `{id:guid}`, so such an id is sent nowhere —
is a stated "not available" page with the way back to the listing, never a
banner. Any other failure is a banner and Try again. The read draws on the
anonymous `catalogue` limiter bucket, so a first read is held while that
window is open (#161). Leaving the page, focus goes to the listing's heading,
as on every other pushed page (`tabs/focus-page-heading.ts`), where the sheet
returned it to the row.

*What is not done.* On the web the page's address is the shareable link. On
native, a link that opens the app is an App Links and universal links question
(#100, paused), and the `blueprint://` intent filter still matches host `auth`
alone, on purpose. No share control is offered, because inside the native
shell the page's own address is the WebView's origin (§15) and names nothing
anyone else can open. This entry supersedes spec §10's product detail *route*
in its first bullet and the whole of its second; the rest of the first bullet
stands, and both are left as written.

### Search and sort are the server's, because the listing is a cursor

*The claim.* Spec §10: search is out of scope.

*What is true.* Catalog's listing takes `q`, a search over names, and `sort`,
`newest` or `name` (ADR-073, backend `64225e0`; `GetProductsValidator.cs`,
`ProductSort.cs`). A cursor is minted for one `q` and `sort`, and the
validator refuses it under another (`ProductCursor.Matches`). That makes a
search a different listing, not a view of the one on screen.

*What the client did.* The Products tab sends both, and never filters or
reorders what it has loaded (#106). The listing is a cursor, so the loaded
pages are not the catalogue: a filter over page one cannot see a match on
page three, and it would say nothing was found when something was. Each
change restarts at the first page under a new generation, as a publish's
reload does. Every later page asks under the query the restart took, so a
cursor is never sent with another. A change inside an open `catalogue`
window is held until the window closes (#161), and a search that finds
nothing says so in its own empty state. The search box keeps the text as
typed; only what is sent is trimmed and cut to `MaxSearchLength`.

*What is not done.* The search matches what the server's handler matches,
and the client does not restate how. No search or sort is kept across a
restart of the app, or written into the page's address. This entry
supersedes spec §10's "search" in its first bullet, which is left as
written.

### Three factories ask which platform it is on, behind three interfaces

*The claim.* Spec §4: a factory picks the auth strategy from Capacitor's
`isNativePlatform()`, and "nothing else in the application asks which platform
it is on". `auth.providers.ts` and `auth.service.ts` repeated it as "the one
place".

*What is true.* Three places ask, each inside the factory of an interface
(#264). `provideAuth()` asks `isNativePlatform()` to pick the auth strategy.
`SYSTEM_BROWSER`'s factory in `native-auth.strategy.ts` passes
`Capacitor.getPlatform()` to `adaptBrowser`. `ImageSource`'s factory in
`features/publish/image-source.ts` asks `isNativePlatform()` to pick the
native or the web image source (#258, #262). No screen, guard or interceptor
asks, and that is the rule that holds: spec §1.3, "platform differences are
isolated behind interfaces; a screen never asks which platform it is on".

*What the client did.* Nothing in behaviour. The comments that claimed a single
place now say that the factory of an interface may ask, and that nothing
outside such a factory does. One platform token in `core/` that every factory
reads would keep the old sentence true, and was not built: the three questions
differ (a boolean twice, a name once), and a token would couple three
unrelated interfaces to one more shared symbol for the sake of a sentence.

*What is not done.* Nothing yet stops a fourth factory, or a component, from
asking; the rule is read in review, not by a gate. This entry supersedes spec
§4's "nothing else in the application asks which platform it is on", which is
left as written.

> **Superseded on 2027-01-01 as to the number** (#1088). `STYLE_SYSTEM_BARS`'s factory in `appearance.store.ts` asks
> too, for whether there are system bars and which WebView draws under them. The rule that no screen, guard or
> interceptor asks stands, and the title and the list above are the claim as it stood.

### The app has a palette, and the appearance is the user's to choose

*The claim.* Spec §10: "Theming beyond Ionic's defaults and a light and dark
palette" is out of scope. Until #92 the theme was one import, Ionic's
`prefers-color-scheme` dark palette, and the app followed the device with no
way to say otherwise.

*What the client did.* `src/theme/variables.css` is a palette and a few tokens
(radii and a grid; no spacing scale yet), a cyanotype for an app called
Blueprint: drafting paper with ink on it in the light sheet, the blueprint
itself in the dark one. It is one brand in two sheets, and a theme picker stays
out of scope. No page carries a colour of its own. Account offers System, Light
and Dark, kept in Capacitor Preferences (`AppearanceStore`), and System is the
default.

Three decisions a reader would otherwise "correct". The stylesheet is Ionic's
*class-based* dark palette (`.ion-palette-dark` on the root) and not its
media-query one, because a choice of Light on a dark device has to win, and a
media query cannot be overridden by a setting; "System" is the store asking
`prefers-color-scheme` and following it. `index.html` carries a short
inline script that puts the class on before first paint from the stored choice,
duplicating the store's rule on purpose, since a service cannot run before the
first paint it is meant to precede; a spec reads that script out of the file
and holds it to the key `Preferences` writes. And on native the stored choice
is not in `localStorage`, so the script follows the device there and the app
corrects it at start-up, under the splash screen; the status bar following the
choice is #86's.

The browser's own chrome follows the choice too (#835). `index.html` has a
`theme-color` tag for each device scheme, and the browser reads the one its
device matches whatever was chosen, so the inline script and then the store
give both tags the colour of the sheet that is on.
`THEME_COLOURS` repeats the two colours because the script has overwritten one
of the tags by the time the store runs; a spec holds it to the tags and to
`src/theme/variables.css`.

*What is not done.* The contrast of both sheets was computed when the values
were chosen and is held by the axe walk in `e2e/a11y.spec.ts`, which runs in
CI and not in the unit suite. Visual baselines for the two sheets are #102's.
This entry supersedes spec §10's "theming" bullet, which is left as written.

### A validation refusal does not prove the id never committed

*The claim.* Spec §5.3: "A success or any edit to the form after a failed
validation mints a new id." Section 4 above says the same of
`CommandIdentity`: `onEdit()` releases the id whenever the last failure was a
validation refusal, because a validation refusal claimed no key.

*What is true.* It claimed no key on *that* attempt, and says nothing about an
earlier one. Validation is the outer behaviour, so a 400 is raised before
`IdempotencyBehavior` looks the id up at all. A buyer whose first submission
timed out or met a 5xx after the platform committed it, and who then edits and
resubmits under the held id with a value only the server refuses — a postal
code, a country — is answered 400, never the replay, `command.already_committed`
or `command.id_reused` that would have said the id was spent. Releasing the id
on that 400 sends the corrected form under a fresh one, and places a second
order with nothing raised (#374).

*Where it shows.* `CommandIdentity` records the uncertainty and keeps it:
`onFailure()` sets a may-have-committed flag on any failure but a validation
one, and a validation failure releases the id on the next edit only when no
such failure happened under the current id. Only `mint()` — a success, or a
new buyer — clears it, because the record belongs to the id it was made
under. The cost is that a buyer who meets a validation refusal after a timeout
resubmits under the held id, and the platform answers it as it answers any held
id — a replay, `command.id_reused`, `command.already_committed`, or, where the
first attempt never committed, the command itself — every one of which the
pages holding an identity already handle. This entry supersedes that sentence
of spec §5.3 and the release rule as section 4 states it; both are left as
written.

### A validation refusal says nothing about a request still out

*The claim.* The entry above: "a validation failure releases the id on the next
edit only when no such failure happened under the current id". Section 4 argues
that a second press while one is out is harmless, because the platform answers
it with `request.in_progress`.

*What is true.* The platform answers that only if the second press gets as far
as `IdempotencyBehavior`, and a press carrying a value only the server refuses
does not: validation is the outer behaviour. A buyer whose first order is slow,
who edits the postal code and presses again, is answered 400 while the first
is still running, and nothing had failed under the id yet. Releasing it on the
next edit sends the corrected form under a fresh id beside a request that may
yet commit, and a 5xx on that first request would then be recorded against the
new id, whose Retry is a second order (#425).

Two ways round the same record were open as well. An edit made after a 400
released the id even when the next press had already gone out under it. And a
reply a page dropped, because its buyer had signed out, told the identity
nothing: a dropped 5xx left no record, so a later 400 released an id whose
first attempt may have committed.

*Where it shows.* `CommandIdentity.begin()` counts each request as it goes out
and hands over the id; `onFailure()` and `onDropped()` settle it, and a mint
forgets the count with the id it belonged to. A validation failure that lands
with another attempt under the id still out sets the may-have-committed flag,
and it stays set when that attempt later fails too, since holding an id is
always safe. `onDropped()` sets it as well. `CheckoutPage`, `PublishPage` and
`OwnProductsComponent`'s reprice and withdrawal send through `begin()`, which
`core/commands/command-sends.spec.ts` holds of every command in the tree, since
a send that skipped it would get no error and read as nothing outstanding. The
two pages also drop a reply whose id has since been replaced, so that it is
never held against the one that replaced it. The button stays live: section 4's
non-guard stands, and this entry narrows only what a 400 may prove. This entry
supersedes that sentence of the entry above, which is left as written.

### A sign-in that sends nothing says so, in one authored line

*What the spec said.* §6: no banner text is authored on the client beyond the
six generic banners, and any other error text the client writes is a note on
the page it concerns.

*What is true.* When a sign-in completes for the refused subject and the one
replay a page owns is already spent, nothing is sent and the signed-in user is
left with an empty page: dropping the stale "Sign in to continue." (#599) said
nothing about the order, withdrawal, cancellation or publish that never went
out (#610). A generic `retry` heading names no cause, and a note beside the
banner would be four pages each carrying a copy of one sentence.

*Where it shows.* `shared/not-sent-error.ts` is the one authored banner, a
`retry` kind carrying its own `title` and `detail`; `CheckoutPage`,
`OrderDetailPage`, `PublishPage` and `OwnProductsComponent` set it only where
the bound is spent and no rate-limit window is open, since an open window's
countdown already speaks and its button is disabled. §6's sentence is
narrowed to this one line and the rest of it stands.

### A publish the form refuses after the sign-in says it was not sent too

*The claim.* The entry above: the four pages set the authored line only where
the replay is spent and no rate-limit window is open.

*What is true.* A publish can also be refused with the replay still owed, when
the form turns invalid or an image is on its way while the sign-in is
pending. Nothing is sent then either, and the signed-in seller would be left
with the same silence the line was written for (#573).

*Where it shows.* `PublishPage.signInAndReplay()` spends its replay only when
`publish()` reports a send. Otherwise it sets the line unless a window is open
or a publish is still out, whose own reply says what became of it. This entry
supersedes that sentence of the entry above, which is left as written.

### Only a publish the page will read keeps the line unsaid

*The claim.* The entry above: `PublishPage.signInAndReplay()` sets the line
unless a window is open or a publish is still out.

*What is true.* Not every unanswered publish has a reply the page will read.
One sent for another seller, or under an id since replaced, is dropped when it
lands, so it says nothing. Waiting on it cleared the banner and left the
seller with no line at all (#653).

*Where it shows.* `PublishPage` holds each unanswered publish's own test of
whether its reply will be read, and a publish still out keeps the line unsaid
only while that test passes. This entry supersedes that clause of the entry
above, which is left as written.

### Only an order checkout will read keeps its line unsaid

*The claim.* *A sign-in that sends nothing says so*, above: the four pages set
the authored line where the replay is spent and no rate-limit window is open.
`CheckoutPage` also left it unsaid while any order was unanswered (#653).

*What is true.* As for a publish in the entry above, not every unanswered order
has a reply the page will read: one sent for another buyer, or under an id since
replaced, is dropped when it lands. Waiting on it cleared the sign-in banner and
left the buyer with no line at all (#727).

*Where it shows.* `CheckoutPage` holds each unanswered order's own test of
whether its reply will be read, and an order still out keeps the line unsaid
only while that test passes. The button's busy state still counts every
unanswered order. The sentence the claim cites is left as written.

### A cancel the order page will read keeps its line unsaid

*The claim.* *A sign-in that sends nothing says so*, above: the four pages set
the authored line where the replay is spent and no rate-limit window is open.

*What is true.* On the order page too, a cancel can be out at that moment: one
pressed while the sign-in was pending. Its reply says what became of the order,
and the line would first say that nothing was sent (#730).

*Where it shows.* `OrderDetailPage` keeps the line unsaid while its in-flight
guard is held. The id and subject changes release the guard as they start
dropping the earlier cancel's reply, so it is held only for a reply the page
will read. The sentence the claim cites is left as written.

### A row's action the list will read keeps its line unsaid

*The claim.* *A sign-in that sends nothing says so*, above: the four pages set
the authored line where the replay is spent and no rate-limit window is open.
`OwnProductsComponent` also left it unsaid while any reprice or withdrawal of
the product was unanswered (#653).

*What is true.* Here too not every unanswered request has a reply the list will
read: a success retires the id, and a second press's reply under that id is then
dropped when it lands. Waiting on it cleared the sign-in banner and left the
seller with no line at all (#732). A retired reprice's `command.id_reused` is
the one reply still read, and nothing can tell before it lands.

*Where it shows.* `OwnProductsComponent` holds each unanswered request's own
test of whether it still owns its id, and a request still out keeps the line
unsaid only while that test passes. The row's pending notes still count every
unanswered request. The sentence the claim cites is left as written.

### Native sign-out ends the realm session, and a native sign-in always asks

*The claim.* Spec §4.2: "Sign-out revokes the refresh token at Keycloak's
revocation endpoint before clearing storage", and the authorize request
carries no `prompt`.

*What is true.* Revoking the refresh token kills that token and leaves the
realm's SSO session alive in the system browser's cookie jar, which is the
device's and not the app's (#640). Within `ssoSessionIdleTimeout` the next
sign-in on the device was answered from that cookie with no login screen, so
whoever tapped Sign in after a sign-out could be signed in as the user who
left. The web strategy never had the gap: its `signOut()` calls
`OAuthService.logOut()`, which ends the session at the end-session endpoint.

*Where it shows.* `NativeAuthStrategy.signOut()` posts the stored refresh token
to Keycloak's `/protocol/openid-connect/logout` with the `mobile-app`
client id, which ends the user session and every token minted in it without a
browser, and revokes the refresh token instead only when the realm refuses
the logout. `signIn()` sends `prompt=login` on every authorize request, so a
session the sign-out could not reach, or one begun outside this app, is never
taken as the user's. The cost is a password typed where a live session once
let a sign-in through without one, which on a device shared between people is
the point. Ending the session through the end-session endpoint in the system
browser was not built: it needs a post-logout redirect URI the realm's
`mobile-app` client does not register, and it opens a browser over the app to
sign out. Spec §4.2's sign-out bullet is left as written.

> **Superseded on 2026-12-28 as to the web** (#1004). "The web strategy never had the gap" holds of an explicit sign-out
> alone. A customer who leaves without one and a page that is then reloaded left the realm's session to the next person
> to press Sign in. The web's `signIn()` sends `prompt=login` too, and §2 states the cost.

*A logout the realm never received (#691).* An unreachable realm still
clears the device, for the reason the code's comment gives, but `prompt=login`
guards only this app's next sign-in, not the realm's other pages in that
browser, such as the account console. So once the device holds nothing,
`signOut()` rejects with `RealmSessionNotEnded`, and the account page shows a
note, under §6's rule for authored text, saying the server's session may
stay open in the browser until it times out. It is a note rather than a
banner because nothing failed that a retry would mend: no credential is
left to send. Queuing the logout for a later retry was not built, since it
would mean keeping the very credential the sign-out exists to drop.

### A native renewal that cannot reach the realm keeps the credential and asks again

*The claim.* Spec §4.2: "on a refresh failure, clear both tokens and require
an interactive sign-in."

*What is true.* Only a refusal of the grant says the refresh token is dead.
A network that blinked, a 5xx, a 429 or the request timeout says nothing about
it, and clearing it there turns a minute at the identity provider into a
login the realm never asked for. Keeping it was not enough either: at launch
nothing is in memory to time a retry by, so a launch that could not reach the
realm left the stored credential unused and the user signed out for the life
of the app (#662).

*Where it shows.* `NativeAuthStrategy.renew()` drops the stored token only on
a refusal. On an unreachable realm it keeps a still-valid access token and
retries at 75% of its remaining life; with none left, as at launch, it signs
out in memory and retries on a backoff that starts at the request timeout and
doubles to `RETRY_CEILING_MS`. A retry that finds an interactive sign-in under
way waits for the next interval rather than redeem beneath it. The retries stop
when a renewal or a sign-in is adopted, when the realm refuses the grant, when
the secure store refuses the read, or when a sign-out clears the timer with the
credential. Spec §4.2's renewal bullet is left as written.

*What the retry may not do (#694).* A credential that is retried is restored
unasked, and on a shared device it is whoever used it last. So `signIn()`
settles without the login page only on a renewal of the subject in memory
at its call (#675); begun signed out, a session a retry restored while it
waited is set aside, the retry rescheduled, and the page opened. And while
nobody is signed in and a credential is held, `AuthService.storedSession()`
is true and the account page offers to forget it, through `signOut()`.

### A native token that expired in the background is renewed before anybody is asked to sign in

*The claim.* Spec §4.2: "Renewal: refresh at 75% of lifetime". The entry above on sign-out says a native sign-in
always asks.

*What is true.* The renewal timer runs only while the web view does, and a suspended one stops it (§10). A buyer who
came back after the token's life sent the expired bearer, and the 401 on a command opened the login page over a
session the stored refresh token would have renewed (#980).

*Where it shows.* `NativeAuthStrategy` keeps the renewal point as a wall-clock time beside its timer, and on
`appStateChange` renews when that time has passed. The return cancels the timer it overtakes, since the realm refuses
a refresh token redeemed twice. It renews nothing while a sign-in is pending, because coming back is also how the user
leaves the login page. A request can still go out before that renewal lands, so `signIn()` called while somebody is
signed in redeems the stored token first, and settles without a browser when the new token names the same subject.
`ReplayOnce` (§22) then sends the command again, and its one replay bounds a token the gateway goes on refusing.

*When it still asks.* Begun signed out, `signIn()` never tries the stored credential, for the reason the entry above
gives under #694. Signed in, a refusal, an unreachable realm, a store that fails or a token for another subject opens
the login page as before, at the cost of one request first. Whether a device's timers are merely late on return or
stood still is unobserved; §15's round trip has the step that shows it. Spec §4.2's bullet is left as written.

### The cart belongs to the customer who adopted it

*The claim.* Spec §3: the cart is "persisted through Capacitor Preferences on
every change and restored at startup", one entry for the device.

*What is true.* One device-wide entry outlives sign-out and a change of
customer, and `CartStore.clear()` ran only after an order was placed, so the
next person on a shared device saw, and could check out, the last customer's
basket (#691).

*Where it shows.* `CartOwnership` (`core/cart/cart-ownership.ts`) records the
subject that adopted the basket under `blueprint.cart.owner`. The first
sign-in adopts a basket begun signed out; a sign-in as anybody else empties
it; and `AccountPage.signOut()` empties it and forgets the owner through
`endSession()`, writing storage itself before the web strategy leaves the
page. A session that ends without a sign-out — a web reload, an expiry —
keeps the basket, since its customer is the likely next sign-in, and that
sign-in decides whose it is; until then a signed-out viewer can see it but
not check it out, which needs a sign-in. An owner storage will not give back
is taken as somebody else's. The judgement starts only once `restore()` has
landed, in the same app initializer, so an emptied basket is not refilled from
storage. Keying a cart per subject was rejected: it keeps every customer's
basket on the device to serve one. Spec §3's sentence is left as written.

*Across tabs.* On the web two tabs are two `CartStore`s over that one entry,
each writing all of its own lines. `CartStore` therefore reads the cart again
on the browser's `storage` event for it, which also moves
`CartStore.version`, so a quote standing in that tab is dropped. Two writes
that cross before either event arrives are still last-writer-wins.
`CartOwnership` reads the owner again on its entry's own event: a tab that
read it only at startup went on holding an owner another tab's sign-out had
removed, so what it stored next was nobody's and the next sign-in adopted it
(#724). Where the entry is gone, a tab still signed in writes itself back. A
different stored owner, while a different customer is signed in here, is
another customer's basket: taken as it stood, it showed that basket in this
tab and stored this tab's lines under their ownership (#728). The tab now
holds the cart instead, through `CartStore.hold()`: it shows an empty basket,
ignores every change, an order's `clear()` included, writes nothing, and
drops a standing quote. A sign-out there leaves the basket and its owner
alone. The hold ends when its customer owns the basket again, when another
tab's sign-out removes the owner, or when the session here changes, each as
a reload would: a sign-out or an expiry reads the basket back and shows it
signed out, and a sign-in by its owner keeps it, by anybody else empties it
through `CartStore.discard()`. Emptying the basket instead was rejected,
since two tabs judging each other's adoption would empty it by turns.

*What it costs at checkout.* Spec §5.3 says a sign-out alone changes
nothing, so a held id is still the retry's. That is no longer so: emptying the
basket moves `CartStore.version`, `CheckoutHandoff` stops handing out the
quote, and Place order is disabled, so an id held after a 5xx or a network
failure is given up with the basket, and History is where the buyer finds
whether that order landed. Keeping the basket while checkout holds such an id
was rejected: `core/cart` cannot see a feature's command state, and the basket
on screen after a sign-out is the exposure this entry closes. A change of
buyer already minted a new id. Spec §5.3's sentence is left as written.

*The currency follows the buyer too* (#1003). `CartPage` is a tab root, so on native the currency one buyer chose was
the next buyer's. It returns to the default, and `CheckoutHandoff` is cleared, only when a different subject signs in:
a lapsed session's own buyer keeps it, as they keep the basket, and so does whoever chose it before signing in.

### A release build's hosts are generated, not committed

*The claim.* Spec §4.1: production origins "are a deployment concern and are
read from `environment.ts`"; the plan's Task 20 says `npm run build` points at
the production hosts; and `environment.android.ts` says a packaged build
talking to a deployed stack uses `environment.ts` like any other release.

*What is true.* `environment.ts` holds three `example.invalid` hosts, which
never resolve, and `production` is the default configuration, so `npm run
build` ships them; nothing supplied real ones, and nothing failed a build that
still carried them (#698). Such a build is green in every job and fails on its
first call, which for a store build is after the upload.

*Where it shows.* A release's hosts arrive at build time, as the development
and emulator hosts already do. `tools/release-check/release_check.py
environment` writes `src/app/core/config/environment.release.ts` from three
variables, `BLUEPRINT_GATEWAY_URL`, `BLUEPRINT_ISSUER` and
`BLUEPRINT_REDIRECT_URI`, as the committed file with each placeholder
replaced; `.gitignore` keeps the result out of the repository, and
`angular.json`'s `release` configuration swaps it in, through `npm run
build:release`. The committed file keeps its placeholders, since the unit
specs load it (`native-auth.strategy.spec.ts`), and `npm run build` still
builds them: it is CI's build, not a release. The same tool's `hosts` check,
which refuses a tree naming `example.invalid`, reads CI's own builds; §14 says
where it runs. No release artefact leaves CI yet: the signed Android path #101
will add is to run the check over the synced assets before one does. A
runtime `config.json`
read before bootstrap was rejected: the service worker's cache boundary (§16)
and both native shells would each have to fetch, cache and fall back on it, for
hosts that change only with a release. The tool's README owns what it refuses.
Spec §4.1's sentence is left as written.

### Spec §11's versions are the delivery's, and `package.json` owns the pin

*The claim.* Spec §11 lists each package's version under "Pinned exactly in
`package.json`, recorded here so the choice is dated", and
`docs/harness-local.md` *Review examples* item 3 reads a pin that differs from
a row there as drift.

*What is true.* The pins move without a session choosing a version. Dependabot
raises them (`.github/dependabot.yml`), and `/deps` lands its pull requests on
their settled checks (`docs/commands/deps.md`, *Green is settled green*), with
nothing written but the files its ecosystem pins a version in; a session's
routine bump moves `package.json` and `package-lock.json` and no document.
§11's rows, at minor granularity, are already behind the manifest (#774), and
no check reads them. Read as the current pins, §11 goes untrue on every minor
bump, and a review that reads it so raises a finding the bump itself could
never close.

*Where it shows.* `package.json` and `package-lock.json` own every current
package pin, as `.nvmrc` owns Node's; §11's rows are the versions the delivery
chose, dated as its heading says, and a pin that differs from a row is not
drift. §11 moves only where a session
makes the version itself the decision, as Class E in `docs/change-locality.md`
says: a package added, or a floor the application depends on, as the camera
row's is. A pin below a floor §11 gives a reason for still contradicts it, and
a review raises that. Spec §11's table is left as written.

### The read by id returns a page, and a seller's draft has no price

*The claim.* The entry *Product detail is a route* above: `GET
/v1/catalog/products/{id}` returns the listing's own `ProductSummaryDto`, so
there is no detail type to mirror. Spec §2's table gives `/products/mine` as
the listing's row and `withdrawnAt`, the row's price always present.

*What is true.* The read by id now returns `ProductPageDto`
(`ProductEndpoints.cs`, `GetProduct`), which opens with the listing's members,
of which `ProductSummary` reads the first seven, and adds the page's text,
attributes, category and gallery (backend ADR-284, ADR-295, ADR-298, ADR-300).
The listing still declares no response schema, so Catalog's document has no
`ProductSummaryDto` at all. A seller may now keep a draft (backend ADR-293),
which `OwnProductDto` marks with a `status` of `Draft` and whose missing price
it carries as a null `amount` and `currency`.

*Where it shows.* `ProductSummary` in `core/api/types.ts` stays the listing's
row and is read from both endpoints; `e2e/wire-drift.ts` holds it to
`ProductPageDto`, the one published schema whose members it reads. The page's
extra members are not read until a screen shows them. `OwnProduct` reads
`status`, and its `amount` and `currency` are nullable. `OwnProductsComponent`
says a draft is not on sale rather than published, shows a priceless row as
"No price yet" and offers it no reprice, since a reprice sends the row's own
currency and that row has none. This entry supersedes that sentence of the
entry above and that row of the spec, both left as written.

### An order takes its own goods from the cart, not the whole cart

*The claim.* §5: on `command.id_reused` checkout "spends the basket (an order
from it exists)". On every answer that an order exists, `CheckoutPage` emptied
the cart.

*What is true.* The basket on screen when the answer lands need not be the one
ordered. The other tabs stay usable while the request is out, so goods added
meanwhile were in no order and vanished unsaid (#1001). After
`command.id_reused`, and after `command.already_committed` on a changed retry,
the order that exists is an earlier one than the request refused.

*Where it shows.* `CartStore.take()` subtracts an order's items by product and
quantity, and a line left with nothing goes. `CheckoutPage` keeps the orders it
sent and had no 4xx for, since a 4xx is an answer that this request placed
nothing, and on either 409 takes the earliest of them under that id. Where two
different ones went unanswered the page cannot tell which was placed, and the
first sent is the likelier. One id's goods are taken once: a 409 keeps the id,
so the reply to a second press under it is read as well. The chosen currency is
still dropped, so what is left is ordered by going through the cart again, under
a new id. The sentence of §5 is left as written.

### A success answers what was sent, not what the form holds now

*The claim.* Section 5 has `PublishPage` keep the edited values after `command.id_reused`, and spec §5.5 says what a
success does without asking whether the form has changed since. *A row's action the list will read keeps its line
unsaid*, above, has a retired reprice's `command.id_reused` always read.

*What is true.* Submit stays live while a command is out (section 4) and an edit keeps the id, so a success may answer
an older draft than the one on screen. Emptying the form then, or closing the price editor, lost the seller's
correction and cleared the refusal that would have explained it: a product meant for 100 stayed on sale at 1 (#1000).

*Where it shows.* Both compare what the successful request carried with what the seller has asked for since. Where they
differ, `PublishPage` keeps the draft under a fresh id, with the note `command.id_reused` has, and
`OwnProductsComponent` says the later amount was not applied and leaves an open editor open.
`command.already_committed` does not say which draft was applied, so where several were sent under the id the form is
kept and the page says no more than that. A 401's replay goes out only while the refused id is still current: a kept
draft replayed under the fresh one is a second product, and an old amount one put over a newer. A retired reprice's
`command.id_reused` is dropped where the success has already said it, and read otherwise. This entry supersedes that
clause of the entry above, which is left as written.

### A return from the login page has already closed the tab, and no event says so

*The claim.* Section 15 has an Android `close()` wait for the tab's `browserFinished`, which "follows later" if it comes
at all. The wait was taken to cost what the event takes, and the bound to be for a close that loses it.

*What is true.* A sign-in that succeeds never had the event. `MainActivity` is `singleTask`, so the intent that brings
the code back clears everything above it, the plugin's own activity and the tab included, and the plugin sends nothing
for that. The `close()` after the exchange waited out `CLOSE_EVENT_BOUND_MS` each time, with the user back in the app
and not yet signed in. On an API 36 emulator on 2027-01-01 the stored token followed the logged close by 2.2 to 2.8 s.
A tab closed while it is up does send the event, about a tenth of a second after the close, and so does one the user
dismisses.

*Where it shows.* `adaptBrowser` takes the URL-open events beside the plugin and counts its tab as gone when one
arrives, so that close waits for nothing; the same walk then measured under half a second. A URL anybody else sends to
the app clears the tab as well, so the adapter does not ask whose it was. The wait stays for a close over an open tab,
which is a sign-out's. This rests on the activity's launch mode and task affinity: a change to either is walked again
(`docs/testing.md`, *The emulator round trip*).

> **Superseded as to what the return clears** (#1047), by the entry below: the task affinity changed, and the tab is in
> a task of its own.

### The login page has a task of its own, and the app's close ends it

*The claim.* The entry above, and section 15 where it cites it, say that the return clears the tab from above
`MainActivity`, so that the close after the exchange finds nothing to close and no event follows it.

*What is true.* That held while both activities had the package's task affinity, which also let another application's
activity name it and be put into this application's task on Android 10 and earlier. `AndroidManifest.xml` now sets an
empty `android:taskAffinity` on `<application>`, and not on `MainActivity` alone, because the plugin's
`BrowserControllerActivity` declares none and is the activity under the login page. So that activity starts a task of
its own with the tab in it, the return brings the app's task to the front and leaves that one standing behind it, and
the strategy's close is what ends it. The plugin does send `browserFinished` for that close.

*What was seen, on 2027-01-01.* On an API 36 emulator the login page was in a second task, the return landed in the same
process and the one copy of `MainActivity`, nothing of the login page was left after the sign-in, and the event followed
the close by about 0.4 s. The race and the dismissal passed too. On two API 29 images a probe application that named the
package as its affinity was put into the app's task without the attribute and into one of its own with it, whether it
started before the app, after it, or over the browser activity. The sign-in itself was not walked on API 29.

*Where it shows.* The walk fails on a login page left behind, and `task-affinity.spec.ts` holds the attribute.
`adaptBrowser` no longer listens for the return, so a close after a sign-in waits for its event and consumes it, as
section 15 has every Android close do. Unconsumed, it would dismiss a sign-in opened straight after a sign-out.

### The system bars follow the sheet that is on, and an older Android insets the page twice

*The claim.* Section 15 has `viewport-fit=cover` put the page under the status bar and the notch, with Ionic's
`--ion-safe-area-*` padding it clear of both, and leaves what a device does with that unmeasured. The palette's entry
above leaves the bars' icons for later.

*What is true.* Three things, seen on emulators on 2027-01-01 (#1088). The bars' icons followed the device and not the
choice, so Dark chosen on a light device put dark icons on the dark toolbar. On Android 14 with WebView 145 the window
was inset for the bars, and Capacitor's `SystemBars` handed the page their insets as well, so the toolbar left the room
twice and the bars lay on a band of the device's colour. And a WebView older than 140 never draws under the bars:
`SystemBars` pads it clear of them and fills the space with the device's theme, whatever sheet is on.

*Where it shows.* `AppearanceStore` styles the bars through `STYLE_SYSTEM_BARS`, for the sheet where the page is behind
them and for the device's own theme where `SystemBars` pads the page. It uses the plugin inside `@capacitor/core`, so
no package is added. `MainActivity` calls `enableEdgeToEdge()`, which Android 15 and later do unasked, and calls it
after `super.onCreate()`: before it, the window is built under the launch theme and keeps that theme's action bar. The
offline banner leaves the strip under the status bar to the toolbar's colour, because no icon is legible both on it and
on the dark sheet. On an older WebView a sheet chosen against the device still meets a band of the device's colour,
with icons that are legible on it.

*What was walked.* Android 14 with WebView 113 and with 145, and Android 17 with 145: each choice on a light and on a
dark device, and the checkout form with the keyboard open. The window shrinks to what the keyboard leaves, so the
focused field stays above it and Place order can be scrolled above it. A notch 48 px deep was Android 14's alone,
upright and sideways. The realm and the gateway were stubbed. **No iOS device or simulator has
shown any of it.**

## 13. The bundle budget is set above the bundle, not at it

`npm run build` was failing before this work could ship, and the failure was the
budget rather than the bundle. `ng new` writes a 1 MB error budget for the
initial bundle, tuned for a bare Angular application; this one is an Ionic
application with an OIDC library, and it measures **1.05 MB raw / 208.15 kB
transferred**, of which `main` is 940.86 kB raw and 179.88 kB transferred.

Transferred is what a user pays, and 180 kB gzipped for Angular 22, Ionic 9 and
`angular-oauth2-oidc` is what this application honestly weighs. Every feature
page is already lazy (`app.routes.ts` uses `loadComponent` throughout, and the
build reports each page as its own chunk of 2–5 kB). The two eager costs are
required at bootstrap and cannot be deferred: Ionic's core runtime, initialized
by `provideIonicAngular()`, and the OIDC library, which `provideAuth()` pulls in
because its app initializer runs there.

So the budget moved to **warn at 1.2 MB, error at 1.5 MB** (`73d1683`). The
numbers are chosen to still catch the regression worth catching — a lazy route
made eager, or a heavy library pulled into the shell — which costs hundreds of
kilobytes rather than tens. A budget set to exactly current usage fails on the
next honest line of code; one set to the sky never fails at all. Neither tells
you anything on the day it trips.

*Amended (#280).* The initial bundle has since grown from the 1.05 MB above to
just past the 1.2 MB warning (648 bytes over when this was filed), through
features that are eager by necessity rather than a lazy route made eager. The
warning moved to **1.3 MB**, and the error stays at 1.5 MB. The reasoning above
holds: the number is meant to trip on a regression of hundreds of kilobytes,
and a warning that has sat on every build for what is, at this size, a few
lines of code teaches readers to ignore the line. The old figure is left
standing above as the one chosen then. Trimming the overrun instead was not
taken: it would buy a few commits before the same warning returned.

## 14. What CI runs, and what a red smoke on the development host means

`.github/workflows/ci.yml` names the jobs, and is the source of truth for
which exist. The `web` job installs from the
lockfile and runs `npm run lint`, `npm test` and `npm run build`. The Angular
unit-test builder runs once and exits rather than watching, which is checked
locally with `CI=true npm test` — a watch-mode test step does not fail a build,
it consumes the job's entire timeout, which is a far more expensive way to find
out.

That run also measures coverage and fails below a floor (#90). **The floor's
owner is the `coverageThresholds` block of the test target in `angular.json`**,
and no document restates the number: it was set at what was measured on the day
it went in, it ratchets only upward, and a PR that lowers it says why in its
body. The provider is `@vitest/coverage-v8`, pinned exactly like Vitest itself
because the two must agree.

**After its build, the `web` job reads the artefact** with
`tools/release-check/`, whose README owns each check. The built shell's inline
scripts must be exactly the ones its Content-Security-Policy admits by hash
(#703, §16). The bundle must be refused by the `hosts` check, since it carries
the committed placeholders, and a second build, of the `release` configuration
with `.test` hosts, must pass it (#698, §12): the refusal is the check seen to
read its subject, and the pass the release path seen to replace every host.

**Then it builds the packages** (§21), stamps them with a version nobody
publishes, and compiles and runs a consumer against the tarballs.
`tools/packages/README.md` owns what that refuses and proves. It is in `web`
because it needs that job's install and is as required as the build beside it.

The `audit` job runs `npm audit --omit=dev` at `high` on its own, so a new
advisory fails one job with one meaning and not `web`. Every pin is exact, so a
finding is closed by a deliberate bump with `package-lock.json` in the same
commit. An advisory with no fixed version, or one whose path this client does
not have, is allowed by id in the job's `ALLOWED` list with an expiry, at most
90 days out, and a reason; an expired row fails the job again, which is the
difference between an allow-list and a disabled job, and the horizon keeps a
row from silencing an advisory for good while reading as time-limited (#694,
item 10). An advisory whose url ends in no GHSA id fails the job rather than
matching no row (#694, item 11). The rows live in the job and nowhere else.
The same step audits the whole tree, the build toolchain every `npm ci`
installs included, at every severity, and its findings pass through the same
`ALLOWED` rows. **`npm ci` must finish clean**: no advisory outside an
`ALLOWED` row, at any level, and no `npm warn deprecated`, which the job's
install step fails on. #325 first set the whole tree at `critical` only and left
the rest to Dependabot's weekly bumps; that left a high `vite` advisory and a
deprecated, advisory-carrying `uuid` in every install, because each sat under a
parent whose own range excludes the fixed version — an exact pin for `vite`
under `@angular/build`, a caret range on an older major for `uuid` under
`xcode` under `@capacitor/cli` — and a bump Dependabot cannot make is a finding
nobody closes. **Such a finding is closed by an `overrides` entry in
`package.json`**, pinned exactly like everything else and moving with the
lockfile; each entry is removed once its parent's own range admits the fixed
version, which `npm ls <package>` shows. An advisory with no fixed release at
all still takes an `ALLOWED` row with an expiry.

**Before it installs anything, the `audit` job holds the lockfile to the
registry**: an entry is installed only from its own tarball on
`https://registry.npmjs.org/`, held to an `integrity` (#449). `npm audit` judges
a package by its name and version, so a commit that repoints a `resolved` and
rewrites the `integrity` to match passes it and still runs foreign code on every
install. The `commits` job runs the check too, over each earlier commit's
lockfile before that commit's `npm ci`, since it installs those as well. On a
pull request both judge with the base commit's copy of the check, since a head
that relaxed the check and its suite beside the entry they should refuse would
otherwise pass itself (#694, item 9); so a change to what the check admits
lands in a pull request of its own, before the lockfile that needs it. The
head's suite runs after the verdict. It sits in `audit` rather than a job of
its own because `audit` is among the checks `/ship` step 6's wait requires,
which a new job would not be until `docs/harness-local.md` *Ship checks* named
it.
`ci.yml` runs only on a pull request into `main`, so no green is earned against
another base's copy and kept when the pull request is pointed at `main`: the
required checks are then missing until its next push (#1003).
The root `.npmrc` sets `ignore-scripts`, so no install runs a package's
install script, CI's and a developer's alike (#694, item 5): each package
that ships one works from the prebuilt binary its platform package carries.
The check names those packages in `INSTALL_SCRIPTS`, so the first package to
bring another fails it, and its pull request decides whether the package
works without its script or needs `npm rebuild <package>
--ignore-scripts=false`, since a bare `npm rebuild` honours the same setting
and runs nothing.
`tools/lockfile-check/README.md` owns what the check refuses, and which entries
it exempts.

**After the install, npm's own record of it is held to the lockfile, and before
it the root `.npmrc` to the settings it already has** (#1033). The check above
reads what the lockfile says, and what `npm ci` installs depends on more: a
shrinkwrap file, a dependency given as a tarball's URL, and the settings a pull
request brings, which narrow `npm audit` and the search for a deprecated package
as well. A new setting is refused, not outweighed by flags on each command: the
settings that narrow one are more than a command line can name, and
`offline=true` alone makes the audit report a clean tree without asking. The
`audit` and `commits` jobs judge with the base commit's copy, as above, before
anything loads a package, and both suites run last in `audit`, since they are
the head's code and could move a later verdict. `publish-packages.yml` and
`game-day.yml` check round their own installs.
`tools/installed-check/README.md` owns what is refused, and what an install on
Linux cannot show of another platform's packages.

> **Superseded on 2026-12-08 as to when a repointed entry's code runs** (#823).
> It does not run on install, since no install script runs: every install puts
> the foreign code in place, and it runs when the build, the tests or the
> application load the package. The paragraph above is the claim as it stood,
> kept for why `npm audit` cannot stand in for the check, which has not changed.

The `commits` job runs on pull requests only and lints and builds every commit
before the head (one `npm ci`, repeated when a commit's `package-lock.json`
differs from the one last installed), because a pull request lands by rebase
and `web` sees only the head: a commit in the middle that does not build costs
a `git bisect` its whole range. It does not run the tests, which cost one step
when red. The `commit-gate` check, a step of `.github/workflows/gates.yml`,
holds every commit of a pull request to a `PR: #<n>` trailer and `/commit`'s
subject form, since a rebase landing leaves no merge commit to name the pull
request; `.github/commit-gate/README.md` owns its rules (#207).

The `issue-form` job holds the issue form under `.github/ISSUE_TEMPLATE/` to
the vocabularies it mirrors and to the repository's labels, which it reads
with a token that may read the checkout and the issues and nothing more
(#359).
`.github/issue-form-gate/README.md` owns what it reads and claims.

The `gate-suites-all` job runs every suite under `.github/*/` from its own
directory, then `plan_size_gate.py` (#404); it took that name in #875, since
`gates.yml`'s own `gate-suites` job would otherwise show a second check of the
same name. The `Gates` workflow,
`.github/workflows/gates.yml`, runs each gate and its suite on a pull request
alone, and `plan-size-gate` is none of its steps, so this job is what runs them
on a push to `main`. It finds the directories rather than naming them, so a
suite a sync adds is covered with no edit here, and finding none fails it; a
gate that is no step of `gates.yml` still needs a step for its own script, as
`plan_size_gate.py` has. The `workflow-lint` job runs `actionlint` over
`.github/workflows/`, after requiring it to fail the fixture beside its README,
`.github/workflow-lint/README.md`, which owns what it reads and claims. Since
#851 it runs only on a change that touches `.github/workflows/`,
`.github/actions/`, that fixture's directory or `.github/actionlint.yaml` (or
`.yml`), the paths the README says a filter like this one must still lint on: a
step of `e2e-reach` reads the paths on that job's runner, a pull request's from
its merge commit and a push's from the range it pushed, and a change it cannot
read lints. Skipped, the check still reports, and the step fails before
deciding if a tracked file the lint reads would not run it. A `.shellcheckrc`
does not run it, since the README says the lint reads none.
Neither job is yet among the checks `docs/harness-local.md` *Ship checks* says
`/ship` step 6's wait must find, so one that never reports does not fail that
wait, while a red one still stops the merge.

The `e2e` job checks out this repository and the backend, starts the backend's
Compose stack with `--wait`, polls the gateway's `/health/ready` for five
minutes, and runs the Playwright smoke against it. It is deliberately not
`continue-on-error`: a smoke that is allowed to fail is a smoke nobody reads. On
any outcome it captures `docker compose logs`; on failure it uploads those logs
together with `test-results/`.

Since #750 and #751 that work runs as three jobs, and the required check is
still the one named `e2e`. `e2e-reach` decides whether a pull request reaches
anything the suite tests, by the rule `tools/e2e-reach/README.md` owns, and a
push to `main` always tests. `e2e-shard` runs the steps above once per
Playwright shard, each on its own runner against a stack of its own, so the
suite's wall time is split while its specs still run one at a time against an
unshared `demo` user. `e2e` passes only when the decision ran and either said
the change reaches nothing or every shard passed; it runs on every outcome, so
a shard that failed, was cancelled or never started fails it rather than
leaving the check skipped, which the ruleset would read as a pass. The
platform's images are pulled on every run, not cached: the pull is about a
third of the platform's start, its images run to gigabytes, and a cache that
size would not load faster than a parallel pull and would evict the npm and
browser caches from the repository's allowance.

> **Superseded on 2026-12-25 as to how the suite is divided and how the stack
> starts** (#979). The shards are no longer Playwright's own, which counts
> tests: `tools/e2e-shards/` divides the spec files by the time each took on
> `main`, and its README owns the rule. Two shards still end apart by as much
> as their runners' speeds differ. Over six trials that day the same division
> ended 5 to 75 seconds apart, and in the three furthest apart every spec on
> one shard ran slower alike.
>
> *Start the platform* no longer pulls everything, builds, and then boots.
> Keycloak, which the gateway, the BFF and most of the APIs wait on, was 69
> seconds of one start's 174, so it, the broker and SQL Server are built or pulled first and
> boot while the rest is pulled. Building them beside the whole pull was tried
> and gained nothing, since unpacking images waits on the disk. The browsers
> start while the services boot, and *Wait for the platform* reads how that
> ended. Grafana is neither pulled nor started: its image was the last to
> arrive, nothing depends on it, and no spec looks at it. A shard job took a
> median of 312 seconds over the last six trial jobs, against 393 over the
> eight of the four green pushes before. `game-day.yml` starts its stack as it
> did.

The images the backend publishes nowhere, Keycloak's among them, are built on
every run from the layers its own CI keeps at its registry (#909), and
`game-day.yml` builds them the same way. Built from nothing, Keycloak's
`Dockerfile` fetched its Maven plugins from Maven Central each time, and a
runner Central did not serve failed the job before a test ran. The backend
writes those layers on a push to its `main`, the branch this job checks out,
so Central is asked only between a change to that build and the write that
follows it. A copy in this repository's Actions cache was the alternative and
was rejected for the reason above: Keycloak's layers alone were 627 MB on 14
December 2026.

The browsers' system packages are not cached either, and #751 measured why.
Over fifteen jobs of 4 December 2026, `e2e` jobs from before the split and
`e2e-shard` jobs after it, `install-deps` took 22 to 106 seconds, median 28.
Of that, 5 to 13 seconds, median 7, went to starting, updating and resolving,
and 12 to 37, median 15, to unpacking and configuring; a cache of the archives
touches neither. Downloading the same 152 MB of archives took 2 to 73 seconds,
median 3, and 35 or more in only three jobs, while the 125 MB browser cache
took 3 to 8 seconds to restore in those same jobs, median 5. A cache of the
archives would therefore make the usual run slower; its mean saving, about
ten seconds a job, comes only from the mirror's slow hours, and it would cost
apt a downloads directory the runner may restore into and a key on the runner
image, whose updates move eleven of the archives.

> **Superseded on 2026-12-22 as to where the browsers and their packages come
> from** (#931). Both come in Playwright's own image, pinned by version and
> digest, which `e2e-shard` and `game-day.yml` run as a Playwright server on
> the runner's network while the tests stay on the runner;
> `tools/playwright-image/README.md` owns the pin, the server and what holds
> the image to the `@playwright/test` npm installs. The paragraph above judged
> a cache by the usual run, and there it would still lose; what it did not see
> was the tail. Over the 42 shard jobs of the 21 green runs before the change,
> the steps the image replaces, the browser cache's restore included, took a
> median of 38 seconds. Five took 75 seconds and 7, 9, 16 and 19 minutes, and
> the last four were `apt` downloading 140 MB at 132 to 339 kB/s. Over the
> first 14 jobs on the image, two shards and twelve game-day scenarios, the one
> step took a median of 28.5 seconds and 37 at the slowest, the pull included.
> The registry is asked for one pull, bounded and retried, which `apt` could
> not be: a `timeout` that killed it left it holding the `dpkg` lock. There is
> no browser cache now, and the retried downloads below no longer include
> `playwright install`. A cache of the archives as a fallback for a slow mirror
> was the alternative, and was not needed: it would have kept the mirror in
> every run.

The same job is where wire-type drift is noticed (#98): `e2e/wire-drift.spec.ts`
fetches the Catalog and Ordering OpenAPI documents with the `demo` user's token
and holds `core/api/types.ts` against them, failing when the backend removes,
renames or retypes a field the client reads, or makes one nullable under a type
that cannot be null. It is in this job because only this job has the stack, and
a check nobody runs is a helper. The BFF publishes no document, so its types
are excluded by their `Web.Bff/` citation and the spec asserts the BFF still
answers 404, so the exclusion cannot go stale unnoticed. The backend's contract
gate (blueprint-backend#428) covers the message contracts, not these HTTP
shapes, so the two do not claim the same thing. What the check looks at is
itself tested, without the stack: every exported interface is either checked or
cites a BFF file.

The `android` job compiles the committed Android project — `npm ci`, `npm run
build`, `npx cap sync android`, `./gradlew assembleDebug`. The sync step is not
optional: `android/app/src/main/assets/public` is gitignored, so a fresh
checkout has no web assets in the native project at all until it runs. The build
needs no Android SDK setup step because the `ubuntu-24.04` runner image ships
`android-36` — which is what `android/variables.gradle` compiles against — and
sets `ANDROID_HOME` itself. That job therefore pins `runs-on: ubuntu-24.04`
rather than following the other three onto `ubuntu-latest`: the claim above is
about an image, and `ubuntu-latest` is a label that moves.

The same job then starts the app (#87). An APK that assembles can still crash at launch or load a blank page, and a job
that only assembles looks at the package and not at what it runs as. So its last steps install an emulator, which the
image does not ship, boot it, install a debug build and wait for the products list to show a product that only a stub on
the runner serves (`e2e/native/launch.mts`). A stub and not the Compose stack, because the question is whether the shell
starts: the real stack is the `e2e` job's and the emulator walk's (§15), and a backend's fault should not fail this job.
The launch needs the emulator's two relaxations (§15), so it builds an APK of its own, after the steps that prove a
release sync leaves them out, and nothing is built after it. It therefore says nothing of a release build on a device,
whose hosts are placeholders here. The emulator's own process crashes on a runner now and then; that alone boots a
second one, and a launch that fails on a live emulator fails the job.

The same job caches the artifacts Gradle resolves, its `caches/modules-2`,
through `setup-java` (#865), and nothing Gradle compiles from them (§15).
Without it every run fetched the whole dependency graph, and Maven
Central answered the hosted runners with `429 Too Many Requests`. The key
hashes the committed Gradle files and
`android/gradle/verification-metadata.xml` (§15), so a dependency change is
fetched afresh until a run passes and saves it: on the pull request that makes
it, and again on `main`, which cannot restore a pull request's cache.

Such a cold run asks Google's mirror of Maven Central before Central itself
(#959), through `android/central-mirror.init.gradle`, which the job alone
passes to Gradle. On 24 December 2026 Central refused a cold run's first
requests to it, so the limit was on the runner's shared address before the job
had asked for anything. A retry with a back-off was the alternative and was
rejected for that: it waits on the same address for a window nobody publishes,
and #865 records a rerun refused as well. Central stays behind the mirror for
what the mirror answers 404 to; a mirror that fails outright fails the job, as
Central did. It is an init script and not a line in `android/build.gradle`
because the Capacitor projects, those in `node_modules` and the one `cap sync`
writes, declare repositories of their own. What the mirror serves is held to
`android/gradle/verification-metadata.xml` as Central's artifacts are (§15).

The steps named here retry a download from outside the repository before they
fail (#513, #517). The two `main is red` issues filed before #513 (#405, #452)
were each a failed download that passed on a rerun with no change, so the job
that fetched it was not the thing under test; that is also why a red first
attempt on `main` is rerun once before anything is filed (#519), as
`docs/change-locality.md` §6 says. The `workflow-lint` job's `curl` retries
every error, and the checksum line after it already refuses a truncated file.
`playwright install`, the Gradle wrapper's download, the Compose `pull` and
the `build` of each unpublished image in `e2e`, and the `harness` job's
package-manager installs of
`jq` on Windows and macOS run in a loop. `playwright install` is also bounded,
per attempt and by its step, well under the job's limit, so a
download that hangs on runner DNS fails in minutes and is tried again rather
than holding the job to its cancel. The attempts, delays and limits are in
`ci.yml`, and a document names no number. The RabbitMQ plugin download is in
the backend's Dockerfile, so the retry for it belongs in `blueprint-backend`.

The `harness` job runs the agent harness's own suite across a three-OS matrix,
and it is the newest of the five. It runs the whole suite — `python -m unittest
discover -s .claude/scripts` — on every runner, as the harness's own CI has
since blueprint-harness#222. Between the first harness sync and the sync that
carried that fix it ran whole on Linux alone, because the suite failed on the
other two in managed modules alone (alexander-shamray/blueprint-harness#191).
It sets up no Node, since the runners ship one, and needs no Docker: the
cases that mention `docker run` assert things about the TEXT of the scripts,
which is what writing a gate's test against what the gate is looking at
means. The
matrix is not thoroughness. `test_edit_target_guard.py` asserts three
properties of the *platform* rather than assuming them — how `..` resolves
after a symbolic link, whether the filesystem folds case, and which link
primitives exist — so a single runner would leave the Windows and macOS paths
unexercised while the module said otherwise. Python is pinned to the version
`.harness/python-version` names, the one the harness's own CI runs the suite on,
and jq is installed on the Windows and macOS runners because the suite's
`setUpModule` fails rather than skips when a required tool is absent.

> **Superseded on 2026-11-13 as to how the suite runs and when two legs skip
> it** (blueprint-frontend#489, #490). Every leg runs it through
> `.claude/scripts/shard-harness-suite.py`, the shard runner every target is
> handed and the shape the harness's own `payload-suites` job runs on all three
> hosts; run serially, the Windows leg was the critical path of every pull
> request. On a pull request the Windows and macOS legs first ask
> `.claude/scripts/harness-legs.py` whether it reaches anything the suite tests
> (`docs/harness-boundaries.md`, *The harness legs decision*), and skip the
> suite, and jq's install with it, when it reaches nothing; each still reports
> its required check. Linux runs the suite on every pull request, and every
> push to `main` runs it on all three. The paragraph above is the claim as it
> stood, kept for why the matrix exists, which has not changed.

> **Superseded on 2026-12-05 as to the Windows leg** (#749, #768). It runs as
> several legs, each one `--slice` of the suite, since it alone set how long a
> pull request waited; each slice asks `harness-legs.py` as the one leg did.
> The required check `harness (windows-latest)` is reported by the
> `harness-windows` job, which passes only when the whole matrix passed, and
> the ruleset is unchanged. `tools/harness-slices/README.md` owns the claim and
> its suite holds the legs to it.

> **Superseded on 2026-12-30 as to every push running it on all three** (#986).
> A push to `main` records each Windows and macOS leg it passed under a hash of
> what that leg reads, and a later push, or `main-red-guard.yml`'s call, skips
> a leg already recorded and names the run that passed it
> (`docs/harness-boundaries.md`, *The harness legs decision*). Running those
> legs again over the same files was most of a guard's wait. What it gives up
> is accepted there: a case that reads every tracked path runs off Linux on a
> product change only when the hash next moves, as a new runner image moves it.
> Linux still runs the whole suite on every push, and a pull request's own run
> neither skips on a record nor keeps one.

Until that job existed, nothing ran those tests at all — which mattered
because `.claude/commands/review-grok.md` argued one of its premises was
"still gated" by them.

The `ios-config` job is a configuration check and says so: `npx cap sync ios`
copies web assets and writes `Package.swift` and `capacitor.config.json`, and
it does not compile Swift. It catches a plugin missing from the iOS project or
a config that stopped parsing, and nothing else. The compile is a fifth job
left commented out in the same file: it needs a macOS runner, it costs a runner
minute per push, and enabling it is uncommenting it. It invokes `xcodebuild
-project ios/App/App.xcodeproj`, not `-workspace` — Capacitor 8 generates a
Swift Package Manager project (`ios/App/CapApp-SPM` plus `Package.swift`) and
there is no `App.xcworkspace` to point at.

> **Superseded on 2026-10-20 as to the compile.** `ios-build` is enabled
> (blueprint-frontend#88): an unsigned `iphonesimulator` build on a pinned
> `macos-15` runner, with no signing, no device and no secrets. The
> repository is public, so the macOS minutes cost nothing, which was the
> reason it had been left off. It compiles and does not launch; a simulator
> launch is a separate piece of work. The paragraph above is the claim as it
> stood, kept for what `ios-config` is, which has not changed.

> **Superseded on 2026-12-29 as to the missing plugin** (#1003). The sync writes
> the plugin list from `node_modules`, so on its own it repaired a plugin missing
> from the iOS project and passed. `ios-config` now compares `Package.swift`
> with the commit after the sync, and the `android` job the two Gradle files its
> release sync writes.

The suite that job runs is the smoke plus an accessibility walk
(`e2e/a11y.spec.ts`, `@axe-core/playwright`, failing on `serious` and
`critical`), and it runs in three Playwright projects — Chromium at desktop
width, WebKit and a Pixel 7 phone — serially, on one worker, because the smoke
leaves orders and products on a stack that cannot delete them. The walk covers
every route in `app.routes.ts` in both palettes; `app.routes.spec.ts` in the
unit suite holds its route list to the router. `docs/testing.md` owns how to
run it and what axe cannot see.

How a page looks is a claim of its own, and no other check makes it (#102): a colour token, an Ionic bump or a template
edit could move every screen and pass everything above. The `e2e-screenshots` job draws every route in both palettes at
a desktop's and a phone's size and compares each with a committed image, and the required `e2e` check reads its result
beside the shards'. It runs on the decision the shards run on, with no stack: the gateway and the realm are stubbed with
fixed data. Masking what moves on the real stack was the alternative and was rejected, since a mask hides what it covers
and a page's list is most of the page. The images are drawn in the browser image that checks them, because fonts are
drawn differently on each platform. `e2e/screenshots/README.md` owns how strict the comparison is and what a change
meant to move a page owes.

Beside the smoke, `e2e/journey.spec.ts` walks one order to `Delivered` (#97),
the client twin of the backend's `FulfilmentJourney`. The smoke's order ends
at `Out of stock` because nothing it publishes is stocked. The journey stocks
its product through Inventory's own admin route, which `demo` may call
locally, and leaves despatch and delivery to the stack's own timers: Shipping's
fulfilment tick and tracking poll, and the carrier simulator's default feed.
So the client gains no door for a test. It runs in all three projects, which
leaves three more delivered orders per run on a stack that keeps them, and it
waits on the buyer's own screen with a stated ceiling rather than a sleep.

The smoke has no retries (`playwright.config.ts`, `retries: 0`) and no skip
path: `e2e/smoke.spec.ts`'s `beforeAll` asserts the gateway is answering and
fails with a message naming the address if it is not. That follows the backend's
own rule, stated in `docs/backend-architecture/12-test-strategy.md`: "A skip on
a missing daemon fails open: CI goes green on a runner whose Docker broke."

> **Superseded on 2026-10-18 (#85).** Until then this section was headed
> "What CI runs, and the one test that is left failing", and the claim below,
> that one smoke test fails on the development machine and is left failing
> there, stopped being true on that host. On 2026-10-18 the stack's own
> RabbitMQ container bound its published ports there (the backend's
> `deploy/compose` files own them), and every smoke test passed in every
> project, the order test among them. No port override was needed, and none
> is written down: the backend's `14-local-development.md` documents none,
> and a second procedure invented here would be the copy that drifts. The
> diagnosis stays true. A Bad Gateway at the order means `ordering-api` never
> started because RabbitMQ did not reach healthy, and a native broker holding
> the AMQP port those files publish is the first thing to look for:
> `netstat -ano` gives the PID listening on it, and
> `tasklist /fi "PID eq <pid>"` names the process. The text below is kept as
> it was written, and its rule stands: the test is left red, never skipped.

**All three smoke tests pass in CI. One of them fails on the development
machine, and it is left failing there.** CI is the authority on this, and it
says the client is fine: the `e2e` job builds the stack from the backend's
`main` on a clean runner and reports `3 passed`. What follows is a fact about
one host, recorded because that host is where the tests are usually run.

`demo browses, quotes, orders and tracks the ending` gets as far as placing the
order and receives a Bad Gateway from the edge, because `ordering-api` is not
running: `deploy/compose/services/ordering.yml` makes it depend on `rabbitmq`
being healthy, and on this host RabbitMQ cannot bind 5672
or 15672 — a native `erl.exe` already holds them. That is an environment fact
about one machine rather than a defect in the client, and every step before the
order passes: sign-in, browsing, adding two products, quoting, reaching
checkout, filling the address form.

That test has a second failure mode worth telling apart from this one, because
both are environmental and they look nothing alike. If it fails EARLIER — at
`Total:`, with a `Method Not Allowed` banner on the cart — the running
`web-bff` container is older than backend PR #201: the quote became a POST in
that PR (ADR-045), this client sends POST, and an image built before it routes
only GET. `docker compose up -d --build web-bff` in the backend repository is
the fix, and `docker ps --format '{{.Image}} {{.CreatedAt}}'` is how to see it
coming. A 405 at the quote is a stale image; a Bad Gateway at the order is
RabbitMQ.

Marking it skipped would make the suite green on a machine where ordering does
not work — exactly the fail-open the rule above refuses. Leaving it red costs a
red run and states something true. The other two tests pass against the real
stack: a published product reaches the catalogue with no page reload (which is
what proves `CatalogRefresh`, rather than navigation, is doing the work), and
the `browser` user sees no Publish tab and is refused a direct navigation to
`/tabs/publish`, landing on `/tabs/account?denied=catalog:write` with the banner
that names the permission it lacks.

**The game day is a workflow of its own, not a job here** (#628).
`.github/workflows/game-day.yml` causes a failure the client documents a
response to, such as the gateway stopped or Keycloak unreachable, and checks
the screen's answer; `e2e/game-day/README.md` owns the scenarios. Each
scenario starts and tears down a whole stack of its own, which is the `e2e`
job's cost once per scenario, so the scenarios run on `workflow_dispatch` only
and are no check a pull request waits on; the suite of its runner, which needs
no stack, is a step of `ci.yml`'s `web` job, where a red one on `main` is filed
as any other red job there is (#1003).

**Code scanning is a workflow of its own too** (#956).
`.github/workflows/codeql.yml` runs CodeQL over the TypeScript, the Python and
the workflows. A pull request analyses only the languages its files reach, so
its `Analyze` checks are not among those `docs/harness-local.md` *Ship checks*
says `/ship` step 6's wait must find, while a red one still stops the merge. A
push to `main` and a weekly run analyse all three, which keeps the baseline a
pull request's alerts are compared with. A pull request's scan reports only on
the lines it changes, so its zero says nothing of the rest; a manual run on the
branch reads the whole tree. **Kotlin and Swift are left out**:
CodeQL reads neither without building it, so each would repeat the `android` or
`ios-build` job's compile, Swift's on a macOS runner, to read the few files of
native code the two shells hold.

**One query is filtered out, and a gate stands where it stood** (#965).
CodeQL's `actions/cache-poisoning/poisonable-step` judges a workflow by its
trigger, so it reported each step of the main-red guard's run, which runs a
pull request's code on `main` by design, and would have reported each step
added to one. `main-red-guard.yml` now sets `cache-mode: read`, which leaves
that run, the `ci.yml` it calls included, no cache to write, but the query does
not read the key. Dismissing each alert as it came was the alternative and was
rejected: a list that always shows a high hides a real one. The filter covers
every workflow, so `tools/cache-scope/` refuses one that runs a pull request's
code on `main` without that cap; its README owns the rule and what it cannot
see.

---

## 15. The native shell: one scheme, two origins, and a round trip nobody has run

Phase B adds Android and iOS around the same web build. What is worth writing
down about it sorts into four kinds: host decisions this client only obeys, one
local relaxation with a gate on it, one contract whose two halves live in two
repositories that cannot see each other, and a gap.

**The callback scheme is repeated in six places, and none of them can
import another.** The realm's `mobile-app` client registers exactly one
redirect URI, `blueprint://auth/callback`
(`deploy/compose/keycloak/realm-export.json`), and Keycloak compares it as a
string. Every copy is an independent change point:

| Where | What it is for |
|---|---|
| `environment.ts`, `environment.development.ts`, `environment.android.ts` | `auth.nativeRedirectUri` — what the strategy actually sends. Three files, because each build configuration carries its own whole `Environment`. |
| `android/app/src/main/AndroidManifest.xml` | the intent filter that makes Android hand the return to this app |
| `ios/App/App/Info.plist` | `CFBundleURLTypes`, the same job on iOS |
| `deploy/compose/keycloak/realm-export.json` (backend repo) | the only redirect URI Keycloak will accept |

Six is five too many and there is nowhere better to put it: three are
TypeScript here, two are native manifests, one is JSON in another repository.
The three environment files are the one group that could be collapsed — they
differ only in host — and they are not, because `Environment` is deliberately
one flat shape per build with no inheritance between them (§2). A scheme
change has to visit all six, and a miss shows up as a sign-in that completes
in the browser and returns nowhere.

**It was seven, and the seventh did nothing.** `capacitor.config.ts` carried
the same URI as `plugins.App.launchUrl`, and this table used to list it. No
such key exists: `@capacitor/app` declares the App plugin's entire
configuration as `{ disableBackButtonHandler?: boolean }`, and the only
`launchUrl` in any Capacitor source is `CustomTabsIntent.launchUrl` in the
Browser plugin — an Android API call, not a key anything looks up. So it was
inert, and it read as load-bearing —
the worse of the two failures, because a scheme change that updated it and
missed a real copy would look done. Nor was it dropped on the way to the
device: `cap sync` serialises whatever the config object holds, so the key was
written into the generated `capacitor.config.json` on every sync and read by
nothing at the other end — measured both ways, with the key restored and
without it.

It survived because the Capacitor CLI only TRANSPILES that file, so a key
nothing reads and a key that compiles are the same file to `cap sync`. What
surfaced it is the spec below importing the module, which puts it in a
type-checked program for the first time. The rejection is narrower than it
looks and worth stating exactly: `PluginsConfig` carries an open index
signature that would have admitted `launchUrl` on its own, and what refuses it
is `@capacitor/app`'s module augmentation declaring `App` as a named property,
which wins over the index signature for that key. So the compiler catches this
for plugins that describe their own configuration, and not for the others.

**The Android intent filter matches the host as well as the scheme.** `<data
android:scheme="blueprint" android:host="auth" />` rather than the scheme
alone, because the narrower filter is the one that matches the single redirect
URI the realm registers. The activity's generated
`android:launchMode="singleTask"` is what makes the return land in the running
task rather than in a second copy of the application — without it the returning
intent would start a fresh instance whose heap has no PKCE verifier in it, and
the exchange would fail for the same reason the web strategy's
`HybridOAuthStorage` exists to prevent on its own platform.

**A packaged native build is a different origin from the dev server.**
Capacitor serves the bundle from `https://localhost` on Android and
`capacitor://localhost` on iOS. The gateway's CORS list
(`deploy/compose/services/gateway.yml`, `Cors__Origins__*`) admits
`http://localhost:5173` — the Angular dev server — and `https://localhost`, the
Android origin (backend #263); the iOS origin is absent, because the edge
admits http and https alone. Measured on an emulator on 2026-10-16: the
catalogue read from `https://localhost` succeeds. (The two
native origins are secure contexts, which is also why
`native-auth.strategy.ts` can rely on `crypto.subtle` for its S256 challenge;
jsdom has no `crypto.subtle` at all, which is why its spec stubs Node's
WebCrypto over it rather than asserting a stand-in digest.)

**The emulator reaches the host at `10.0.2.2`, not `localhost`.** Inside an
Android emulator `localhost` is the emulator. `environment.android.ts` carries
the host alias for the gateway and for Keycloak, and `ng build --configuration
emulator` is what selects it — through `npm run emulator:android`, the one
script that runs that build, and runs it with the sync the next note is about.
Which environment a build carries stays a build-time file replacement, as it is
for the web: a client that sniffed its own host would be deciding its
configuration from the thing the configuration is supposed to decide.

**The emulator's cleartext is two blocks, and it takes two keys.**
`environment.android.ts` points at `http://10.0.2.2:5000` and
`http://localhost:8080` (the issuer, for the reason the end of this section
gives), while Capacitor serves the page from
`https://localhost` — `androidScheme` defaults to `https`. Those requests are
refused twice over and by different parts of the system, which is why the
obvious single fix is half a fix:

| Block | Key | What it does |
|---|---|---|
| The platform disables cleartext outright (API 28+; `variables.gradle` targets 36) | `server.cleartext` | writes `android:usesCleartextTraffic="true"` into `android/capacitor-cordova-android-plugins`' manifest, which the manifest merger folds into the app's |
| The page is `https://`, so an `http://` subresource is active mixed content | `android.allowMixedContent` | puts the WebView into `MIXED_CONTENT_ALWAYS_ALLOW` (`Bridge.initWebView`) |

Capacitor's own declarations call both "not intended for use in production",
and `capacitor.config.ts` is one committed file for every build with no
`--config` answer to Angular's `fileReplacements`. So both keys are gated on
the environment of the process running `cap sync`: `npm run emulator:android`
builds with the emulator configuration and syncs with the flag set, and any
other sync — a developer's, the ci `android` job's release one — produces a build
with neither; that job's launch builds with both, on purpose (§14).
A flagged sync says so on stderr, and one over any bundle but the
emulator configuration's is refused, since an inherited `BLUEPRINT_EMULATOR=1`
would otherwise relax a release build without a word (#694, item 2). The ci
job asserts both directions, because a release APK that ships cleartext would
pass every other check in that file, and a gate that only tested the off
direction would keep passing if a Capacitor major moved a key.

`server.androidScheme: 'http'` looks like a one-key alternative and is not
one. It clears the second block only: `androidScheme` feeds the local asset
server's URL and the bridge's same-origin check (`Bridge.getScheme()`) and
nothing else, so it never reaches `usesCleartextTraffic` or the platform's
`NetworkSecurityPolicy`. An `http://10.0.2.2` call from an `http://localhost`
page is still `ERR_CLEARTEXT_NOT_PERMITTED`, and `server.cleartext` is still
required. What it actually trades is `allowMixedContent` for a change to the
origin the gateway and the realm each have to admit — the subject of the
gateway-origin note above and the realm-origin note below. One origin for
every build is worth more than one fewer key.

iOS is untouched — the simulator reaches the host at `localhost` with no alias,
and its cleartext question is App Transport Security in `Info.plist`, not
either key here.

**The token exchange is a second browser request, to a different host, and the
realm now grants the origin it comes from.** The gateway note above is one hop;
this is the other one, and fixing either does nothing for the other.
`native-auth.strategy.ts` posts the authorization code to Keycloak's token
endpoint with `fetch`, which on a device is a cross-origin request from the
WebView's own origin — `https://localhost` on Android, `capacitor://localhost`
on iOS. `webOrigins` on the `mobile-app` client is what decides whether the
WebView may READ the answer, and it used to be `[]`. It now names both
(`realm-export.json`), which is the symmetrical fix to the
gateway one and keeps `fetch` plain `fetch`.

*The alternative, and why it was not taken.* Capacitor's `CapacitorHttp` would
have `fetch` serviced by the native HTTP stack, where CORS never applies, and
needs no backend change at all. It also patches `fetch` and `XMLHttpRequest`
process-wide, so every `HttpClient` call to the gateway stops being a browser
request too — which would take the gateway's CORS story, the `Retry-After`
exposure §10 depends on, and anything else assuming browser semantics with it.
One realm field is a smaller blast radius than that, and nobody has a device
attached to check the larger one on.

*The values are this repository's to keep, and a test now keeps them.* The
backend's realm gate (`deploy/keycloak/realm_check.py`, `check_web_origins`)
asserts the obligation — granted, non-empty, no wildcard, every entry a real
browser origin — and deliberately declines to assert WHICH origins, because
what a packaged app's origin actually is comes out of `capacitor.config.ts`
here. Pinning literals there would fail a realm that had been corrected rather
than one that had drifted. So the contract has two halves in two repositories
and neither side can see the other: `webview-origin.spec.ts` holds this one,
asserting that the config's four origin-moving fields — `server.url`,
`hostname`, `androidScheme`, `iosScheme` — still produce exactly the pair the
realm was told to expect, for a release sync and for both selectors of the
emulator gate. The tempting `androidScheme: 'http'` above is precisely the edit
it exists to catch: it would move the Android origin to `http://localhost`,
which the realm does not grant and which nothing else here would notice.

Three of those four fields are normally absent, so the origin comes from a
default held in Java and Swift rather than from anything in this repository.
The spec reads those defaults out of the installed platform sources
(`CapConfig.java`, `Bridge.java`, `CAPInstanceDescriptor.swift`) instead of
writing them down, because a test that wrote them down would only agree with
itself: a Capacitor major that moved a default would move this app's origin off
a grant that stayed exactly where it was. Every way of failing to find one
throws rather than falling back — a guard that quietly substituted its own
assumption for a default it could no longer locate would keep passing at the
moment it stopped meaning anything.

*Why a guard rather than a strategy test.* This failure is silent on both
sides. `application/x-www-form-urlencoded` is CORS-safelisted and a public
client sends no `Authorization` header, so there is no preflight to fail: the
request goes out, Keycloak mints a token, and the browser discards the response
for want of a matching `Access-Control-Allow-Origin`. The code is spent,
`fetch` rejects with a `TypeError`, `post()` reports `unreachable`, and the
user gets a sign-in that failed for no stated reason. Every one of the
strategy's unit tests injects a `fetch` mock, which is exactly the layer that
cannot see a browser refusing to hand over a real response — the bug was read
out of the realm export, not observed on a device.

**The native strategy runs one lifecycle operation at a time.** Opening a
sign-in, redeeming its code, renewing and signing out each read state, await
the network, the browser or secure storage, and then write. Run side by side,
a renewal's write lands after a sign-out has cleared storage, or a sign-out
revokes the token of the sign-in that followed it. A guard for each
interleaving leaves the next one open, so `NativeAuthStrategy.serialize()`
queues the operations and each settles before the next begins. A sign-out
therefore reads the token that a renewal ahead of it has just rotated. The
pending sign-in is the exception: the queue cannot be held while somebody is
at the login page, so a step that resumes checks that its flow is still the
pending one. A request to Keycloak is bounded, body included, because
everything queued behind it waits.

**The refresh token does not follow an iOS backup to another device.** The storage plugin's default Keychain access
lets an item migrate with an encrypted backup, so whoever restored one elsewhere, with its password, would hold the
session there. `adaptSecureStorage` names a this-device-only access on every write, and a restore on another device
starts signed out. It writes with the plugin's `set`, which stores JSON, rather than with `setItem` under a changed
default access: the entries written before it are the bare token, so the form tells a read which entry is still to
move, and it returns a bare one and writes it again. A read that can write has to wait its turn like the operations
above, so the one at launch is queued too. The access is iOS's alone, and none of this has been observed on a device.

**A close the app makes must not read as the user dismissing the browser.**
`@capacitor/browser`'s `browserFinished` carries no payload, so it cannot say
which tab it is about. On Android `close()` resolves at once and the event, if
one comes, follows later. After a sign-out and an immediate sign-in it could
arrive with the new tab already open and reject a flow the user never touched.
`adaptBrowser` therefore has an Android close wait for that event, up to
`CLOSE_EVENT_BOUND_MS`, and consume it. The close runs inside the strategy's
queue, so the next tab cannot open first. An event later than the bound is
still taken for a dismissal. iOS resolves `close()` when the dismissal
completes and sends no event for it, so nothing waits there.

> **Superseded on 2027-01-01 as to a close after a sign-in** (#77). The
> return has closed that tab already and no event follows, so nothing waits
> for one (§12, *A return from the login page has already closed the tab, and
> no event says so*). The paragraph above is the claim as it stood, and still
> holds for a tab that is up when the app closes it.

> **That note is superseded in turn** (#1047): the return leaves the tab up, so
> the close after a sign-in waits for its event like any other (§12, *The login
> page has a task of its own, and the app's close ends it*).

**What has not been done.** No device or emulator has run this client. The
Android project builds a debug APK, the native strategy is covered by
forty unit tests with no device attached, and the iOS project is
generated — none of that is the same as a round trip through a real system
browser. Most of those forty exist because review found a bug, which is
worth noting: unit tests around a mocked `fetch` and a mocked browser can pin
every decision this class makes and still say nothing about the origin above,
because that is the platform refusing a request the mocks always allow. The
guard added with it does not change that either — it asserts that this config
still produces the origin the realm grants, which is a statement about two
files and not about a WebView. Plan Task 20
is that round trip, and it is deliberately still open. Running it means, in
order:

1. Bring up the backend's Compose stack. Neither side needs an edit — the
   gateway admits `https://localhost` and the export names both native origins
   — but Keycloak imports a realm only when
   it does not already have one, and `start-dev` keeps its database inside the
   container. A keycloak container that imported the realm before those
   origins were added is still serving the empty `webOrigins`; recreate it
   rather than restarting it.
2. `npm run emulator:android`, then `npm run emulator:android:run`. The
   relaxations of the note above are set by the flag that first script
   carries, and `cap run` re-syncs by default — so the launch has to pass
   `--no-sync`, which is the only thing the second script is for. A bare `npx
   cap run android` would silently overwrite the flagged sync with a release
   one and fail exactly as if the fix were not there.
3. Sign in: the system browser must open (not a web view inside the app), and
   the return must land back in the running app rather than in a new copy of
   it. Then open a sign-in, sign out, and sign in again at once: the second
   login page must stay up. That is the check #28's fix cannot get from its
   unit tests — whether `CLOSE_EVENT_BOUND_MS` really outlasts the plugin's
   `browserFinished` after a close is decided by Android's activity ordering,
   which the source does not settle.
4. Browse, quote, order and follow the order to its tracking detail — the path
   `e2e/smoke.spec.ts` drives on the web — then cancel an order that is still
   cancellable, which the smoke cannot (spec §7, *Testing*, and the
   comment in `e2e/smoke.spec.ts`: its products are unstocked, so the order ends
   `out_of_stock`).
5. Force-stop the app and relaunch: the cart must survive (Capacitor
   Preferences) and the session must survive too (the refresh token in secure
   storage), which is the one behaviour that differs from the web by design
   and the sentence the account page shows because of it.
6. Signed in, open an order that can be cancelled, lock the device for longer than the access token lives, unlock it
   and cancel at once: no login page may open, and the cancellation must be sent (§12, *A native token that expired in
   the background is renewed before anybody is asked to sign in*).

Steps 1 and 2 were run on 2026-10-16 and `docs/testing.md`, *The emulator round
trip*, records how, and what a hand has to do. Step 3's first half ran too: the
login page opens in Chrome, the return lands in the running app, and the
session survives a force-stop and relaunch. It needed one change here and one
reverse on the host. Keycloak's frontend URL is pinned to `localhost`
(blueprint-backend #1069, whose answer is that the pin stays), so the
emulator's issuer is `http://localhost:8080/realms/commerce` rather than the
`10.0.2.2` alias, and `adb reverse tcp:8080 tcp:8080` makes that the host's.
Not observed: steps 4 and 5's cart and order path, and step 3's
sign-out-and-in race. Step 6 was added after that run and has not been run.

> **Superseded on 2027-01-01: all six steps have run on an emulator, and
> nobody had to be there** (#77). `.github/workflows/emulator.yml` walks them
> on GitHub's hosted Linux runner, on the `system-images;android-36;google_apis;x86_64`
> image with Chrome and Android System WebView `133.0.6943.137`, against the
> backend's Compose stack, and `docs/testing.md`, *The emulator round trip*,
> says what each step passes on. This closes plan Task 20, whose record stays
> as it was written. What the walk showed:
>
> - **Step 3.** The login page opens in Chrome. The return lands in the same
>   process and the one copy of the activity, and the refresh token is in the
>   app's preferences in no readable form. It found one defect, a wait on every
>   sign-in (§12, *A return from the login page has already closed the tab, and
>   no event says so*). In the race the first tab's `browserFinished` came
>   about a tenth of a second after the close, well inside
>   `CLOSE_EVENT_BOUND_MS`, and the second login page stayed up and signed in.
>   The race starts from a launch that could not reach the realm, because only
>   then does Account offer a sign-out beside Sign in.
> - **Steps 4 and 5.** Publish, browse, quote, order, track and cancel all
>   work, and the cart and the session survive a force-stop. The order can be
>   cancelled because the walk holds Shipping back.
> - **Step 6.** Left alone, the emulator kept the app running behind the lock,
>   and its timer renewed the token. So the walk suspends the app's process
>   for longer than the token lives. On return the overdue timer fired at once,
>   before the app was told it was in front, and the cancel was sent with no
>   login page. That answers §12's open question for a suspended process: the
>   timer is late, and does not stand still.
> - **The loopback ports.** The WebView reaches the object store and the image
>   edge on `127.0.0.1` through `adb reverse` (§11). No image was uploaded.
>
> Still unproven: **iOS, all of it**, which is compiled and has never been
> launched; a phone rather than an emulator, its own sleep included; any other
> Android version, whose activity order may differ; and a release build, since
> the walk runs the debug one. The title of this section and the paragraphs
> above are the claim as it stood.

**The page draws under the notch, and what that does is unmeasured.**
`src/index.html` asks for `viewport-fit=cover` (#86), without which
`env(safe-area-inset-*)` reads zero and Ionic's `--ion-safe-area-*` variables,
which `@ionic/core`'s sheet defines from it, pad nothing.
`src/app/core/config/viewport.spec.ts` holds the attribute. Whether the header
and the tab bar clear a real notch, the status bar and the keyboard over the
checkout form are all unobserved: they need a device, and the back button with
them.

> **Superseded on 2027-01-01 as to Android** (#1088). The header, the tab bar, the status bar and the keyboard over the
> checkout form have been seen on emulators, a notched display's among them, and two of them were wrong (§12, *The
> system bars follow the sheet that is on, and an older Android insets the page twice*). iOS is still unobserved. The
> paragraph above is the claim as it stood.

**The keyboard takes its room from the page, and `@capacitor/keyboard` is there for iOS to do the same (#1088).** On
Android the window shrinks to what the keyboard leaves, with or without the plugin. A `WKWebView` does not shrink: the
keyboard lies over the page. Ionic asks the plugin for the resize mode, and without an answer it pads the content by a
guess of 290 px, and only for a field it has to scroll to. The plugin resizes the web view itself by default, `native`,
so the checkout form ends above the keyboard and Place order can be scrolled to. That default is the whole of its
configuration here, and `resizeOnFullScreen` stays unset, as `SystemBars` asks. Its events also tell Ionic to hide the
tab bar while the keyboard is up, which was seen on Android 14 and gave the form 57 px more. What iOS does is read from
the plugin's and Ionic's sources and has not been seen: nothing here has launched iOS.

**The icon and the splash are temporary, and Android's splash is the theme's
(#1089).** Both projects carry the mark of `public/icons`, generated until there
is artwork. From Android 12 the system draws the splash from
`AppTheme.NoActionBarLaunch`'s `windowSplashScreen*` attributes, not from
`splash.png`, so artwork replaces what those name as well. Seen on an API 36
emulator, icon and splash both; no older Android and nothing on iOS was launched.

> **Superseded in part: the back button no longer waits for a device.** The next paragraph says what answers it and
> how the emulator walk presses it. What else the notch's paragraph leaves unobserved is for the note under it to say.

**Android's Back is Ionic's while there is a page to pop, and the shell's after that (#1087).** #86 reads that nothing
handles the button, and that is half true. `@ionic/core` listens for `backbutton` in a native app, and Capacitor's
bridge answers that by registering with `@capacitor/app`, so Ionic already closes an open sheet or alert, and then pops
the active tab's stack: checkout goes back to the cart with no code here. What it leaves is a press with nothing to
pop, which it drops. `answerHardwareBack` in `src/app/tabs/hardware-back.ts` takes that press:

- **A pushed page with nothing beneath it** goes to its tab's root, where its own back arrow goes. An order opened from
  the placed page is one: History's stack holds the order and no list.
- **Another tab's root** goes to Products, the tab the app opens on.
- **Products** puts the app behind the home screen with `minimizeApp`, as Android itself does with a launcher activity
  since version 12. `exitApp` would finish the activity, and the access token and the page's state go with it.

It is registered over Ionic's pop rather than under it, because Ionic starts its pop and passes the press on without
waiting to see whether anything was popped. iOS has no such button and sends no such event, so nothing here asks for
the platform, and `capacitor.config.ts` sets none of the plugin's configuration. The walk's `back` step presses the
real button (`e2e/native/round-trip.mts`).

**What the native build takes on trust is pinned, and what it shares is
narrowed (#691).** The Gradle wrapper carries `distributionSha256Sum`, Gradle's
published SHA-256 for the archive it names, so a build refuses any other. The
committed `gradle-wrapper.jar` is what does the refusing, so the `android` job
first holds that jar to the SHA-256 Gradle publishes for it (#1003).
`Package.resolved`, under
`ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/`,
pins `capacitor-swift-pm` and the two packages the plugins pull in to the
revisions their tags named on 2026-11-29; it was written from `git ls-remote`
rather than generated by Xcode, which no machine here runs, so the first Xcode
resolve may reorder it, and building with
`-onlyUsePackageResolvedVersionsForResolution` is `ci.yml`'s to add. The
FileProvider shares `getExternalFilesDir(DIRECTORY_PICTURES)`, where the
camera's legacy flow shoots, instead of the whole of external storage, and the
cache root, where both flows and `ioncamera-android` write; neither has run on a
device since. Signing material is ignored at any depth by the root `.gitignore`.
Every artifact the Android build resolves from a repository, the build's own
plugins included, is held to a SHA-256 in
`android/gradle/verification-metadata.xml` (#694, item 4), so a build refuses
one a repository swapped. A local jar is not resolved, so nothing hashes it:
`app/build.gradle`'s `flatDir` and `libs` sources are gone (#701), but the
`capacitor-cordova-android-plugins` module `cap sync` writes and
`@capacitor/android`'s own module still compile any jar in their `libs`
directories, none of which exists today. The price is that a Gradle
dependency bump, Dependabot's included, fails `android` until the file is
written again, which needs the Android SDK; `docs/testing.md` has the command.

> **Superseded on 2026-12-04 as to the iOS build's resolution** (#691, item
> 5). `ios-build` now passes `-onlyUsePackageVersionsFromResolvedFile`, so it
> resolves Swift packages from the committed `Package.resolved` alone and
> fails on a resolution the file does not hold, rather than fetching a moved
> tag; it is also the first check that Xcode accepts the file as written. The
> flag the paragraph above names is not one `xcodebuild` has: the runner's
> refuses it as an invalid option, and its usage lists this one. The paragraph
> above is the claim as it stood.

**A run on a restored Gradle home is held to
`android/gradle/verification-metadata.xml`, and nothing else the cache
restores is run (#868, #870, #872).** Since #865 the `android` job can
start on a Gradle home from its cache (§14), and a build there hashes each
artifact under `caches/modules-2` again before it uses it. On a warm home, a
build refused a `google-services` jar on the buildscript `classpath`, and then
an `androidx.core` AAR, each altered in the cache after a passing build, and
passed with both put back. On a checkout with no `android/.gradle`, as CI's
is, it refused the jar again when the alteration kept its size and
modification time, with the home's own file-hash cache in place. What Gradle
derives from those artifacts is not held the same way: with every compiled
build-script class under `caches/jars-9` overwritten, the next build loaded
them as they were and failed, so a valid replacement would have run. The
cache's path is therefore `caches/modules-2` alone, and each run derives the
rest again: a clean debug build on a home holding only that directory passed
with `--offline`, so no repository is asked for anything, and took longer than
on the whole home. The path decides what a run saves, not what it restores:
the first run with it hit the entry saved under the same key with the whole of
`caches`, and an entry unpacks whatever it holds. So the job deletes all of
`caches` but `modules-2` before Gradle first runs. Gradle's parsed copy of the
module metadata, under `modules-2/metadata-*`, is read as restored (#872): with
`androidx.core`'s AAR renamed in its descriptor, a build on a warm home with no
`android/.gradle` asked for the new name, offline and online alike, so a
descriptor decides which artifacts a build fetches and no checksum names it.
What it fetches is still hashed, and that is the bound, but
`verification-metadata.xml` trusts any `-sources` or `-javadoc` jar by its
name, for an IDE's import: with the AAR's name changed to its sources jar, the
build downloaded that jar unchecked, passed, and packed its files into the APK.
Without the two `trust` lines the same build was refused and a clean one
passed, so the job drops them before Gradle runs; no build there resolves
either kind. The path stays `modules-2`: on `files-2.1` alone an offline build
could not resolve the build script's classpath, so every run would ask a
repository for each module's metadata again. The wrapper's
directory is restored as a cache entry of its own whatever that path says, and
the wrapper checks `distributionSha256Sum` only when it downloads the archive:
a jar altered in the unpacked distribution ran `./gradlew --version` without
complaint. So the job deletes `wrapper/dists` too, and each run downloads and
checks it again.

---

## 16. The service worker caches the shell and nothing else

The web build is installable and keeps its shell for offline (#99). The worker
that does it is `@angular/service-worker`, configured by `src/ngsw-config.json`,
and the argument of this section is where its cache stops, because the next
reader will want to move that line to make offline "work better".

**No API response is cached, ever.** A price and a stock figure are the
server's facts, and a stale one is a lie with a price on it: the same argument
as §9, that the client never computes money, applied to the cache. The config
has no `dataGroups`, no asset group lists a `urls` entry, and no file pattern
matches `/api/...`; `src/app/core/config/cache-boundary.spec.ts` reads the
config as data and fails on each, and runs every pattern against the URLs that
must never be cached so that a pattern widened later is a red build and not a
review comment. Offline therefore means "the shell opens", not "the catalogue
is available": the products list keeps the rows already loaded this session,
in memory and nowhere else, says they are as last loaded, and the shell shows
a banner (`OnlineStatus`, `OfflineBannerComponent`). A list that survived a
restart would be an API cache by another route.

**Nothing from the identity provider is cached.** The silent-refresh round
trip loads `silent-refresh.html` in an iframe, which is a navigation request,
and the worker answers a navigation inside its scope with `index.html`, the
application shell, unless the URL is excluded: an iframe that receives the
shell instead of the page that posts the code back breaks sign-in quietly.
`navigationUrls` therefore excludes `/silent-refresh.html`, `/api/**` and
`/.well-known/**` by name. The default exclusion of anything with a dot in its
last segment would already cover the first, and the explicit line is there
because a rule that holds by accident of a filename is one rename from not
holding. The discovery document, the token endpoint and the login page are on
the identity provider's origin, outside the worker's scope. **Not observed:**
the round trip against a real Keycloak under an installed worker; the unit
tests read the config and cannot show what a browser does with it.

**The native builds do not register it.** Capacitor serves the bundle from
`https://localhost` and `capacitor://localhost` (§15), and the app store's
update is already the thing that replaces it; a worker there is a second cache
in front of that update with its own idea of which build is current.
`serviceWorkerEnabled(devMode, nativePlatform)` refuses both a development
build, where a worker would serve the previous build to `ng serve`, and a
native one, and `app.config.ts` is asserted to call it with exactly those two
inputs.

**A new shell replaces the old one when the user next goes to Products.** The
worker keeps serving the shell it installed until the page is loaded again, so
a tab left open keeps calling the API shape it was built against after the
backend has moved on: this client's version of drift. Loading the page again
discards everything held only in memory, and that is more than the form on
screen: Ionic keeps each tab's pages alive, so a reload at any navigation also
drops the checkout's quote (`CheckoutHandoff`, whose guard sends a reloaded
app back to the cart), a publish form not yet sent, and the other tabs' pages.
Only the cart survives a reload, by design. So `ShellUpdates` takes a waiting
shell at the next router `NavigationStart` to the products tab and nowhere
else, activates it and loads that address fresh; the listing there is fetched
afresh anyway, so it is the one destination that costs nothing. It is an
allow-list on purpose: a deny-list of "screens that hold state" would rot, and
a page added next month that holds a handoff is protected by default. Not on a
prompt, because a banner asking permission to be current is one more thing to
ignore. It also asks for an update at start and whenever the connection
returns. The cost is that a user who never opens Products keeps the old shell
until they reload; the page they are on is still the build they loaded.

> **Superseded on 2026-12-01 as to when a waiting shell is taken, and what the
> load costs** (#696). The list of what a load drops left out the session. The
> worker is the web build's, and there tokens are held in memory only and
> starting up signs nobody back in (§2), so loading the page signed a
> signed-in user out at their next visit to Products. `ShellUpdates` now takes
> a waiting shell there only while nobody is signed in. While somebody is, it
> neither activates the new version nor loads anything; it keeps the shell as
> waiting and takes it at the first visit to Products with nobody signed in.
> §2's posture is unchanged: signing back in silently at startup was the other
> way out, and it was left, because it changes what a reload means in order to
> serve an update. Telling the user why they were signed out was left too,
> since it keeps the loss. A signed-in tab picks the new shell up at its next
> full load, which a sign-out's redirect or the user's own reload is. That
> rests on the worker giving a new page the newest version it has installed,
> read in `@angular/service-worker`'s `ngsw-worker.js` (`assignVersion` maps a
> client it has not seen to `latestHash`) and, as below, not observed in a
> browser. The cost grows by one case: a user who stays signed in and never
> reloads keeps the old shell. The paragraph above is the claim as it stood,
> kept for why the shell is taken at Products and not on a prompt, which has
> not changed.

**The bundle.** `@angular/service-worker` is a runtime dependency (exact pin,
the lockfile in the same commit, as for every dependency), and §13's budget is
unchanged. The production build measures 1.22 MB raw and 239.12 kB
transferred for the initial chunks, under the 1.3 MB warning; the worker's own
files (`ngsw-worker.js`, `safety-worker.js`) are separate assets and not in
that figure, and the delta against a build without the library was not
measured. The `shell` group prefetches every script and the stylesheet (59
URLs in the built `ngsw.json`, the lazy page chunks among them), so the first
visit downloads the application's code once and an offline start can open any
screen; the `static` group is the three icons, fetched when first used. The
built `ngsw.json` has an empty `dataGroups`, and `silent-refresh.html` is in
no group.

**What was not run.** The `e2e` smoke runs against the development server,
where no worker registers, so nothing in CI exercises an installed worker.
Installing the build in a browser, going offline and reloading, and a
Lighthouse installability audit are a hand's.

**The shell admits script from itself and two inline scripts by hash (#691).**
A `<meta>` Content-Security-Policy in `src/index.html` sets `script-src 'self'`
with the hashes of the appearance script and of the one the production build's
critical-CSS inlining writes, `object-src 'none'` and `base-uri 'self'`;
`src/app/core/config/csp.spec.ts` holds the hashes to the source's inline
script and to a hand-kept copy of the build's; nothing compares that copy with
a built `index.html`, since the e2e suite runs the development server, where
the build's script is never written, and a check after the `web` job's build is
`ci.yml`'s to add. It comes
before any script, since a meta policy governs only what follows it, which is
also why Capacitor's Android bridge, injected straight after `<head>`, is not
refused. `connect-src` is not limited: the gateway, the issuer and the object
store differ per environment and `index.html` is one file for all of them.
`frame-ancestors` needs a response header, and the host that would send it is
not in this repository; nor is the one that should send
`Cross-Origin-Opener-Policy: same-origin`, which leaves a page that opened the
shop no window to post to (§2, #981); Angular's `security.autoCsp` would replace the hashes,
and `angular.json` is not this change's to edit. A production build served
locally and the development server both loaded with no violation reported.

> **Superseded on 2026-12-04 as to what compares the copy with a build**
> (#703). After its build, the `web` job hashes the inline scripts of the
> built `index.html` with `tools/release-check/` and fails unless they are
> exactly the policy's hashes (§14), so an `@angular/build` bump that changes
> the critical-CSS script fails there rather than shipping an unstyled shell.
> The paragraph above is the claim as it stood.

---

## 17. Every user-facing string is marked, and the locale has one owner

The pages are inline templates, so marking their strings was mechanical while
there were ten of them and would not have stayed so (#103). This client is
translation-ready and not translated: `@angular/localize` is a dependency, one
locale ships, and no translation file exists.

**How a message is marked.** Template text takes `i18n="@@id"` and a static
attribute takes `i18n-<attribute>="@@id"`; a string built in TypeScript is
tagged `` $localize`:@@id:text ${value}:name:` `` with a named placeholder for
each interpolation. Every message carries an explicit id, never a generated
one, because a generated id is a hash of the wording and a translator's work
goes with it the first time a sentence is edited. A message that appears in two
places under one id (`@@action.tryAgain`, `@@address.line1`) must be the same
words in both, which the extractor enforces. A string built by concatenation in
a bound expression (`[label]="'New price in ' + currency"`) became a method
that returns one tagged message, because a translator cannot reorder two
fragments. Server-supplied text is not marked: a `ProblemDetails` title and
detail are shown as sent, and how the backend localises them is its question.
A message that quotes the platform on purpose ("Cancellation accepted: the
platform answered 204") is still a message and is marked as written.

**The locale has one owner: Angular's `LOCALE_ID`.** `MoneyPipe`, `DatePipe`
and the country names already read it, and `$localize` follows the same
build-time locale, so there is no second setting to drift from the first.
`angular.json` names the source locale (`en-US`, the default, now written
down). A second locale would be the build's `localize` option, which moves the
output into a folder per locale and so reaches Capacitor's `webDir` and the
Playwright server; that is a decision for the day a translation exists, as is
switching locale at runtime, which is out of scope here.

**Two gates keep it true, and neither is the whole of it.**
`@angular-eslint/template/i18n` (configured in `eslint.config.js`) fails a text
node or a static attribute with no marker, in every inline template; the
attributes it is told not to check are the ones this application carries that
are not prose (a test hook, an icon name, a slot), and the test fixtures and the
page shell `src/index.html` are off. `src/app/core/i18n-coverage.spec.ts` reads
every marker in the source, requires each to have an explicit id, and holds the
set of ids equal to the set in `src/locale/messages.xlf`, so a message added or
removed without `npx ng extract-i18n` is a red build. The extracted file is
committed for that reason, in XLIFF 1.2. It holds one unit per id, so a message
shared by two places is one unit; the extractor's own tally counts each use, and
neither is quoted here because the spec holds the set equal and a count would
only drift.

**What neither gate sees, and the third that does.** A string literal in
TypeScript that was never tagged is invisible to the lint rule, which reads
templates, and to the spec, which reads markers; and the rule does not read a
bound expression, so `[label]="'text'"` passes it.
`src/app/core/i18n-literals.spec.ts` (#314) reads those two places with the
TypeScript parser and fails on a literal that has the shape of a sentence: a
capitalised word and another word of any length in TypeScript ("Add a
product"), and inside a binding or a built string two words side by side, one
of them two letters or more, the built string read whole with each
substitution as a word (#543, #552). A template under any tag but `$localize`
is read as a literal. The shape is the allow-list for selectors,
header names, URLs, route paths and scopes, none of which holds a space, so
nothing of that kind is listed. What the shape cannot tell from a message is
skipped by position (an import specifier, a property name, a type, the value of
a property named `template` or `styles`, the argument of `new Error(…)`, test
support under `testing/`) or listed in the spec's `ALLOWED` with its reason,
and an entry that no longer matches fails the build. Only inline templates are
read, so an external `templateUrl` file is outside it. A single word and a
sentence that starts in lower case are not caught, because an enum value or a
label reads the same; those stay with review. The one place that looks
user-facing and was left alone on purpose is the native sign-in strategy's
thrown `Error` messages: they are diagnostics, and the account page shows the
mapped banner and not their text, so they are listed.

**The bundle.** The initial chunks measure 1.24 MB raw and 245.57 kB
transferred, from 1.22 MB and 239.30 kB before this work: the `$localize`
runtime and the tags, under §13's 1.3 MB warning.

---

## 18. One BFF serves web and native until a measured payload says otherwise

**The decision is the backend's ADR-453**, "One BFF serves the web and the native shell until a measured payload says
otherwise", which the owner confirmed on 2027-01-01 (#104). This section says what it means for this client, so that
the question is not asked again each time a native screen is slow.

> **Superseded on 2027-01-01 as to its standing.** This section opened as the client's own proposal, "pending the
> owner's confirmation", with a threshold "which the owner may move". ADR-453 took the position and the figures as they
> stood, and now owns both.

**The position.** There is no mobile BFF, and none is planned. The backend's
gateway chapter (backend §10.1) draws a `Mobile BFF` beside a `Web BFF`, calls
the diagram "the ceiling, not the inventory", and cites ADR-453 to say that the
second box is not a plan: what is built is one `Web.Bff`. The native shell in
§15 is the web build in a WebView, so it calls the same gateway (§11) and the
same BFF routes as the browser does, with the same claims (§3) and the same wire types. A second BFF would be a second
service to deploy, version and keep in step with the first, bought to answer a
question nobody has asked of a measurement.

**What would change the answer.** A phone wanting a different read from the web
is the only reason to split. Two candidates were named when the question was
raised (#104): smaller pages, and no thumbnails on a cellular connection. Both
concern the products list, the one read that carries many rows and images, and
either is a claim about bytes and time on a real device, so the test is a
measurement and not an opinion. The tracking detail it was to wait for (#95) has
since landed, so the precondition is met; what is missing is a device (#77).

The test is ADR-453's, and the question is opened again only where both hold:

1. On a real phone, with the network throttled to a cellular profile, the products list's 75th-percentile time to a
   rendered list is above two seconds, or its gzip transfer is above 100 kB.
2. A read made for a phone would cut the figure that was crossed by at least half.

Both halves are needed. A slow list that no smaller read would speed is a problem
for the catalogue or the network, and a BFF would fix neither. Where either half
fails, the answer is still no. Where both hold, the question is open again and
not yet answered: the list is Catalog's own read, whose `limit` already lets a
phone ask for fewer rows, so a new backend ADR decides what to build. Nothing
has been measured yet, and no gate watches these figures. Whoever runs the test
asks for gzip, since the edge offers Brotli beside it.

**Who records it.** The backend owns the architecture decision records, so a
change to the position or to either figure is an ADR there first, and this
section follows it. A case made on a screen other than the products list amends
ADR-453 before it is measured against anything.

---

## 19. The assistant is a mirror of the console's client, over `HttpClient`

**Where it comes from.** Issue #326 asked for a customer-facing assistant: a
chat that answers about the customer's own orders and products and moves
around the shop. Its design is `blueprint-admin`'s
`docs/superpowers/specs/2026-10-22-ai-assistant-design.md` (§5, §6.1, §6.4 and
§13 are the parts this client implements), and its host is the backend's BFF,
which serves the protocol at `/v1/assistant` for a signed-in customer
(`Web.Bff/Assistant/AssistantEndpoints.cs`, ADR-151,
blueprint-backend#1347), reached here through the gateway's `/bff` like every
other BFF read (§11). Whether a provider is configured, and what customer data
may reach it, are the backend's decisions; this client implements none of
them.

**What is shared, and how.** The design's §13 splits the browser client in
two. The protocol's types, the client that speaks it and the client-tool
registry are shared in shape and copied, not packaged:
`src/app/core/assistant/protocol.ts`, `assistant-client.ts` and
`client-tools.ts` are `blueprint-admin`'s files of the same names, each citing
where it came from. This copy's own changes are `readonly` on the wire fields,
as this client's types carry it; the transport seams below (the exported
`Fetch` and `STREAM_CLOSED`, and no default `fetch` or base path); the
`ConversationProblem` type the panel words; and
`AssistantConversation.abandon()`, below, with the guard that keeps a send
from writing over a conversation dropped while it was in flight. The
owner of the protocol is the backend's `Common.Assistant/Protocol/`, whose
golden JSON files pin every body and event. `src/app/core/assistant/golden/`
is a copy of them, and two checks keep the three in step. `protocol.spec.ts`
holds the types to the copy and fails on a copied file it does not read.
`e2e/assistant-drift.spec.ts` holds the copy to the backend's own files,
file for file. It needs no stack, only the backend's tree, so it runs in the
`e2e` job, which already checks the backend out (§14); no workflow changed
for it. Under CI a missing tree is a failure, not a skip; locally it reads the
nearest `blueprint-backend` above the checkout. What each client registers,
its catalogue, its panel and its words are its own, and nothing of those is
shared.

**Why `HttpClient`, and what stands in for EventSource.** The console's copy
calls `fetch` and opens an `EventSource`, because its host has no login. The
BFF's whole group requires a bearer, an EventSource cannot send one, and the
token does not go in a query string — the reason §12 gives for the order
stream. So the shared client takes both calls as parameters, and
`assistant-transport.ts` supplies them over `HttpClient`, which keeps the
auth, rate-limit and log interceptors on every request. Each request carries
`SERVICE_LIMITER`, so the BFF's own 429s open no window of the gateway's
(§10's amendment). `fetch`'s shape resolves an answer of any status as a
`Response` and rejects only a request that reached nobody, as `fetch` does.
`HttpEventSource` reads the download progress text with `sse.ts`'s framing,
hands on each named event with its id, and reconnects with `Last-Event-ID`:
after the BFF ends a stream on its lifetime it waits the stream's own `retry:`
hint, and after a failure a retry can mend — no answer, a 429, a 5xx — it
waits from one second, doubling to fifteen. A 429 is waited out for at least
its own `Retry-After`, as `mapError` reads it, because retrying into a 429 is
how a limit becomes a loop (§10). It gives up, as a browser's EventSource does
on an answer that is not a stream, on a 404 (the host no longer holds the
conversation), on a 401 or 403 (it no longer admits the caller) and on any
other 4xx, and the shared client then reads the conversation once to decide
whether to follow on or say it has ended. Only that read's 404 ends it; a read
that fails keeps the conversation and says the assistant cannot be reached,
and reopening the sheet reads again, which clears the problem once the host
answers.
The framing duplicates `core/api/order-events.ts`'s rather than moving it,
because that file reads one event name and parses its data in place, and
moving it would have been a refactor of the order stream riding on a feature.

> **Superseded on 2026-10-26 (#350).** The refactor landed on its own:
> `core/api/sse.ts` holds the one framing, `readSseFrames`, and both the
> assistant's transport and `order-events.ts` call it. The order stream keeps
> its own share — one event name, its data parsed in place — over the frames
> the reader hands on, and `order-events.spec.ts` did not change. The
> paragraph above is the claim as it stood.

*Amended (#837).* Three failures are now told as the console's copy tells
them, so the console can install the package (§21) in its place. A reload
whose read fails keeps the stored id and sets `unreachable`, where it said
nothing; opening the sheet then reads that id again, as it does after a lost
stream. A start over while a message is still opening its conversation forgets
that conversation on the host once its id arrives; `abandon()` does not,
because the host no longer admits the caller it was opened for. A Stop that
failed is `stop-failed` whether or not it reached the host, so `unreachable`
means a failed read and nothing else, and the sheet's advice to close it and
open it again is given only where that reads again.

*Amended (#1003).* Three more of this copy's differences, which the console's has to take before it installs the
package. A client tool's outcome is kept until the host has it, so one whose POST failed goes out again when a read
lists the call, and the tool does not run twice. A message sent while the stored conversation is unread reads it first,
where it opened a new one over it. `send()` answers false for a text the host refused, and the panel puts it back in
the box.

**Off is the BFF's to say, and only a signed-in customer can ask.** The
design's off switch (§9.1) is a status read that answers `enabled: false`,
and with it off the UI shows no trace of the assistant. On the BFF even the
status route requires a principal, so the read is made when a customer signs
in, and again when a different one does. Until a read says `enabled`, nothing
renders: no button, no sheet. A visitor who is not signed in therefore never
sees the assistant, which is also the only case it could serve, since every
read it makes is the signed-in customer's own.

**What the shop shows.** `features/assistant/` is the slice: the store, the
sheet and its entry point, the catalogue, the UI tools and the words. The
shell places the entry point over every tab (`tabs.page.ts`), a button above
the tab bar that opens a sheet with stops at half and whole height. The
conversation is visible while the sheet is open; closed and idle, it holds no
stream and no timer, and a turn still running keeps its stream so a UI tool
it calls is answered (design §5.1). Stop cancels a running turn on the host.
A refusal and every other unusual end are said in words, never left as an
empty reply. The protocol's codes become words in `assistant-words.ts`,
marked like every other message (§17).

**The bundle.** The slice is lazy with the shell, but the Ionic components
it uses are not: whichever of them this client uses anywhere lands in the
shared initial chunk. `ion-modal` and `ion-spinner` were there already;
`ion-textarea` and `ion-fab` were not, and with them the initial total rose
from 1.24 MB to 1.32 MB raw, past §13's warning. So the box is an
`ion-input`, one line with Enter to send, and the entry point a round
`ion-button`, both already paid for, and the initial chunks measure 1.24 MB
raw and 247.20 kB transferred, from 245.62 kB before this work. A multi-line
box is the change that would cost those kilobytes back.

**The notice.** Before the first message the sheet names the provider the
questions go to, and the box stays disabled until the customer acknowledges
it (design §10). The acknowledgement is kept in Preferences per customer,
under `assistant-notice:<subject>`, as the provider's name, so a different
provider asks again. It was kept per device until #691: a second customer on
a shared device was never told before their questions and orders went to the
provider, and the notice is told to a person, not to a device. Each change of
subject resets it and reads that customer's own.

**The conversation and the session.** The conversation's id is kept in
`sessionStorage` for the tab (design §5.5), so a reload redraws it from the
host and a new tab starts its own; a storage that refuses costs only the
redraw. A sign-out drops the conversation here without asking the host, which
no longer admits the caller it belonged to: that is `abandon()`, the one
method the console's copy does not need, because the console has no sign-out.
Each turn carries the route the customer is on as its context.

**The UI tools.** `open_product` and `open_order` take the id the BFF's read
tools return and refuse anything that is not a UUID, so a steered model
cannot build a path out of `..`. `open_cart` opens the cart and fills nothing.
`open_page` opens Products, History, Account, or Publish for a customer who
holds `catalog:write`. All four change only the view (design §6.3), and after
one changes the page the sheet steps down to half height, so the customer
sees what it opened. Their titles, descriptions and results are read by the
model and not the customer, so they stay English (design §5.4);
`i18n-literals.spec.ts` lists, with that reason, each of them whose shape it
reads as prose; the rest it does not catch, and need no entry.

**The catalogue.** Each page the assistant may explain is sent with its id,
its label, where it lives and its `help` (design §6.1). The label reuses the
page title's message id, so the two cannot differ, and `help` is a message of
its own, sent in the build's locale. Publish is listed only for a customer
who may publish. A spec holds every `where` to a route in `app.routes.ts`.

**What is left out, and what nothing tests.** The reserved
`confirmation_required` event is ignored, as the design asks until actions
are allowed, and no tool here changes anything on the platform. The Compose
stack the `e2e` job starts runs the BFF with the assistant off, its default,
so the smoke never sees the button. The panel's behaviour is covered by its
unit specs against a scripted host, and the round trip through a real
provider has not been run by anything in CI.

*Amended (#350).* The stack now turns it on: blueprint-backend PR #1487 gave
`Assistant:Provider` a keyless `scripted` value, Development only, and the
Compose stack starts the BFF with it, so the status read answers `enabled`
and every turn streams one fixed reply. `e2e/assistant.spec.ts` signs in,
acknowledges the notice, which names `scripted`, sends a message and reads
that reply, through the gateway with the bearer. A real provider's round trip
is still run by nothing in CI.

## 20. Every request has a bound, and one interceptor owns it

**The fact.** A browser or a WebView gives a request no deadline of its own, so
one that gets no answer at all waits until the operating system gives up on the
connection. The platform's deadlines do not reach that case: every backend host
answers 504 at its own (backend ADR-066: `ServiceOptions.OperationTimeout`,
under the gateway's `GatewayLimits.RequestTimeout`), and that answers a slow
service behind a gateway that can be reached. A stalled gateway, a network that
drops packets without refusing the connection, and the image upload, which goes
to the object store and past no gateway (§11), are not covered by it. Every
guard released only in a request's `next` or `error` stayed held, with nothing
on screen and nothing to retry (#697).

**What answers it.** `requestTimeoutInterceptor`
(`core/errors/request-timeout.interceptor.ts`) bounds every request
`HttpClient` sends, and no API class pipes a timeout of its own.
`REQUEST_TIMEOUT_MS` is longer than the gateway's deadline, so where the
gateway can be reached its 504 still arrives first, with the correlation id a
bound of this client's own could not give. A request that needs another bound
states it in the `REQUEST_TIMEOUT` context token.

**The bound is on silence.** It runs from the start of a request and again from
each `HttpEvent`. A request that reports no progress emits nothing between
`Sent` and its response, so for it the bound is a total one. The two streams
report progress, so each is cut only when it falls silent, and neither states a
bound of its own: the order stream writes a heartbeat
(`OrderEventStream.HeartbeatInterval`) and the BFF ends both on a lifetime
(`OrderEventStream.Lifetime`, `AssistantEndpoints.StreamLifetime`), each
shorter than the default. A backend that lengthened both past it would have its
quiet streams cut and reopened.

**The upload states its own.** `ProductImagesApi.upload` sends the whole file
before the store answers and asks for no progress, so its bound is a total one,
sized to the file at the slowest uplink it is waited out on. The largest file
the BFF signs for (`ProductImageKeys.MaxSizeBytes`) is given less time than the
signed URL lives (`ProductImageUploads.UrlLifetime`).

**It fails as a request that reached nobody fails**: an `HttpErrorResponse` of
status 0. An rxjs `TimeoutError` would have been a second shape for the same
fact. As it is, `mapError` gives it the `retry` kind, the streams reconnect as
after a dropped connection, the assistant's `fetch` shape rejects, the
rate-limit window learns nothing from it (§10), and a command keeps its id
(§4), so the user's retry is the same idempotent request. The platform may
have done the work: a bound that fires says only that no answer came. The
interceptor is listed last in `app.config.ts`, nearest the backend, because the
interceptors before it see what it ends a request with, and so a command nobody
answered reaches the client log.

**What keeps a bound of its own.** The native auth strategy's requests do not
go through `HttpClient`, so the interceptor does not reach them and they keep
the bound they had. `AssistantClient.answer()` does go through it, over the
assistant's `fetch` shape, and its own signal is shorter on purpose, so it ends
the request first. `angular-oauth2-oidc`'s discovery and token calls go through
`HttpClient` too, and are bounded with the rest. No stalled connection has been
produced on a device. The game day's `gateway-paused` scenario causes one in a
browser; it runs on `workflow_dispatch` only (`e2e/game-day/README.md`).

## 21. Core is cut into three packages, and its configuration is injected

**The fact.** A second client is built on this one, and the owner decided on
2026-12-07 that it installs this client's core rather than copying it (#808).
A package cannot hold what only this repository can resolve, and core held two
such things. One was `environment`, a module `angular.json` replaces at build
time with this deployment's hosts, which every API class, both auth
strategies, the assistant's transport and the gateway URL checks imported. The
other was the `@core/` alias each area named the others by, which is this
repository's `tsconfig.json` and nobody else's.

**The cut.** Three packages, each the files its `public-api.ts` reaches:

| Package | Entry, under `src/app/core/` | Holds |
|---|---|---|
| `@alexander-shamray/blueprint-core` | `public-api.ts` | `api/`, `commands/`, `errors/`, `log/`, `network/`, and from `config/` the environment's shape, its token and the gateway URL checks |
| `@alexander-shamray/blueprint-auth` | `auth/public-api.ts` | `auth/`, both strategies |
| `@alexander-shamray/blueprint-assistant` | `assistant/public-api.ts` | `assistant/`, but for its test support and golden files |

Auth and the assistant each use core, and core uses neither. They are separate
because their dependencies are: a client with no Capacitor shell can take core
without a plugin, and one with no assistant takes none of its protocol. One
package with three entry points was rejected, since it would declare every
plugin to every consumer. The rest of core stays the application's: `cart/`,
whose model is not settled, `catalog/`, `orders/` and `theme/`, which are this
client's own state, and `config/`'s values, service worker and shell updates.

**The sources do not move.** The application imports what it always did,
through `@core/`, from where it always was. A move to a tree of their own would
have changed every path a document, a gate or a spec names, for a layout no
consumer sees.

**`ENVIRONMENT` is the configuration** (`config/environment.token.ts`), and
`app.config.ts` provides it from the module the build replaces, so which hosts a
build carries is decided where it was (§12, *A release build's hosts are
generated, not committed*). The token has no default. A fallback host would be
a deployment the consumer did not choose, and `authInterceptor` compares a
request against this value before it attaches a bearer. `isGatewayUrl` and
`isPublicCatalogueRead` take the base as an argument, because an interceptor
can inject and a plain function cannot. A unit spec gets the token from
`vitest-setup.ts`, and one that resets the `TestBed` provides it itself.

**A packaged file imports by a path its package can follow**: a relative one
inside the package, even across two of core's areas, and the package's name
across packages. `tsconfig.json` points `@alexander-shamray/blueprint-core` at
the source entry, so in this application the name and the alias reach one
module and there is one `ENVIRONMENT`. This is the exception to the style
guide's two rows on imports (*Settled choices*), an alias across areas and a
relative path within one, which hold for every file no package carries.
`boundaries.spec.ts` follows each entry and refuses an alias, a file the
package does not hold and a sibling it does not declare; it also refuses a
packaged area's file that no entry reaches, so a new one is not left out.

**The wire types are this backend's.** A consumer whose backend adds an
endpoint declares that endpoint's types on its own side (`core/api/types.ts`
mirrors one backend, and `e2e/wire-drift.ts` holds it there).

**The build is `ng-packagr`'s own command** (`npm run build:packages`), pinned
at Angular's version because its peer range follows the compiler's major. Each
package has a manifest under `projects/` whose entry file is the one in core.
The packages are not projects in `angular.json`, because the builder that would
make them so, `@angular/build:ng-packagr`, is marked deprecated in its own
schema.

**One version, and no range written by hand.** The three are published together
at one version and auth and the assistant name core at exactly it, since they
share a token and were tested as one. A peer's range is this application's pin,
written at the build, so a consumer moves its Angular major in step and a
Dependabot bump needs no second edit. `tools/packages/` writes both and refuses
an import no peer covers.

**A person publishes.** `publish-packages.yml` runs only when started by hand,
on `main`, with the version as its input. A published version cannot be taken
back from whoever installed it, and whether a change breaks a consumer is not
something a push can say, so no merge publishes. A commit whose `ci` run on
`main` has not passed is refused. Its `build` job runs every dependency's code
with a token that can only read; its `publish` job can write packages and runs
none, and before npm reads what `build` handed it, it refuses anything but the
three tarballs at the name, version and registry asked for (#1003). A
pre-release version takes the `next` tag and any other `latest`.

**This application installs none of them**, so `npm ci` here and
`tools/lockfile-check/` still know one registry, the public one. GitHub Packages
asks for a token to install even a public package, and that is the consumer's to
supply; `projects/core/README.md`, which is published with the package, says
how. No consumer has installed one from the registry yet.

---

## 22. The flows several pages share are written once, in `core/flows/`

**The fact.** Two flows came to be written out in every page that has them,
because a feature never imports another feature (spec §3): signing in after a
401 and sending the refused command again, and a list read a cursor page at a
time. Each copy was then corrected on its own, page by page, which is why §12
holds one entry per page for what is one rule (#819).

**Three classes, each built by the page that uses it.** None is a service: the
state is one screen's, and a shared instance would carry one page's spent replay
or cursor into another.

| Class | Holds | Used by |
|---|---|---|
| `ReplayOnce` | the one replay a 401 gets, and what is shown when nothing was sent | checkout, publish and its image upload, the order page, the seller's list |
| `FormSends` | which unanswered sends of a form will have their reply read | checkout, publish |
| `PagedList` | the rows, the cursor, the generation, the restart held for a rate-limit window, and the list's states | products, orders, the seller's list |

What stays with a page is what only it knows: what it sends, what would make a
refused command no longer its own, and what follows a reply. The pages keep
their public members' names, so `ProductsPage.canLoadMore` (§1) and
`ProductsPage.reload()` (§12) are the store's own by another name. What §12
says of `ProductsPage`'s private members is `PagedList`'s now: the version
captured at construction, which it calls `constructedAtVersion`, the generation
and `load()`. Those entries are left as written. `CartPage` keeps its own
sign-in, which replays nothing, and its own generation, which guards a quote.

**Two things ask for a later page.** Ionic's infinite scroll asks from a `scroll` event alone, which a viewport taller
than the rows never sends, so such a list stopped at its first page and looked complete (#981).
`LoadUntilFullDirective` in `shared/`, on every list's `ion-infinite-scroll`, asks while the rows leave nothing to
scroll, under the same `canLoadMore`. `PagedList.loadMore()` refuses while a read is out, so the two never ask for one
cursor twice.

**The replay is spent only by a send.** `ReplayOnce` asks the page to send and
is told whether a request went out, so a page that refuses keeps its one replay
and says nothing was sent. Publish already worked so (§12, *A publish the form
refuses after the sign-in says it was not sent too*). Checkout whose quote went
while the sign-in was pending now does too, and the order page with a cancel
already out keeps the replay and leaves the line to that cancel's reply. Both
had spent the bound on a send that never happened and left "Sign in to
continue." in front of somebody signed in. The entries in §12 that say the line
is set only where the bound is spent are left as written.

**It is in no package** (§21). `ReplayOnce` and `FormSends` need `AuthService`,
which `blueprint-core` may not reach, and no second client has asked for them.

**File length is bounded, so a page does not grow back.** ESLint's `max-lines` counts code, not blanks or comments, and
`eslint.config.js` owns the number and the list of files over it: those that were when it came in, and those whose
packed layout hid their length until Prettier first formatted every `.ts` and `.html` file. A file leaves that list when
it is split, and `lint-coverage.spec.ts` fails on one that no longer needs to be there. `tsconfig.json` refuses an
unused local or parameter, which the compiler reports in every build that reads the file. What duplication was measured
at is [`duplication-baseline.md`](duplication-baseline.md)'s.

---

## 23. A quantity is in the product's unit, and an order may change until it is packed

**The fact.** A product can be sold by weight, length or volume. Catalog gives
each one a `unit`, a UN/CEFACT code, and a `quantityStep`, and what is weighed
out is rarely what was asked for. So a quantity is a decimal in the product's
unit, a quote carries the most the order may come to, and between placing and
packing the lines themselves can change, some of them only with the buyer's
agreement. The design is `blueprint-backend`'s, in its spec
`2026-12-04-measured-goods-and-order-amendment-design.md`, whose §5.6b and §5.9
are the client's part.

**The step is the product's, and the arithmetic stays on its grid.** The quote
and the order refuse a quantity that is no exact multiple of `quantityStep`.
Adding steps in binary leaves the grid at once, since 0.1 + 0.2 is not 0.3, so
`stepQuantity` counts whole steps and writes the result at the step's own
precision. It is arithmetic on a quantity, which the buyer chooses, and never on
an amount, so §9 stands. The cart line keeps its unit and step, so that the cart
can step it offline, and adding the product again refreshes both.

**A cart stored before lines had a unit is read as pieces.** Each such line was
put there by a client that sold nothing else. Refusing it, as a malformed line
is refused, would have emptied every cart on the day of the release. A line that
is wrong by now is put right when the product is next added, and until then the
quote may refuse it.

**The cart's badge counts things, not amounts.** A sum over kilograms and pieces
is a number of nothing, so `CartStore.count` takes a measured line as one.

**One pipe writes a quantity**, `shared/quantity.pipe.ts`, as one writes money.
A piece is the number alone, so an order of pieces reads as it did before there
were units. A code the client has no name for is shown as sent: a new unit on
the platform is then an odd label here and not a wrong quantity.

**"Up to" is shown only where it says something.** `authorisationAmount` is the
server's, and the client compares it with the total and computes neither. The
cart and checkout show it before payment, and the order until it is packed.
Where the two are equal, as they are for pieces, the row would only repeat the
total.

**The substitution policy is asked at checkout, and stands apart from the
address.** Its control is not in the address form, because a saved address is
filled in only while that form is untouched, and choosing a policy first would
have held it back. It is part of the command all the same: changing it counts as
an edit for the command id (§4), and a different buyer starts again at `ask`,
which is also what the platform takes a missing policy to mean.

**The order shows both quantities where they differ.** A line whose
`orderedQuantity` is its `quantity` reads as it always did. The others say what
was ordered beside what was packed, that a line was taken out, or that it was
added, which is an `orderedQuantity` of zero. A row that cannot say, being older
than the member, says nothing.

**The platform closes a proposal, not this clock.** The page shows `expiresAt`
as it was sent, and counts nothing down and disables nothing by it: a device
whose clock is fast would refuse an answer the platform would have taken. A late
answer gets the platform's own refusal, and the order is read again to show what
became of it.

**An answer is remembered until the read catches up.** The read is a projection
and lags the command, so for a moment it still shows the proposal just answered.
`ProposalReply` holds the answer by the proposal's id and the page says what was
answered in place of the buttons; the next proposal has another id and starts
unanswered. A replay after a sign-in (§22) goes only to the proposal the buyer
was looking at, since what they agreed to is that one's lines.

**The order is read again on a timer while it can still change.** A proposal
opens while the buyer does nothing and ends within minutes, and nothing else on
this page would tell them. `AMENDABLE_READ_MS` owns the interval. The timer runs
only while the order can be amended and the page is entered; it skips a hidden
page, a read already out and an open rate-limit window; and its failure raises
no banner of its own, because nobody asked for that read. A 429 is the
exception, since it opens the window every page of the bucket shares, and the
countdown shows here as it does there. The alternative was to open the order
stream here too, as Order placed does. That would have brought its reconnect
rules to a second page for a change the buyer has minutes to answer.

## 24. The packing workspace is hidden, not protected, and keeps nothing

**The fact.** Staff pack orders in this application, behind `orders:fulfil`, and
the owner's decision is that the phone they do it on is treated as tampered
with. Every route under Ordering's `/v1/packing` asks for the permission itself
and judges the claim, the order's state and the amount held. The screens are in
`docs/superpowers/specs/2026-12-14-packing-workspace-design.md`; this section is
why they are built as they are.

**Hiding is §3's, and no more than §3's.** The tab and `permissionGuard` read
the token so that nobody is shown a screen they would be refused on. What a
packer may do to an order is not worked out here at all: a disabled button saves
a round trip, and a command that should not have been offered gets the
platform's refusal, which the page shows.

**Nothing of the area outlives the session.** The pages hold orders, unsent
changes and ticked lines in memory, and `features/packing/` may not reach
storage, which `packing-privacy.spec.ts` holds it to. `PackingApi` reads with
`cache: 'no-store'`, because the browser's own HTTP cache is a store as well,
and §16 already keeps every answer out of the service worker. The saved address,
the orders and a seller's own products are read the same way (#1003), since a
customer's device is shared too. Ionic keeps a page
alive across a sign-out, so memory has to be emptied on purpose:
`currentPacker()` is the subject while the token carries the permission, and
each page drops all it has when that moves. The cost is that a reload, or a web
sign-in after a 401, loses changes not yet sent. A draft kept for convenience
would have been a customer's order on the device.

**An amendment's id belongs to its content, where §4's belongs to the form.**
The platform answers an amendment id it already holds with success and changes
nothing, so an edited amendment under the old id would be shown as saved over an
order that never changed. §4 keeps an id through an edit because a second id
there may place a second order. An amendment says what the lines should hold,
and one that did land moves the revision, which drops the draft, as below. So
`PackingDraft` mints an id on every edit and keeps it only for a retry of the
same changes. The other commands carry no id, being convergent.

**Unsent changes do not survive the order moving.** They were typed over lines
the packer could see, and over other lines they are another statement. A new
revision or a claim by somebody else drops them, and the page says so. Changes
that turn up as the proposal go without a word, because the proposal shows them.
A claim that only lapsed moved nothing and keeps them. A claim by somebody else
clears the ticks and an open Packed question too, since the ticks do not count
that packer's bag (#1003). A new revision closes the question and keeps the ticks.

**Whether the customer is asked is the platform's answer.** The client words its
button by the substitution policy and the line's bound, and sends the same
amendment either way. A 204 does not say which it was, so the order is read
again, and the page goes by that read. One command is out at a time, until that
read has ended, so that nothing is pressed over lines the last one changed.

**A 404 is an answer, not a failure.** It is the one reply for an order that is
unknown, not confirmed yet, packed or cancelled, so the page says the order is
not waiting to be packed, and stops reading.

**The area is read on a timer, on §23's terms but one.** Another packer's claim
and a customer's answer reach this client no other way. `PACKING_READ_MS` owns
the interval. A failed read does raise the banner here, unlike §23's: a packer
works from the queue as it stands, and one gone stale in silence sends them to
an order somebody else holds. No time is counted: the page shows when a claim
lapses and when a proposal expires as they were sent, for §23's reason.

---

## 25. The quote is Ordering's, asked where the address is, and a receipt is read on request

**The fact.** An order costs more than its lines: a charge for delivery, a
discount a code brings, and tax. Ordering works all of it out and answers with
the whole breakdown at `POST /v1/orders/quote`, under the same rules as the
order itself. The BFF's older quote knows only the lines and is to be retired.
The design is `blueprint-backend`'s, in its spec
`2026-12-04-order-amounts-and-receipts-design.md`, whose §5.6 and §6.5 are the
client's part. This section supersedes §8 and the BFF's place in §9. It also
replaces what other sections say of the older flow, each left as written:

| Section | Said | Now |
|---|---|---|
| §10 | The cart binds the `authenticated` window | It sends nothing, so checkout does |
| §12 | The cart asks for a quote and the handoff holds it | Checkout does both |
| §14 | The drift check reads Catalog's and Ordering's documents | Receipts' too |
| §16 | A reload drops the quote in `CheckoutHandoff` | It drops the currency there, and the page's quote |
| §22 | `CartPage` keeps a generation that guards a quote | `CheckoutQuote` keeps it, and does replay after a sign-in |
| §23 | The cart and checkout show "Up to" | Checkout alone does, before payment |

**The quote moved from the cart to checkout.** A charge can depend on the
destination, so Ordering refuses to quote without an address, and only checkout
has one. The cart therefore shows listing prices, takes the currency and hands
that over. The alternatives were to quote the cart from the saved address, which
many buyers do not have, and to keep the BFF's figure in the cart, which would
have shown one total and then a higher one a page later.

**What is lost is the name of an unpriced line.** The BFF named each product it
had no price for, and Ordering's refusal counts them. The cart says of a line
listed in another currency that it may have no price in the chosen one. That is
a hint and blocks nothing, since a product can have a price the listing did not
show.

**A quote stands for one basket, address and code.** `CheckoutQuote` drops it
when any of them changes, whichever screen changed it, and Place order needs one
that stands. The substitution policy is not priced, so changing it keeps the
quote. The buyer asks with a button: a quote on every edit would spend the
gateway's shared bucket (§10) on half-typed addresses.

**The order carries the figures the buyer saw.** `quotedTotal` and
`quotedUpperBound` go with the command, and Ordering refuses with
`order.total_changed` when either is lower than its own. Nothing was placed, so
the page takes the old figures down, asks for new ones and says that they
changed. It never places the order again by itself: agreeing to a higher price
is the buyer's to do. The command id stays, as after any refusal that is not a
validation one (§4). `DisplayError.code` exists for this, because `detail` is
prose (§5).

**Breakdown rows are read and never derived.** One component draws them for a
quote and for a placed order, from `shared/`. A discount or a tax of zero has no
row, and a free charge has one, because free delivery is worth saying. Whether
tax is inside the prices is the platform's word, and the row says which. A
charge's kind is an open code: one the client has no words for is shown as sent.

**A receipt is read when the buyer asks for it.** The order's detail says when
the newest receipt was issued, and until it does the page offers nothing, since
a deployment without fiscal receipts does not run the service at all. What
verifies a receipt also opens it, so it is fetched by a press, past the
browser's cache, held only by the order on screen and dropped with it. A receipt
issued later brings the button back and leaves the ones shown in place.
