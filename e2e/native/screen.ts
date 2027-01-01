/**
 * The page against what Android draws on the screen with it: the system bars' icons and the keyboard.
 * `docs/client-architecture.md` §12's system bars entry and §15 say what holds and why.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { darkIcons, insets, shell } from './device.ts';

type Say = (line: string) => void;

/** Whether the page is drawn behind the system bars. Capacitor pads an older WebView clear of them. */
const behindBars = (page: Page): Promise<boolean> => page.evaluate(() => screen.height - innerHeight < 5);

/** Where the page starts on the screen, in the screen's pixels. Asked with the keyboard closed. */
const pageTop = async (page: Page): Promise<number> => ((await behindBars(page)) ? 0 : (await insets()).statusBar);

/** Each sheet chosen on a light and on a dark device, by whether the icons read on what is behind them. */
export async function barsFollowTheSheet(page: Page, say: Say): Promise<void> {
  const choose = (sheet: string): Promise<void> => page.getByTestId(`appearance-${sheet}`).click();
  // Playwright holds a page it drives on the light scheme, whatever the device is on.
  await page.emulateMedia({ colorScheme: null });
  const behind = await behindBars(page);
  say(
    behind ? 'the page is behind the bars, so its sheet decides' : 'the page is clear of the bars, so Android decides',
  );
  const before = /: (\S+)/.exec(await shell('cmd uimode night'))?.[1] ?? 'no';
  try {
    for (const device of ['light', 'dark']) {
      await shell(`cmd uimode night ${device === 'dark' ? 'yes' : 'no'}`);
      await expect
        .poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), { timeout: 15_000 })
        .toBe(device === 'dark');
      for (const sheet of ['dark', 'light']) {
        await choose(sheet);
        const onDark = (behind ? sheet : device) === 'dark';
        const wanted = onDark ? [] : ['LIGHT_STATUS_BARS', 'LIGHT_NAVIGATION_BARS'];
        const what = `${sheet} chosen on a ${device} device`;
        // The page changes at once and the bars after a call to the plugin, which one early read would miss.
        await expect(page.locator('html')).toHaveClass(
          sheet === 'dark' ? /ion-palette-dark/ : /^(?!.*ion-palette-dark)/,
        );
        await new Promise((done) => setTimeout(done, 1_000));
        await expect.poll(darkIcons, { message: what, timeout: 15_000 }).toEqual(wanted);
        say(`${what}: ${wanted.join(' ') || 'light icons'}`);
      }
    }
    await choose('system');
  } finally {
    await shell(`cmd uimode night ${before}`);
  }
}

/** Holds an element inside the height the page has, with nothing of the page over it. */
async function inReach(target: Locator, name: string): Promise<string> {
  const seen = await target.evaluate((element) => {
    const { top, bottom, left, width } = element.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, (top + bottom) / 2);
    // The document names the host for a hit on the button that Ionic keeps in an `ion-button`'s shadow tree.
    const root = element.getRootNode();
    const drawn = root instanceof ShadowRoot ? root.host : element;
    return { top, bottom, height: innerHeight, uncovered: hit !== null && drawn.contains(hit) };
  });
  expect(seen.top, `the top of ${name}`).toBeGreaterThanOrEqual(0);
  expect(seen.bottom, `the bottom of ${name}`).toBeLessThanOrEqual(seen.height);
  expect(seen.uncovered, `${name}, with nothing over it`).toBe(true);
  return `${name}: ${Math.round(seen.top)} to ${Math.round(seen.bottom)} px of ${seen.height}`;
}

/** Opens the keyboard on `field` by touch and holds it, and then `button`, above the keyboard. */
export async function keyboardLeavesRoom(page: Page, field: Locator, button: Locator, say: Say): Promise<void> {
  // An emulator can count as having a keyboard of its own, which keeps the one on the screen away.
  await shell('settings put secure show_ime_with_hard_keyboard 1');
  // Filling the form may have opened it, and the touch is placed on a page at its full height.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect
    .poll(async () => (await insets()).keyboard, { message: 'the keyboard, closed', timeout: 15_000 })
    .toBeNull();
  const top = await pageTop(page);
  const scale = await page.evaluate(() => devicePixelRatio);
  const closed = await page.evaluate(() => innerHeight);

  await field.scrollIntoViewIfNeeded();
  const box = await field.boundingBox();
  if (box === null) throw new Error('no field to touch');
  const [x, y] = [(box.x + box.width / 2) * scale, top + (box.y + box.height / 2) * scale];
  await shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  await expect(field).toBeFocused();

  // A page the keyboard lies over keeps its height, and would pass for one that left the room.
  const aboveKeyboard = async (target: Locator, name: string): Promise<string> => {
    const { keyboard } = await insets();
    if (keyboard === null) throw new Error('the keyboard is not open');
    const end = top + (await page.evaluate(() => innerHeight)) * scale;
    const gap = Math.abs(end - keyboard);
    expect(gap, 'from the end of the page to the top of the keyboard').toBeLessThanOrEqual(scale);
    return inReach(target, name);
  };
  const settled = async (target: Locator, name: string): Promise<void> => {
    await expect(async () => say(await aboveKeyboard(target, name))).toPass({ timeout: 30_000 });
  };
  await settled(field, 'the field');
  await button.scrollIntoViewIfNeeded();
  await settled(button, 'the button');
  say(`with the keyboard closed the page has ${closed} px`);
}
