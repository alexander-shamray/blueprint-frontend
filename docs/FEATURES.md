# Features

What the client does, in one page. Each line names a capability and its
owner, mostly a section of
[`client-architecture.md`](client-architecture.md) (§N below); the owner is
the authority, and this page restates no port, count or version. What it is
built with is [`TECH-STACK.md`](TECH-STACK.md).

## Browsing

- An anonymous catalogue is the landing tab, and a product's detail is a route
  that opens signed out (§1, §12,
  [`products.page.ts`](../src/app/features/products/products.page.ts),
  [`product.page.ts`](../src/app/features/products/product.page.ts)).
- Search and sort are the server's, over a cursor listing (§12,
  [`src/app/core/flows/`](../src/app/core/flows/)).
- Stock is shown as the platform reports it, and an unknown level is never
  shown as none (§12, [`stock.ts`](../src/app/features/products/stock.ts)).
- A product may cost nothing, and its price of zero is shown as a price (§12).
- A product can be sold by weight, length or volume, in steps of its own unit
  (§23, [`quantity.pipe.ts`](../src/app/shared/quantity.pipe.ts)).
- A light or dark appearance, or the device's own, which the native shell's
  system bars follow (§12,
  [`src/app/core/theme/`](../src/app/core/theme/)).

## Cart and checkout

- The cart survives a restart and belongs to the customer who adopted it, so
  the next one to sign in on a shared device does not get it (§12,
  [`src/app/core/cart/`](../src/app/core/cart/)).
- An order is placed on Ordering's own quote, which shows every charge,
  discount and tax and takes a discount code; the client never computes money
  (§9, §25,
  [`checkout-quote.ts`](../src/app/features/checkout/checkout-quote.ts)).
- A total that has changed since the quote is shown and agreed to again before
  anything is placed (§25).
- For goods weighed at packing, the buyer sees the most the order may come to
  before placing it, and says whether a missing product may be replaced (§23,
  [`checkout.page.ts`](../src/app/features/checkout/checkout.page.ts)).
- A delivery address saved on the account fills in the checkout form, and can
  be changed or forgotten
  ([`saved-address.api.ts`](../src/app/core/api/saved-address.api.ts),
  [`account.page.ts`](../src/app/features/account/account.page.ts)).
- An order is placed once: a retry after a failure carries the same command
  id, which the form owns (§4,
  [`command-id.ts`](../src/app/core/commands/command-id.ts)).

## Orders

- The order-placed screen follows the status on a live stream, with no refresh
  (§7, §12, [`order-stream.ts`](../src/app/core/orders/order-stream.ts)).
- A buyer's order history, and each order's timeline, drawn only from the
  steps and times the platform reports (§7,
  [`src/app/features/orders/`](../src/app/features/orders/)).
- An order can be cancelled while the platform allows it, and the page says
  why once it no longer can (§7,
  [`order-detail.page.ts`](../src/app/features/orders/order-detail.page.ts)).
- An order shows what makes up its total, and its fiscal receipts once they are
  issued (§25,
  [`order-receipts.component.ts`](../src/app/features/orders/order-receipts.component.ts)).
- A change proposed while an order is packed is shown to the buyer with its new
  total, to accept or decline (§23,
  [`order-proposal.component.ts`](../src/app/features/orders/order-proposal.component.ts)).

## Selling

- A publish tab, shown only to a user holding the catalogue's write
  permission (§3,
  [`publish.page.ts`](../src/app/features/publish/publish.page.ts)).
- A product's image comes from a file on the web, or the camera or photo
  library in the native app, is re-encoded so that it carries no location, and
  goes straight to the object store (§11, §12,
  [`image-reencoder.ts`](../src/app/features/publish/image-reencoder.ts)).
- The seller's own list, drafts and withdrawn products included, to reprice or
  withdraw; a withdrawal asks once more, since nothing undoes it (§12,
  [`own-products.component.ts`](../src/app/features/publish/own-products.component.ts)).

## Packing

- A staff queue of orders to pack, shown only to a user holding the fulfilment
  permission; a packer claims an order, ticks its lines and marks it packed
  (§24, [`src/app/features/packing/`](../src/app/features/packing/)).
- A packer can change a quantity, take a line out, or replace or add a product,
  and the customer is asked where the platform requires it (§23, §24).
- Nothing of the area is kept on the device after the session (§24,
  [`packing-privacy.spec.ts`](../src/app/features/packing/packing-privacy.spec.ts)).

## Identity

- Web sign-in with a short-lived token and no refresh token in the browser,
  and a native strategy for Capacitor through the system browser (§2, §12,
  §15, [`src/app/core/auth/`](../src/app/core/auth/)).
- Permissions are claims, not roles, and the guards read them. A refused page
  leads to the account page, which names the permission that was missing (§3,
  [`permission.guard.ts`](../src/app/core/auth/permission.guard.ts)).

## Assistant

- A signed-in customer can ask about their own orders and products, and the
  assistant can open a product, an order, the cart or a page for them; it
  changes nothing on the platform. It appears only where the backend has it on
  (§19, [`src/app/features/assistant/`](../src/app/features/assistant/)).
- The provider the questions go to is named before the first message, and the
  box stays closed until the customer acknowledges it (§19).
- A refusal, a limit reached, a stopped answer or a lost connection is said in
  words, never left as an empty reply (§19,
  [`assistant-words.ts`](../src/app/features/assistant/assistant-words.ts)).

## When things go wrong

- Each conflict the platform returns is told apart from the others and said in
  words, with what to do about it (§5,
  [`error-mapper.ts`](../src/app/core/errors/error-mapper.ts),
  [`error-banner.component.ts`](../src/app/shared/error-banner.component.ts)).
- In the native app, an order, a cancellation, a publish or a packing command
  refused for want of a session is sent again once after the sign-in, or the
  page says it was not sent. On the web the sign-in leaves the page, so nothing
  is replayed (§22,
  [`replay-once.ts`](../src/app/core/flows/replay-once.ts)).
- A rate limit is counted down, and the pages it covers hold their requests
  until it ends (§10,
  [`rate-limit.ts`](../src/app/core/errors/rate-limit.ts)).
- A request nobody answers ends with a message rather than hanging (§20,
  [`request-timeout.interceptor.ts`](../src/app/core/errors/request-timeout.interceptor.ts)).
- A banner says the device is offline and that what is on screen was loaded
  earlier (§16,
  [`offline-banner.component.ts`](../src/app/shared/offline-banner.component.ts)).
- A list shows a skeleton while it loads and says why when it is empty
  ([`skeleton-list.component.ts`](../src/app/shared/skeleton-list.component.ts),
  [`empty-state.component.ts`](../src/app/shared/empty-state.component.ts)).
- An error shows the platform's correlation id where the answer carries one,
  and the client's log keeps it (§10,
  [`src/app/core/log/`](../src/app/core/log/)).

## Web, Android and iOS

- One codebase and one BFF for web and native, through Capacitor (§15, §18).
  Sign-in has been run on an Android emulator; no phone has run the app, and
  iOS is compiled and not launched (§14, §15).
- Android's Back pops the page, then goes to the first tab, and from there puts
  the app behind the home screen (§15,
  [`hardware-back.ts`](../src/app/tabs/hardware-back.ts)).
- The web build is installable, and its service worker caches the app shell
  and never a price or any other answer (§16,
  [`manifest.webmanifest`](../public/manifest.webmanifest)). No test installs
  it yet (§16).
- Every route is scanned for accessibility in a real browser, in both palettes
  (§14, [`a11y.spec.ts`](../e2e/a11y.spec.ts)).
- Every string the user reads is marked for translation; one language ships
  (§17).

## Packages

The screen-agnostic core is cut into npm packages for other clients, published
by hand to GitHub Packages and checked by a consumer that builds against them
(§21, [`tools/packages/README.md`](../tools/packages/README.md)):

- [`@alexander-shamray/blueprint-core`](../projects/core/README.md): the
  gateway's typed clients, and what every request to it passes through.
- [`@alexander-shamray/blueprint-auth`](../projects/auth/README.md): sign-in
  for web and native behind one service.
- [`@alexander-shamray/blueprint-assistant`](../projects/assistant/README.md):
  the assistant's protocol, client and transport, with no panel.

## Quality

- Lint, unit tests and the production build in one CI job, and a dependency
  audit, the Playwright suites against the backend's stack and the native
  builds in jobs of their own
  (§14, [`ci.yml`](../.github/workflows/ci.yml)).
- Import boundaries are a lint failure, and a bundle budget set above the
  bundle (§13, [`boundaries.spec.ts`](../src/app/core/boundaries.spec.ts)).
- A release check that no placeholder host is left in a built bundle (§12,
  [`tools/release-check/`](../tools/release-check/README.md)).
