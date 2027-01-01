import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { A11Y_ROUTES, type A11yRoute } from '../a11y-routes';
import { StubbedPlatform } from './stub';

const openTab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

async function fillCart(page: Page): Promise<void> {
  await openTab(page, 'Products');
  // The vase is out of stock, so its Add is disabled and these are the other two.
  const add = page.locator('app-products').getByRole('button', { name: 'Add', exact: true, disabled: false });
  await expect(add).toHaveCount(2);
  await add.nth(0).click();
  await add.nth(1).click();
  await openTab(page, 'Cart');
  await expect(page.locator('app-cart ion-item-sliding')).toHaveCount(2);
}

async function quoteOrder(page: Page): Promise<void> {
  await fillCart(page);
  await page.getByRole('button', { name: 'Checkout' }).click();
  await expect(page.getByLabel('Line 1')).toHaveValue('1 Example Street');
  await page.getByRole('button', { name: 'Get quote' }).click();
  await expect(page.getByTestId('order-total')).toBeVisible();
}

/**
 * How each page is reached and what says it is drawn, in the state that shows the most of it.
 * Keyed by the accessibility walk's routes, which the unit suite holds to the router's: a route
 * added there does not compile until it is here.
 */
const PAGES: Readonly<Record<A11yRoute, (page: Page) => Promise<void>>> = {
  products: async (page) => {
    await openTab(page, 'Products');
    await expect(page.getByTestId('end-of-list')).toBeVisible();
  },
  'products/:id': async (page) => {
    await openTab(page, 'Products');
    await page.getByRole('link', { name: 'Desk lamp' }).click();
    await expect(page.getByTestId('product-name')).toBeVisible();
  },
  cart: fillCart,
  'cart/checkout': quoteOrder,
  'cart/placed/:id': async (page) => {
    await quoteOrder(page);
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.locator('app-order-placed').getByText('Confirmed', { exact: true })).toBeVisible();
  },
  orders: async (page) => {
    await openTab(page, 'History');
    await expect(page.getByTestId('order-row')).toHaveCount(3);
  },
  'orders/:id': async (page) => {
    await openTab(page, 'History');
    await page.getByTestId('order-row').nth(1).click();
    await page.getByRole('button', { name: 'Show receipts' }).click();
    await expect(page.getByTestId('receipt')).toBeVisible();
  },
  publish: async (page) => {
    await openTab(page, 'Publish');
    await expect(page.getByTestId('end-of-own-list')).toBeVisible();
  },
  packing: async (page) => {
    await openTab(page, 'Packing');
    await expect(page.getByTestId('packing-row')).toHaveCount(2);
  },
  'packing/:id': async (page) => {
    await openTab(page, 'Packing');
    await page.getByTestId('packing-row').first().click();
    await expect(page.getByTestId('packing-line')).toHaveCount(2);
  },
  account: async (page) => {
    await openTab(page, 'Account');
    await expect(page.getByTestId('saved-address')).toBeVisible();
  },
};

const imageOf = (route: A11yRoute): string => `${route.replaceAll('/', '-').replace(':', '')}.png`;

/**
 * Grows the viewport until the page's content needs no scrolling, since what is below the fold
 * is in no screenshot, and takes the pointer off whatever it last pressed.
 */
async function showWhole(page: Page): Promise<void> {
  const content = page.locator('ion-router-outlet > .ion-page:not(.ion-page-hidden) ion-content');
  await expect(content).toHaveCount(1);
  const hidden = await content.evaluate(async (element) => {
    const scroller = await (element as HTMLElement & { getScrollElement(): Promise<HTMLElement> }).getScrollElement();
    return scroller.scrollHeight - scroller.clientHeight;
  });
  const size = page.viewportSize();
  if (size === null) throw new Error('The project sets no viewport.');
  await page.setViewportSize({ width: size.width, height: size.height + hidden });
  await page.mouse.move(0, 0);
  // Ionic fades a press's ripple on a timer, which no animation setting reaches, and while it is
  // there the text around it is drawn on a layer of its own, on slightly other pixels.
  await expect(page.locator('.ripple-effect')).toHaveCount(0);
}

for (const route of A11Y_ROUTES) {
  test(`${route} looks as its baseline does`, async ({ page }) => {
    const platform = new StubbedPlatform(page);
    await platform.install();
    await platform.signIn();
    await PAGES[route](page);
    await showWhole(page);

    await expect(page).toHaveScreenshot(imageOf(route));
    expect(platform.unanswered, 'requests the stub has no answer for').toEqual([]);
  });
}

test('every committed baseline is of a page that is still drawn', () => {
  const { config, project } = test.info();
  test.skip(config.updateSnapshots !== 'none', 'The images are being written.');
  const committed = readdirSync(join(__dirname, 'baselines', project.name));
  expect(committed.sort()).toEqual(A11Y_ROUTES.map(imageOf).sort());
});
