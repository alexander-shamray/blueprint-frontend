import { expect, test } from '@playwright/test';
import { requireGateway, signIn } from './helpers';

test.beforeAll(async ({ request }) => {
  await requireGateway(request);
});

// The stack runs without Ordering's packing step, so an order is packed as it is
// confirmed and none ever waits. What this reaches is the gateway's route, the permission
// `demo` holds on it and the queue's own read; the work on an order is the unit suite's.
test('demo, who holds orders:fulfil, reads the packing queue', async ({ page }) => {
  await signIn(page, 'demo', 'demo');
  await page.getByRole('tab', { name: 'Packing' }).click();

  const queue = page.locator('app-packing');
  await expect(queue.getByText('Nothing to pack')).toBeVisible();
  await expect(queue.getByRole('alert')).toHaveCount(0);
});

test('nobody without orders:fulfil is shown the packing area, or let into it', async ({ page }) => {
  await signIn(page, 'browser', 'browser');
  await expect(page.getByRole('heading', { name: 'browser', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Packing' })).toHaveCount(0);

  // A full load, which ends a web session, so it is the guard that is asked here.
  for (const address of ['/tabs/packing', '/tabs/packing/0199b0c4-8b21-7c53-8e7f-4a6b8c7f3a21']) {
    await page.goto(address);
    await expect(page).toHaveURL(/denied=orders:fulfil/);
  }
});
