import { readFileSync } from 'node:fs';
import { TestBed } from '@angular/core/testing';
import { Preferences } from '@capacitor/preferences';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APPEARANCE_KEY,
  AppearanceStore,
  DARK_CLASS,
  STYLE_SYSTEM_BARS,
  THEME_COLOURS,
  drawsUnderSystemBars,
} from './appearance.store';

/** A stand-in for the device's colour-scheme media query that a test can flip. */
function fakeMediaQuery(initiallyDark: boolean) {
  let listener: ((event: { matches: boolean }) => void) | null = null;
  const query = {
    matches: initiallyDark,
    addEventListener: (_type: string, handler: (event: { matches: boolean }) => void) => {
      listener = handler;
    },
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => query),
  );
  return {
    flip: (dark: boolean) => {
      query.matches = dark;
      listener?.({ matches: dark });
    },
  };
}

const onRoot = () => document.documentElement.classList.contains(DARK_CLASS);

const page = new DOMParser().parseFromString(readFileSync('src/index.html', 'utf8'), 'text/html');
const themeTags = [...page.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];

/** Puts the page's own `theme-color` tags in the head, as a fresh load has them. */
function loadThemeTags(): void {
  removeThemeTags();
  document.head.append(...themeTags.map((tag) => tag.cloneNode()));
}

function removeThemeTags(): void {
  document.querySelectorAll('meta[name="theme-color"]').forEach((tag) => tag.remove());
}

/** What each tag says, the light device's first: a browser takes the one its device matches. */
const themeColours = () =>
  [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((tag) => tag.content);

const { light, dark } = THEME_COLOURS;

describe('AppearanceStore', () => {
  beforeEach(async () => {
    document.documentElement.classList.remove(DARK_CLASS);
    loadThemeTags();
    await Preferences.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.classList.remove(DARK_CLASS);
    removeThemeTags();
  });

  function start(initiallyDark = false) {
    const media = fakeMediaQuery(initiallyDark);
    const store = TestBed.inject(AppearanceStore);
    TestBed.tick();
    return { store, media };
  }

  it('starts on system, and follows the device while it is', () => {
    const { store, media } = start(false);
    expect(store.choice()).toBe('system');
    expect(onRoot()).toBe(false);

    media.flip(true);
    TestBed.tick();
    expect(onRoot()).toBe(true);

    media.flip(false);
    TestBed.tick();
    expect(onRoot()).toBe(false);
  });

  it('puts the dark sheet on from a dark device without being asked', () => {
    start(true);
    expect(onRoot()).toBe(true);
  });

  it('holds light against a dark device, because the stylesheet does not ask the media query', async () => {
    const { store } = start(true);

    await store.choose('light');
    TestBed.tick();

    expect(onRoot()).toBe(false);
  });

  it('holds dark against a light device', async () => {
    const { store } = start(false);

    await store.choose('dark');
    TestBed.tick();

    expect(onRoot()).toBe(true);
  });

  it('stops following the device once a sheet is chosen, and follows it again on system', async () => {
    const { store, media } = start(false);
    await store.choose('light');
    media.flip(true);
    TestBed.tick();
    expect(onRoot()).toBe(false);

    await store.choose('system');
    TestBed.tick();
    expect(onRoot()).toBe(true);
  });

  it('gives the browser the colour of the sheet chosen, whichever tag the device matches', async () => {
    const { store } = start(false);

    await store.choose('dark');
    TestBed.tick();
    expect(themeColours()).toEqual([dark, dark]);

    await store.choose('light');
    TestBed.tick();
    expect(themeColours()).toEqual([light, light]);
  });

  it('gives the browser the colour of the device’s sheet while the choice is system', () => {
    const { media } = start(true);
    expect(themeColours()).toEqual([dark, dark]);

    media.flip(false);
    TestBed.tick();
    expect(themeColours()).toEqual([light, light]);
  });

  describe('the system bars', () => {
    const style = vi.fn<(pageDark: boolean, deviceDark: boolean) => Promise<void>>();

    beforeEach(() => {
      style.mockReset().mockResolvedValue();
      TestBed.overrideProvider(STYLE_SYSTEM_BARS, { useValue: style });
    });

    it('are told the sheet that is on and the device’s own, whichever of the two moves', async () => {
      const { store, media } = start(false);
      expect(style.mock.calls).toEqual([[false, false]]);

      await store.choose('dark');
      TestBed.tick();
      expect(style).toHaveBeenLastCalledWith(true, false);

      media.flip(true);
      TestBed.tick();
      expect(style).toHaveBeenLastCalledWith(true, true);

      await store.choose('light');
      TestBed.tick();
      expect(style).toHaveBeenLastCalledWith(false, true);
    });

    it.each([
      ['ios', 'AppleWebKit/605.1.15', true],
      ['android', 'Version/4.0 Chrome/140.0.7339.51 Mobile', true],
      ['android', 'Version/4.0 Chrome/139.0.7258.143 Mobile', false],
      ['android', 'no version at all', false],
    ])('on %s, as %j, have the page under them: %j', (platform, userAgent, expected) => {
      expect(drawsUnderSystemBars(platform, userAgent)).toBe(expected);
    });

    it('cost the page its sheet in no case, a platform that refuses the style included', async () => {
      style.mockRejectedValue(new Error('unimplemented'));
      start(true);
      await Promise.resolve();
      expect(onRoot()).toBe(true);
    });
  });

  it('has no system bars to style in a browser', () => {
    expect(TestBed.inject(STYLE_SYSTEM_BARS)).toBeNull();
  });

  it('keeps the choice in Preferences under its key', async () => {
    const { store } = start();

    await store.choose('dark');

    expect((await Preferences.get({ key: APPEARANCE_KEY })).value).toBe('dark');
  });

  it('restores a stored choice at start-up', async () => {
    await Preferences.set({ key: APPEARANCE_KEY, value: 'dark' });
    const { store } = start(false);

    await store.restore();
    TestBed.tick();

    expect(store.choice()).toBe('dark');
    expect(onRoot()).toBe(true);
  });

  it.each([null, 'purple', '', '"dark"'])('ignores a stored value of %j', async (stored) => {
    if (stored !== null) await Preferences.set({ key: APPEARANCE_KEY, value: stored });
    const { store } = start(false);

    await store.restore();

    expect(store.choice()).toBe('system');
  });

  it('starts on system when Preferences cannot be read, rather than failing the start', async () => {
    const { store } = start(false);
    // On the web Preferences is localStorage, so a storage that refuses is how it fails.
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('unavailable');
    });

    await expect(store.restore()).resolves.toBeUndefined();
    getItem.mockRestore();

    expect(store.choice()).toBe('system');
  });

  it('applies a choice for this session even when it cannot be kept', async () => {
    const { store } = start(false);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });

    await expect(store.choose('dark')).resolves.toBeUndefined();
    setItem.mockRestore();
    TestBed.tick();

    expect(onRoot()).toBe(true);
  });
});

describe('the first-paint script in index.html', () => {
  const script = (() => {
    const inline = page.querySelector('script:not([src])')?.textContent;
    if (!inline) throw new Error('index.html carries no inline script');
    return inline;
  })();

  beforeEach(loadThemeTags);

  function runWith(stored: string | null, deviceDark: boolean): boolean {
    document.documentElement.classList.remove(DARK_CLASS);
    vi.stubGlobal('matchMedia', () => ({ matches: deviceDark }));
    if (stored === null) localStorage.removeItem('CapacitorStorage.appearance');
    else localStorage.setItem('CapacitorStorage.appearance', stored);
    new Function(script)();
    return onRoot();
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    document.documentElement.classList.remove(DARK_CLASS);
    removeThemeTags();
  });

  it('reads the key Preferences writes, so the two agree', async () => {
    await Preferences.set({ key: APPEARANCE_KEY, value: 'dark' });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));

    new Function(script)();

    expect(onRoot()).toBe(true);
  });

  it.each([
    ['dark', false, true],
    ['dark', true, true],
    ['light', true, false],
    ['light', false, false],
    [null, true, true],
    [null, false, false],
    ['purple', true, true],
    ['purple', false, false],
  ])('stored %j on a device that is dark: %j gives dark sheet %j', (stored, deviceDark, expected) => {
    expect(runWith(stored, deviceDark)).toBe(expected);
    const colour = expected ? dark : light;
    expect(themeColours()).toEqual([colour, colour]);
  });

  it('leaves the light sheet and does not throw when storage is unavailable', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });

    expect(() => new Function(script)()).not.toThrow();
    expect(onRoot()).toBe(false);
    getItem.mockRestore();
  });
});

describe('the theme colours', () => {
  const css = readFileSync('src/theme/variables.css', 'utf8');
  const first = (property: string, from: number) =>
    new RegExp(`${property}: (#[0-9a-f]{6})`, 'i').exec(css.slice(from))?.[1];

  it('are the light sheet’s primary and the dark sheet’s background', () => {
    expect(light).toBe(first('--ion-color-primary', 0));
    expect(dark).toBe(first('--ion-background-color', css.indexOf(`:root.${DARK_CLASS},`)));
  });

  it('are what the page’s own tags say, each for its device', () => {
    expect(themeTags.map((tag) => [tag.content, tag.getAttribute('media')])).toEqual([
      [light, '(prefers-color-scheme: light)'],
      [dark, '(prefers-color-scheme: dark)'],
    ]);
  });
});
