# Features

What this client does for the people who use it, area by area, with a link to
where each piece lives. `blueprint-frontend` is the reference client for
[`blueprint-backend`](https://github.com/alexander-shamray/blueprint-backend):
a shop that runs on the web, Android and iOS against the platform's gateway.
Every behaviour below starts from a fact the backend decided, and
[`docs/client-architecture.md`](client-architecture.md) cites both ends of
each one. The technical profile is [`TECH-STACK.md`](TECH-STACK.md).

## Browsing the catalogue

Each screen is one feature slice under [`src/app/features/`](../src/app/features/),
lazily loaded from [`src/app/app.routes.ts`](../src/app/app.routes.ts) inside the
tab shell in [`src/app/tabs/`](../src/app/tabs/).

- **Anonymous catalogue as the landing tab.** Products lists what the platform
  publishes before anyone signs in, because the listing is anonymous at the
  gateway ([`products.page.ts`](../src/app/features/products/products.page.ts);
  `client-architecture.md` §1).
- **Search and sort.** A shopper searches product names and sorts the
  listing, answered by the catalogue service a page at a time
  (`client-architecture.md` §12, *Search and sort are the server's*).
- **Stock shown as the server states it.** The listing carries stock, and an
  unknown figure is never shown as none
  ([`stock.ts`](../src/app/features/products/stock.ts)).
- **A free product is a product.** A price of zero is shown as a price, not
  hidden as missing (`client-architecture.md` §12, *A product may cost
  nothing*).
- **Product detail at its own address.** A link to one product opens it,
  signed out, and an id the backend could not route is refused before any
  request ([`product.page.ts`](../src/app/features/products/product.page.ts)).

## Buying

- **Cart that belongs to its customer.** The basket survives a restart and is
  tied to the customer who adopted it, so a shared device never shows the last
  customer's cart ([`cart.page.ts`](../src/app/features/cart/cart.page.ts),
  [`src/app/core/cart/`](../src/app/core/cart/)).
- **Checkout against the server's quote.** The buyer sees the total the BFF
  quoted, in the quote's currency, and the client never computes money; the
  checkout cannot be opened without a quote
  ([`checkout.page.ts`](../src/app/features/checkout/checkout.page.ts),
  [`quote.guard.ts`](../src/app/core/cart/quote.guard.ts);
  `client-architecture.md` §9).
- **Orders that are placed once.** A retry after a failure sends the same
  order rather than a second one, so a flaky network cannot place it twice
  ([`src/app/core/commands/`](../src/app/core/commands/);
  `client-architecture.md` §4).
- **Live order status.** After placing an order, the confirmation page
  follows its status as the platform moves it, without a refresh
  ([`order-placed.page.ts`](../src/app/features/order-placed/order-placed.page.ts),
  [`order-stream.ts`](../src/app/core/orders/order-stream.ts)).
- **Order history, timeline and cancellation.** A signed-in buyer's own
  orders, each with a timeline of the steps the platform reports and a cancel
  action, with no step or date invented by the client
  ([`src/app/features/orders/`](../src/app/features/orders/);
  `client-architecture.md` §7).

## Selling

- **Publishing a product.** A seller with the publishing permission creates
  a product with a price and an image, taken from the device's camera or
  files and uploaded straight to the object store
  ([`publish.page.ts`](../src/app/features/publish/publish.page.ts),
  [`image-source.ts`](../src/app/features/publish/image-source.ts);
  `client-architecture.md` §11).
- **Managing own products.** The seller's own list, withdrawn products
  included, to reprice or withdraw, with a confirmation before a withdrawal
  that nothing undoes
  ([`own-products.component.ts`](../src/app/features/publish/own-products.component.ts)).

## Account and identity

- **Sign-in on web and native.** The platform's Keycloak realm, through a
  code flow with silent renewal in the browser and the system browser on a
  phone ([`src/app/core/auth/`](../src/app/core/auth/);
  `client-architecture.md` §2 and §15).
- **Permissions the user can see.** A tab is hidden for a user who lacks its
  permission, a direct navigation is refused, and the account page names the
  permission that was missing
  ([`permission.guard.ts`](../src/app/core/auth/permission.guard.ts),
  [`account.page.ts`](../src/app/features/account/account.page.ts);
  `client-architecture.md` §3).
- **Saved delivery address.** A customer keeps an address on the account and
  reuses it at checkout
  ([`saved-address.api.ts`](../src/app/core/api/saved-address.api.ts),
  [`src/app/shared/address/`](../src/app/shared/address/)).
- **Light and dark appearance.** The user chooses the appearance or follows
  the device ([`appearance.store.ts`](../src/app/core/theme/appearance.store.ts);
  `client-architecture.md` §12, *The app has a palette*).

## Shopping assistant

- **A chat about the customer's own shop.** A signed-in customer asks about
  their orders and products, and the assistant can move around the shop on
  their behalf through client tools
  ([`src/app/features/assistant/`](../src/app/features/assistant/);
  `client-architecture.md` §19).
- **Refusals said in words.** A refusal, a limit or an interrupted answer is
  stated in the panel rather than left as a silent stop
  ([`assistant-panel.component.ts`](../src/app/features/assistant/assistant-panel.component.ts)).

## When things go wrong

- **Errors that say what happened.** Each conflict the platform can answer is
  told apart and explained, and a refused request says whether it was sent
  ([`error-mapper.ts`](../src/app/core/errors/error-mapper.ts),
  [`not-sent-error.ts`](../src/app/shared/not-sent-error.ts);
  `client-architecture.md` §5).
- **Sign in and carry on, on a phone.** In the native app, a command refused
  for an expired session is sent again, once, after the user signs back in;
  on the web the sign-in is a redirect the page does not survive
  ([`replay-once.ts`](../src/app/core/flows/replay-once.ts);
  `client-architecture.md` §22).
- **Rate limits and timeouts handled.** A rate-limited action waits for the
  window the server named, and a request that gets no answer ends with a
  message rather than hanging (`client-architecture.md` §10 and §20).
- **Offline awareness.** The app says when it is offline, and the installed
  web build keeps its shell available while never showing a cached price
  ([`offline-banner.component.ts`](../src/app/shared/offline-banner.component.ts),
  [`service-worker.ts`](../src/app/core/config/service-worker.ts);
  `client-architecture.md` §16).
- **Loading and empty states.** Skeleton lists while data loads and an empty
  state that says why nothing is there ([`src/app/shared/`](../src/app/shared/)).

## Platforms

- **Installable web application.** A web manifest and a service worker make
  the web build installable ([`public/manifest.webmanifest`](../public/manifest.webmanifest)).
- **Android and iOS applications.** The same client ships as native apps
  through Capacitor, with a deep link that returns sign-in to the app
  ([`android/`](../android/), [`ios/`](../ios/),
  [`capacitor.config.ts`](../capacitor.config.ts); [`README.md`](../README.md),
  *The native builds*).
- **Accessible and translation-ready.** Routes are scanned for accessibility
  in a real browser, and every user-facing string is marked for translation
  ([`e2e/a11y.spec.ts`](../e2e/a11y.spec.ts); `client-architecture.md` §17).

## For other clients: published packages

`src/app/core/` is cut into npm packages a second client installs rather than
copies; [`projects/`](../projects/) holds each consumer README, and
`client-architecture.md` §21 owns the cut.

- **`@alexander-shamray/blueprint-core`.** The typed gateway clients and the
  request pipeline every call passes through
  ([`projects/core/`](../projects/core/)).
- **`@alexander-shamray/blueprint-auth`.** Sign-in behind one `AuthService`
  for web and native ([`projects/auth/`](../projects/auth/)).
- **`@alexander-shamray/blueprint-assistant`.** The assistant's protocol,
  client and transport, with no panel
  ([`projects/assistant/`](../projects/assistant/)).
