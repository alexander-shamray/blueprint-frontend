import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { A11Y_WALKS, type A11yRoute } from './a11y-routes';
import { publishProduct, quoteCheckout, requireGateway, signIn, stubPackingOrder } from './helpers';

test.beforeAll(async ({ request }) => {
  await requireGateway(request);
});

/**
 * Animations that finish, awaited; the ones that repeat (a spinner) are left
 * running. Axe computes contrast from the painted colours, and Ionic fades a
 * page in over about half a second, so a scan taken mid-transition measures a
 * colour the user never sees at rest.
 */
async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

/**
 * Focus is on the title of the page the user has just reached. Axe cannot see
 * this: it reads the page at rest, not where the cursor went after a
 * navigation (#240). Retried, because Ionic focuses once the transition ends.
 */
async function expectTitleFocused(page: Page, title: string) {
  await expect(page.locator('ion-title:focus')).toHaveText(title);
}

/**
 * The address a route is reached at, with the one parameter any route takes.
 * The sign-in callback leaves `?iss=…` on the address (the app never strips
 * it), so that query is allowed; a guard's bounce carries `denied=` or
 * `signIn=`, which is not, and is the whole point of asserting the address.
 */
function addressOf(route: A11yRoute): RegExp {
  return new RegExp(`/tabs/${route.replace(':id', '[^/]+')}(\\?iss=[^#]*)?$`);
}

/** How long one page may take to come to rest with no violation. */
const SCAN_WINDOW = 15_000;

/** One test's scans, held at its end to the routes `A11Y_WALKS` gives it. */
class Walk {
  private readonly scanned = new Set<A11yRoute>();

  constructor(
    private readonly page: Page,
    private readonly colorScheme: 'light' | 'dark',
  ) {}

  /**
   * Scans the page the browser is on and names it as `route`. It asserts
   * the address first, so a guard that bounced the walk to another page
   * fails here instead of scanning that page and calling it this one.
   */
  async scan(route: A11yRoute, state: string) {
    const { page } = this;
    const name = `${route} (${state}), ${this.colorScheme}`;
    await expect(page).toHaveURL(addressOf(route));

    // Polled, not scanned once: Ionic drives some of a page's fade itself, where `settle` cannot
    // wait for it, and WebKit under Linux then measured text at 1.01:1. A violation present at
    // rest is present on every poll and fails when the window ends; one of the fade clears.
    const started = Date.now();
    let last = 'nothing, since none finished';
    try {
      await expect
        .poll(
          async () => {
            await settle(page);
            const { violations } = await new AxeBuilder({ page }).analyze();
            const serious = violations
              .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
              .map((violation) => ({
                rule: violation.id,
                impact: violation.impact,
                help: violation.help,
                targets: violation.nodes.map((node) => node.target.join(' ')),
                why: violation.nodes.map((node) => node.failureSummary),
              }));
            last = JSON.stringify(serious);
            return serious;
          },
          { message: name, timeout: SCAN_WINDOW },
        )
        .toEqual([]);
    } catch (error) {
      // The test's own timeout ends a scan too, and then this page was not slow: the walk was long.
      const held = `${((Date.now() - started) / 1000).toFixed(1)} s of its ${SCAN_WINDOW / 1000} s`;
      throw new Error(`${name}: stopped after ${held}; the last scan to finish held ${last}`, { cause: error });
    }
    this.scanned.add(route);
  }

  /** The other half of the gate: every route the walk claims was reached, and no other. */
  expectScanned(routes: readonly A11yRoute[]) {
    expect([...this.scanned].sort()).toEqual([...routes].sort());
  }
}

/** Signs in as the user who holds `catalog:write`, so the guard lets the walk reach Publish. */
async function signInAsPublisher(page: Page) {
  await signIn(page, 'demo', 'demo');
  await expect(page.getByText('catalog:write')).toBeVisible();
}

/**
 * Both palettes, because the dark one is the `.ion-palette-dark` class, which the app puts on the
 * root when the device is dark (`AppearanceStore`), so a scan in the default scheme says nothing
 * about it. Three walks in each, because every test has one budget: one walk of every route spent
 * all of it on WebKit with no page slow, and the scan it ended in took the blame.
 */
for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} palette`, () => {
    test.use({ colorScheme });

    test('every route a visitor reaches has no serious or critical violation', async ({ page }) => {
      const walk = new Walk(page, colorScheme);

      await page.goto('/tabs/products');
      await expect(page.getByRole('tab', { name: 'Products' })).toBeVisible();
      await walk.scan('products', 'signed out');
      await page.getByRole('tab', { name: 'Cart' }).click();
      await expectTitleFocused(page, 'Cart');
      await walk.scan('cart', 'empty');
      await page.getByRole('tab', { name: 'Account' }).click();
      await expectTitleFocused(page, 'Account');
      await walk.scan('account', 'signed out');

      // An address that names nothing the platform has: a stated page, not a banner.
      await page.goto('/tabs/products/00000000-0000-7000-8000-000000000000');
      await expect(page.getByText('This product is not available')).toBeVisible();
      await walk.scan('products/:id', 'not available');

      walk.expectScanned(A11Y_WALKS.signedOut);
    });

    test('every route of the catalogue and the packers has no serious or critical violation', async ({ page }) => {
      const walk = new Walk(page, colorScheme);

      await signInAsPublisher(page);
      await walk.scan('account', 'signed in');

      const name = await publishProduct(page, '12.50');
      await walk.scan('publish', 'after publishing');

      await stubPackingOrder(page);
      await page.getByRole('tab', { name: 'Packing' }).click();
      await expect(page.getByTestId('packing-row')).toBeVisible();
      await expectTitleFocused(page, 'Packing');
      await walk.scan('packing', 'with an order in it');
      await page.getByTestId('packing-row').click();
      await expect(page.getByTestId('packing-line')).toHaveCount(2);
      await expectTitleFocused(page, 'Order to pack');
      await walk.scan('packing/:id', 'held by the reader');

      await page.getByRole('tab', { name: 'Products' }).click();
      await expectTitleFocused(page, 'Products');
      await walk.scan('products', 'with a product published');
      await page.getByRole('link', { name }).click();
      await expect(page.getByTestId('product-name')).toHaveText(name);
      await expectTitleFocused(page, 'Product');
      await walk.scan('products/:id', 'a published product');

      // The product's address opened cold, as a shared link is. Last, since a full load ends the session.
      await page.goto(page.url());
      await expect(page.getByTestId('product-name')).toHaveText(name);

      walk.expectScanned(A11Y_WALKS.signedIn);
    });

    test('every route of an order has no serious or critical violation', async ({ page }) => {
      const walk = new Walk(page, colorScheme);

      await signInAsPublisher(page);
      const name = await publishProduct(page, '12.50');
      await page.getByRole('tab', { name: 'Products' }).click();
      await page.getByRole('link', { name }).click();
      await page.getByRole('button', { name: 'Add to cart' }).click();
      await expect(page.getByTestId('product-added')).toHaveText('Added 1 to the cart.');

      await page.getByRole('tab', { name: 'Cart' }).click();
      await walk.scan('cart', 'filled');

      await page.getByRole('button', { name: 'Checkout' }).click();
      await expectTitleFocused(page, 'Checkout');
      await walk.scan('cart/checkout', 'empty form');
      await quoteCheckout(page);
      await walk.scan('cart/checkout', 'quoted');
      await page.getByRole('button', { name: 'Place order' }).click();

      await expect(page.locator('app-order-placed code')).toHaveText(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      // The status chip is what the page settles on; scanning before it
      // arrives would scan the polling state, which a person sees for seconds.
      await expect(page.locator('app-order-placed').getByText('Out of stock')).toBeVisible({
        timeout: 30_000,
      });
      await expectTitleFocused(page, 'Order placed');
      await walk.scan('cart/placed/:id', 'order placed');

      await page.getByRole('link', { name: 'Track this order' }).click();
      await expect(page.locator('app-order-detail').getByTestId('timeline')).toBeVisible();
      await expectTitleFocused(page, 'Order');
      await walk.scan('orders/:id', 'a finished timeline');

      await page.getByRole('tab', { name: 'History' }).click();
      await expect(page.locator('app-orders')).toBeVisible();
      await expectTitleFocused(page, 'History');
      await walk.scan('orders', 'with an order in it');

      walk.expectScanned(A11Y_WALKS.ordering);
    });
  });
}
