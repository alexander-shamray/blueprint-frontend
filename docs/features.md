# Features

What the client does, in one page. Each line names a capability and its
owner, mostly a section of
[`client-architecture.md`](client-architecture.md) (§N below); the owner is
the authority, and this page restates no port, count or version.

## Browsing

- An anonymous catalogue is the landing tab, with stock on each listing, and a
  product's detail is a route that opens signed out (§1, §12).
- Search and sort are the server's, over a cursor listing (§12,
  `src/app/core/flows/`).
- An offline indicator, and a light or dark appearance the user chooses
  (`src/app/core/network/`, `src/app/core/theme/`).
- Every string the user reads is marked for translation (§17).

## Cart, checkout and orders

- The cart persists and belongs to the customer who adopted it (§12,
  `src/app/core/cart/`).
- Checkout runs on the BFF's quote, and the client never computes money (§8,
  §9).
- Commands are idempotent, keyed by an id the form owns, and each conflict the
  platform returns is told apart from the others (§4, §5).
- The order-placed screen, order history and an order's detail, with its
  status read as a live stream and a cancel (§7, §12,
  `src/app/features/orders/`).
- `Retry-After`, a timeout on every request, and the gateway's correlation
  id on each logged failure that carries a problem body (§10, §20).

## Identity

- Web sign-in with a short-lived token and no refresh token in the browser,
  and a native strategy for Capacitor (§2, §12, `src/app/core/auth/`).
- Permissions are claims, not roles, and the guards read them (§3).

## Selling

- A publish tab, shown only to a user holding the catalogue's write
  permission, with the seller's own products and image upload (§3, §12,
  `src/app/features/publish/`).

## Assistant

- An in-app assistant panel whose client speaks the platform's assistant
  protocol, held to golden files (§19, `src/app/features/assistant/`).

## Native and offline

- Android and iOS through Capacitor from one codebase, and one BFF for web and
  native (§15, §18). §15 also says what has not yet been tried on a device.
- A service worker that caches the app shell only (§16).

## Packages

- The screen-agnostic core is cut into npm packages for other clients, checked
  by a consumer that builds against them (§21,
  [`tools/packages/README.md`](../tools/packages/README.md)).

## Quality

- Lint, unit tests and the production build in one CI job, and a dependency
  audit, the Playwright smoke against the backend's stack and the native
  builds in jobs of their own
  (§14, [`ci.yml`](../.github/workflows/ci.yml)).
- Import boundaries are a lint failure, and a bundle budget set above the
  bundle (§13, `src/app/core/boundaries.spec.ts`).
- A release check that no placeholder host is left in a built bundle (§12,
  `tools/release-check/`).
