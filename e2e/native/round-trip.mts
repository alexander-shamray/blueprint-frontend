/**
 * Walks the debug app on an Android emulator through what `docs/client-architecture.md` §15 lists.
 * `docs/testing.md`, *The emulator round trip*, says what has to be up and how to name one step. Each
 * step makes its own preconditions, so one that fails hides no other.
 */
import { expect, type AndroidDevice, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { Compose, message, waitUntil } from '../game-day/harness.ts';
import { GATEWAY, KEYCLOAK, publishProduct, publishedId, quoteCheckout } from '../helpers.ts';
import {
  APP_ID,
  CHROME,
  adb,
  attached,
  clearLog,
  copies,
  forceStop,
  inFront,
  launch,
  logIn,
  loginPage,
  loginTabs,
  pid,
  pluginEvents,
  shell,
  skipFirstRun,
  suspend,
  type PluginEvent,
} from './device.ts';
import { watchOrderStreams } from './order-streams.ts';
import { barsFollowTheSheet, keyboardLeavesRoom } from './screen.ts';

const OUT = 'test-results/native';
/** Keycloak's issuer, the store's signed uploads and the stored images all name the host's loopback. */
const LOOPBACK_PORTS = [8080, 8333, 9000];
/** Past the life of the realm's access token, and of the skew a host allows it. */
const LOCKED_MS = 400_000;
/** The server keeps a stream open for longer than this after its first event. */
const OPEN_MS = 5_000;
/** The carrier's feed is read every 30 seconds, and the worker has only just started. */
const DELIVERED_MS = 240_000;
/** Longer than `ORDER_STREAM.maxMs`, the longest the placed page backs off while no 429 stretches it. */
const REOPEN_MS = 20_000;
/** What a step may take. Playwright puts no bound on a call into a page that has stopped answering. */
const STEP_MS = 10 * 60_000;

const compose = new Compose();
const report: string[] = [];
let device: AndroidDevice;
let page: Page;

function say(line: string): void {
  report.push(line);
  console.log(line);
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const reverse = (port: number): Promise<string> => adb('reverse', `tcp:${port}`, `tcp:${port}`);
const tab = (name: string): Promise<void> => page.getByRole('tab', { name }).click();
const account = () => page.locator('app-account');
const signInButton = () => account().getByRole('button', { name: 'Sign in', exact: true });
const signedIn = () => account().getByRole('heading', { name: 'demo', exact: true });

async function sayEvents(): Promise<readonly PluginEvent[]> {
  const events = await pluginEvents();
  for (const { at, what } of events) say(`${Math.round(at - (events[0]?.at ?? 0))} ms: ${what}`);
  return events;
}

/** A click on a page Chrome covers, which draws no frame for Playwright's own click to wait on. */
const clickCovered = (testId: string | null): Promise<void> =>
  (testId === null ? signInButton() : account().getByTestId(testId)).dispatchEvent('click');

/** Starts the app, in a new process when it was stopped, and takes its WebView. */
async function open(): Promise<void> {
  await launch();
  const webView = await device.webView({ pkg: APP_ID }, { timeout: 60_000 });
  page = await webView.page();
  page.setDefaultTimeout(30_000);
  await expect(page.getByRole('tab', { name: 'Account' })).toBeVisible({ timeout: 60_000 });
}

async function restart(): Promise<void> {
  await forceStop(APP_ID);
  await open();
}

async function signIn(): Promise<void> {
  await tab('Account');
  await signInButton().click();
  await loginPage();
  await logIn('demo', 'demo');
  await waitUntil(() => inFront(APP_ID), 60, 'the return to the app');
  await expect(signedIn()).toBeVisible({ timeout: 30_000 });
  // The page says so before the token is on the disk, and a step may stop the app next.
  await pause(3_000);
}

/** The app in front on Account, signed in as `demo`. */
async function ready(): Promise<void> {
  await Promise.all(LOOPBACK_PORTS.map(reverse));
  // A lock step that failed leaves the screen off.
  await shell('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard');
  await forceStop(CHROME);
  await restart();
  await tab('Account');
  await expect(signedIn().or(signInButton())).toBeVisible();
  // The launch redeems the stored token after the first draw.
  await expect(signedIn())
    .toBeVisible({ timeout: 10_000 })
    .catch(() => signIn());
}

async function stock(productId: string): Promise<void> {
  const form = { grant_type: 'password', client_id: 'web-app', username: 'demo', password: 'demo' };
  const granted = await fetch(`${KEYCLOAK}/realms/commerce/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams(form),
  });
  const { access_token } = (await granted.json()) as { access_token: string };
  const stocked = await fetch(`${GATEWAY}/api/v1/inventory/stock/${productId}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ onHand: 5 }),
  });
  if (!stocked.ok) throw new Error(`Inventory refused the stock: ${stocked.status}`);
}

/** Publishes a stocked product and puts it in the cart, all but the stock through the app. */
async function addToCart(): Promise<string> {
  const name = await publishProduct(page, '6.00');
  await stock(await publishedId(page));
  await tab('Products');
  await page.locator('app-products ion-item').filter({ hasText: name }).getByRole('button', { name: 'Add' }).click();
  return name;
}

async function quoteCart(): Promise<void> {
  await tab('Cart');
  await page.getByRole('button', { name: 'Checkout' }).click();
  await quoteCheckout(page);
}

async function orderCart(): Promise<void> {
  await quoteCart();
  await page.getByRole('button', { name: 'Place order' }).click();
}

/** Orders the cart and opens the order, which is confirmed and can still be cancelled. */
async function placeOrder(): Promise<void> {
  await orderCart();
  const placed = page.locator('app-order-placed');
  await expect(placed.getByText('Confirmed')).toBeVisible({ timeout: 90_000 });
  await placed.getByRole('link', { name: 'Track this order' }).click();
  await expect(page.getByRole('button', { name: 'Cancel order' })).toBeVisible();
}

/** Presses Back and waits for the page it shows. */
async function back(path: string, screen: string): Promise<void> {
  await shell('input keyevent KEYCODE_BACK');
  await expect(page).toHaveURL(new RegExp(`/tabs/${path}$`), { timeout: 15_000 });
  await expect(page.locator(screen)).toBeVisible();
}

async function cancel(): Promise<void> {
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.getByText('Cancellation accepted')).toBeVisible();
}

const steps: Record<string, () => Promise<void>> = {
  'sign-in': async () => {
    await forceStop(CHROME);
    await shell(`pm clear ${APP_ID}`);
    await open();
    const before = await pid();
    await clearLog();
    await signIn();

    expect(await pid(), 'the return started a new process').toBe(before);
    expect(await copies(), 'copies of the activity').toBe(1);
    expect(await loginTabs(), 'login pages left behind the app').toBe(0);
    await expect(account().locator('ion-chip').first()).toBeVisible();
    say(`permissions: ${(await account().locator('ion-chip').allInnerTexts()).join(', ')}`);

    const events = await sayEvents();
    const at = (what: string): number => events.find((event) => event.what === what)?.at ?? NaN;
    expect(at('SecureStorage.internalSetItem') - at('Browser.close'), 'the wait after the return').toBeLessThan(1_500);
  },

  storage: async () => {
    await ready();
    const files = (await shell(`run-as ${APP_ID} ls shared_prefs`)).split(/\s+/).filter(Boolean);
    say(`shared_prefs: ${files.join(', ')}`);
    const kept = await shell(`run-as ${APP_ID} cat ${files.map((file) => `shared_prefs/${file}`).join(' ')}`);
    expect(kept.includes('blueprint.refresh'), 'an entry for the refresh token').toBe(true);
    expect(/eyJ[\w-]{10}/.test(kept), 'a token readable in the preferences').toBe(false);
  },

  loopback: async () => {
    await ready();
    for (const port of LOOPBACK_PORTS.slice(1)) {
      const answer = await page.evaluate(
        (url) => fetch(url, { mode: 'no-cors' }).then(({ type }) => type, String),
        `http://127.0.0.1:${port}/`,
      );
      expect(answer, `port ${port} from the WebView`).toBe('opaque');
    }
  },

  order: async () => {
    await ready();
    await addToCart();
    await placeOrder();
    await cancel();
  },

  // Shipping is held until the stream has been opened again, so no delivery can end the first one.
  stream: async () => {
    await ready();
    await addToCart();
    const streams = await watchOrderStreams(page);
    await orderCart();
    await waitUntil(
      async () => [streams.opened().length > 1, `${streams.opened().length} streams opened`],
      90,
      'the stream opened again',
    );
    const [first, second] = streams.opened();
    const [drawn] = await streams.drawn();
    if (first?.endedAt == null || second === undefined || drawn === undefined) throw new Error('no stream was drawn');

    say(`first status, ${drawn.status}: ${Math.round(drawn.at - first.openedAt)} ms after the request`);
    say(`the stream ended: ${Math.round(first.endedAt - first.openedAt)} ms after the request`);
    say(`opened again: ${Math.round(second.openedAt - first.endedAt)} ms after that`);
    // A stream that failed would be opened again too, under another note.
    const placed = page.locator('app-order-placed');
    await expect(placed.getByTestId('status-note')).toHaveText('Following changes while this page is open.');
    expect(first.endedAt - drawn.at, 'the stream left open after its first status').toBeGreaterThan(OPEN_MS);

    // The first request of all, since one answered 404 and sent again is covered by its preflight.
    for (const [request, asked] of [
      [streams.requests[0], ['authorization']],
      [second, ['authorization', 'last-event-id']],
    ] as const) {
      say(`preflight: ${JSON.stringify(request?.preflight)}`);
      expect(request?.preflight?.origin, 'the origin asking').toBe('https://localhost');
      expect(request?.preflight?.status, 'the preflight').toBe(204);
      expect(request?.preflight?.asked, 'the headers asked for').toEqual(asked);
    }
    expect(second.lastEventId, 'the event the client held').not.toBeNull();

    await compose.start('shipping-worker');
    try {
      await expect(placed.getByText('Delivered')).toBeVisible({ timeout: DELIVERED_MS });
    } finally {
      await compose.stop('shipping-worker');
    }
    await pause(REOPEN_MS);
    const shown = await streams.drawn();
    for (const { at, status } of shown) say(`${Math.round(at - first.openedAt)} ms: ${status}`);
    const deliveredAt = shown.find(({ status }) => status === 'Delivered')?.at ?? NaN;
    const last = streams.requests.at(-1);
    const closing = Math.round((last?.endedAt ?? NaN) - deliveredAt);
    say(`${streams.requests.length} requests, the last ended ${closing} ms after Delivered`);
    expect(last?.openedAt, 'the last request, against the delivery').toBeLessThan(deliveredAt);
    expect(last?.endedAt, 'the end of the stream that brought the delivery').not.toBeNull();
    await streams.stop();
  },

  relaunch: async () => {
    await ready();
    const name = await addToCart();
    // Android writes the preferences behind the call, and a stop that comes first loses the cart.
    await waitUntil(
      async () => {
        const kept = await shell(`run-as ${APP_ID} cat shared_prefs/CapacitorStorage.xml || true`);
        return [kept.includes(name), 'preferences without the product'];
      },
      15,
      'the cart on the disk',
    );
    await restart();
    await tab('Cart');
    await expect(page.locator('app-cart').getByText(name)).toBeVisible();
    await tab('Account');
    await expect(signedIn()).toBeVisible({ timeout: 10_000 });
  },

  lock: async () => {
    await ready();
    await addToCart();
    await placeOrder();
    await clearLog();
    await shell('input keyevent KEYCODE_SLEEP');
    // Left to itself the emulator runs the app behind the lock, where its timer renews the token.
    // It is given time to take the loss of focus, or Android kills it for not answering that.
    await pause(15_000);
    await suspend(true);
    await pause(LOCKED_MS);
    const renewals = (await pluginEvents()).filter(({ what }) => what.startsWith('SecureStorage.'));
    expect(renewals, 'calls to secure storage while locked').toHaveLength(0);
    await suspend(false);
    await shell('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard');
    await cancel();
    const events = await sayEvents();
    expect(events.map(({ what }) => what).includes('Browser.open'), 'a login page opened').toBe(false);
  },

  // An unreachable realm at launch leaves the stored session beside Sign in, which is where a person
  // can sign out of a sign-in they have just opened.
  race: async () => {
    await ready();
    await adb('reverse', '--remove', 'tcp:8080');
    await restart();
    await tab('Account');
    await expect(account().getByTestId('forget-session')).toBeVisible({ timeout: 30_000 });
    await reverse(8080);
    await signInButton().click();
    await loginPage();

    await clearLog();
    await clickCovered('forget-session');
    await clickCovered(null);
    await waitUntil(
      async () => [(await pluginEvents()).some(({ what }) => what === 'Browser.open'), 'no second open'],
      30,
      'the second login page',
    );
    await pause(8_000);
    await sayEvents();
    await loginPage();
    await logIn('demo', 'demo');
    await waitUntil(() => inFront(APP_ID), 60, 'the return to the app');
    await expect(signedIn()).toBeVisible({ timeout: 30_000 });
  },

  dismiss: async () => {
    await ready();
    await account().getByRole('button', { name: 'Sign out' }).click();
    await signInButton().click();
    await loginPage();
    expect(await loginTabs(), 'login pages up').toBe(1);
    await clearLog();
    await shell('input keyevent KEYCODE_BACK');
    await waitUntil(() => inFront(APP_ID), 30, 'the app after the tab was dismissed');
    await pause(3_000);
    expect(await loginTabs(), 'login pages left after the dismissal').toBe(0);
    await sayEvents();
    await signIn();
  },

  bars: async () => {
    await restart();
    await tab('Account');
    await barsFollowTheSheet(page, say);
  },

  keyboard: async () => {
    await ready();
    await addToCart();
    await quoteCart();
    const field = page.getByLabel('Discount code');
    await keyboardLeavesRoom(page, field, page.getByRole('button', { name: 'Place order' }), say);
  },

  back: async () => {
    await ready();
    await addToCart();
    await tab('Cart');
    await page.getByRole('button', { name: 'Checkout' }).click();
    await expect(page.locator('app-checkout')).toBeVisible();
    await back('cart', 'app-cart');

    // The order is opened from the placed page, so History has no list beneath it.
    await placeOrder();
    await back('orders', 'app-orders');
    await back('products', 'app-products');
    await tab('Cart');
    await expect(page.locator('app-order-placed')).toBeVisible();
    await back('cart', 'app-cart');
    await back('products', 'app-products');

    const before = await pid();
    await shell('input keyevent KEYCODE_BACK');
    await waitUntil(
      async () => {
        const [stayed, activity] = await inFront(APP_ID);
        return [!stayed, activity];
      },
      30,
      'the home screen',
    );
    await launch();
    await waitUntil(() => inFront(APP_ID), 30, 'the app opened again');
    expect(await pid(), 'the app was ended, not put behind the home screen').toBe(before);
    await expect(page.locator('app-products')).toBeVisible();
  },
};

/** The log first: a device that cannot draw can often still be read. */
async function keep(name: string): Promise<void> {
  const log = await shell('logcat -d -v epoch | grep -v methodData | cut -c1-300 | tail -n 2500');
  writeFileSync(`${OUT}/${name}.log`, log);
  writeFileSync(`${OUT}/${name}.png`, await device.screenshot());
}

async function main(asked: readonly string[]): Promise<number> {
  const names = asked.length === 0 ? Object.keys(steps) : asked;
  const unknown = names.filter((name) => !(name in steps));
  if (unknown.length > 0) throw new Error(`no such step: ${unknown.join(', ')}`);

  device = await attached();
  mkdirSync(OUT, { recursive: true });
  await adb('logcat', '-G', '16M');
  await skipFirstRun();
  await Promise.all(LOOPBACK_PORTS.map(reverse));
  for (const pkg of [CHROME, 'com.google.android.webview']) {
    const version = /versionName=(\S+)/.exec(await shell(`dumpsys package ${pkg}`))?.[1];
    say(`${pkg} ${version}, API ${(await shell('getprop ro.build.version.sdk')).trim()}`);
  }

  // Held, or Shipping despatches the order before anybody can cancel it.
  await compose.stop('shipping-worker');
  let failed = 0;
  try {
    for (const name of names) {
      const started = Date.now();
      let verdict = 'PASS';
      say(`\n### ${name}`);
      try {
        const late = pause(STEP_MS).then(() => Promise.reject(new Error('the step did not end')));
        await Promise.race([steps[name]?.(), late]);
      } catch (error) {
        failed++;
        verdict = `FAIL: ${message(error)}`;
      }
      say(`${verdict} (${Math.round((Date.now() - started) / 1000)} s)`);
      await keep(name).catch((error: unknown) => say(`no evidence kept: ${message(error)}`));
    }
  } finally {
    await compose.start('shipping-worker');
    await device.close();
  }
  return failed === 0 ? 0 : 1;
}

let code = 1;
try {
  code = await main(process.argv.slice(2));
} catch (error) {
  say(`FAIL: ${message(error)}`);
}
const summary = process.env['GITHUB_STEP_SUMMARY'];
if (summary !== undefined) appendFileSync(summary, `${report.join('\n\n')}\n`);
// Said outright, since a step past its time leaves a call that would hold the process.
process.exit(code);
