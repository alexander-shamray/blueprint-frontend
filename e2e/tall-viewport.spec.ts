import { expect, test } from '@playwright/test';
import type { CursorPage, ProductSummary } from '../src/app/core/api/types';
import { GATEWAY, requireGateway } from './helpers';

/**
 * Ionic asks for a later page from a `scroll` event alone, so only a browser that lays
 * the rows out shows whether a screen taller than the first page is ever filled. The
 * catalogue is stubbed, because a fresh stack holds fewer products than one page.
 */

test.beforeAll(async ({ request }) => requireGateway(request));

const PAGES = 4;
const PAGE_SIZE = 20;

function catalogue(cursor: string | null): CursorPage<ProductSummary> {
  const page = cursor === null ? 0 : Number(cursor);
  return {
    items: Array.from({ length: PAGE_SIZE }, (_, i) => ({
      productId: `p${page}-${i}`,
      name: `Product ${page}-${i}`,
      thumbnailUrl: null,
      amount: 10,
      currency: 'EUR',
      publishedAt: '2026-09-10T00:00:00Z',
      quantityAvailable: null,
      unit: 'C62',
      quantityStep: 1,
    })),
    nextCursor: page + 1 < PAGES ? String(page + 1) : null,
  };
}

for (const { height, name, pages } of [
  { height: 720, name: 'a screen the first page overflows asks for no other', pages: 1 },
  { height: 6000, name: 'a screen taller than the catalogue shows all of it and says so', pages: PAGES },
]) {
  test(name, async ({ page }) => {
    const asked: (string | null)[] = [];
    await page.route(`${GATEWAY}/api/v1/catalog/products?**`, (route) => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor');
      asked.push(cursor);
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: catalogue(cursor) });
    });
    await page.setViewportSize({ width: 1280, height });
    await page.goto('/tabs/products');

    const rows = page.locator('app-products ion-list ion-item');
    // Each page waits for the one before to be drawn, and CI's WebKit draws a screen this
    // tall in over a second a frame, so four pages can outlast the default five.
    await expect(rows).toHaveCount(pages * PAGE_SIZE, { timeout: 30_000 });
    // Long enough for a page asked for in error to have been asked for.
    await page.waitForTimeout(1_000);
    expect(asked).toEqual(Array.from({ length: pages }, (_, i) => (i === 0 ? null : String(i))));
    await expect(page.getByTestId('end-of-list')).toHaveCount(pages === PAGES ? 1 : 0);
  });
}
