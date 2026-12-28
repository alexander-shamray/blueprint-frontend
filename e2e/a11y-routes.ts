/**
 * The tab routes each walk in `a11y.spec.ts` scans, spelled as `src/app/app.routes.ts`
 * spells them under `tabs`. A walk fails when what it scanned is not its list. Plain data
 * with no imports, so both the Playwright spec and the unit suite can read it.
 */
export const A11Y_WALKS = {
  signedOut: ['products', 'cart', 'account', 'products/:id'],
  signedIn: ['account', 'publish', 'packing', 'packing/:id', 'products', 'products/:id'],
  ordering: ['cart', 'cart/checkout', 'cart/placed/:id', 'orders/:id', 'orders'],
} as const;

export type A11yRoute = (typeof A11Y_WALKS)[keyof typeof A11Y_WALKS][number];

/**
 * Every route some walk scans. `app.routes.spec.ts` fails when this and the router
 * disagree, or the gate would stop covering the next route added.
 */
export const A11Y_ROUTES: readonly A11yRoute[] = [...new Set(Object.values(A11Y_WALKS).flat())];
