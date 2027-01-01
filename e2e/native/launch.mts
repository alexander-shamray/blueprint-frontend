/**
 * Starts the installed app once on an emulator and waits for the products list, served by a stub on
 * the host, so a red run is the shell's and no backend's. `docs/testing.md`, *What no unit test
 * covers*, says what it proves; `round-trip.mts` walks the rest against a real stack.
 */
import { _android, expect, type AndroidDevice } from '@playwright/test';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { CursorPage, ProductSummary } from '../../src/app/core/api/types.ts';
import { environment } from '../../src/app/core/config/environment.android.ts';
import { message } from '../game-day/harness.ts';
import { APP_ID, clearLog, forceStop, launch, pid, shell } from './device.ts';

const OUT = 'test-results/native';
/** The origin Capacitor serves the app from, the one the gateway admits. */
const WEBVIEW_ORIGIN = 'https://localhost';
/** Playwright puts no bound on a call into a page that has stopped answering. */
const LAUNCH_MS = 5 * 60_000;

/** Named afresh, so a list left by an earlier run cannot pass for this one's. */
const product: ProductSummary = {
  productId: crypto.randomUUID(),
  name: `Stub ${Date.now()}`,
  thumbnailUrl: null,
  amount: 12.5,
  currency: 'EUR',
  publishedAt: new Date().toISOString(),
  quantityAvailable: 3,
  unit: 'C62',
  quantityStep: 1,
};
const listing: CursorPage<ProductSummary> = { items: [product], nextCursor: null };

const stub = createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', environment.gatewayBaseUrl);
  const listed = request.method === 'GET' && pathname === '/api/v1/catalog/products';
  say(`stub: ${request.method} ${request.url} ${listed ? 200 : 404}`);
  response.writeHead(listed ? 200 : 404, {
    'access-control-allow-origin': WEBVIEW_ORIGIN,
    'content-type': 'application/json',
  });
  response.end(listed ? JSON.stringify(listing) : '{}');
});

const started = Date.now();
const say = (line: string): void => console.log(`${((Date.now() - started) / 1000).toFixed(1)} s: ${line}`);

async function productsRender(device: AndroidDevice): Promise<void> {
  await forceStop(APP_ID);
  await launch();
  say('the activity started');
  const webView = await device.webView({ pkg: APP_ID }, { timeout: 90_000 });
  const page = await webView.page();
  say(`the WebView answers at ${page.url()}`);
  const row = page.locator('app-products ion-item').filter({ hasText: product.name });
  await expect(row).toBeVisible({ timeout: 90_000 });
  await expect(row.getByRole('button', { name: 'Add' })).toBeVisible();
  say('the products list rendered');
  expect(await pid(), 'the process of the app').not.toBe('');
}

/** The log first: a device that cannot draw can often still be read. */
async function keep(device: AndroidDevice): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/launch.log`, await shell('logcat -d -v epoch | cut -c1-300 | tail -n 2500'));
  writeFileSync(`${OUT}/launch.png`, await device.screenshot());
}

async function main(): Promise<void> {
  const serial = process.env['ANDROID_SERIAL'];
  const device = (await _android.devices()).find((each) => serial === undefined || each.serial() === serial);
  if (device === undefined) throw new Error(`adb lists no device${serial === undefined ? '' : ` ${serial}`}`);

  // The emulator's `10.0.2.2` is the host's loopback, so nothing beyond the host can reach the stub.
  stub.listen(Number(new URL(environment.gatewayBaseUrl).port), '127.0.0.1');
  await once(stub, 'listening');
  await clearLog();
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('the launch did not end')), LAUNCH_MS);
  });
  try {
    await Promise.race([productsRender(device), late]);
  } finally {
    await keep(device).catch((error: unknown) => say(`no evidence kept: ${message(error)}`));
  }
}

let code = 0;
try {
  await main();
  say('PASS');
} catch (error) {
  code = 1;
  say(`FAIL: ${message(error)}`);
}
// Said outright, since a launch past its time leaves a call that would hold the process.
process.exit(code);
