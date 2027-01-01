import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, computed, effect, inject, signal } from '@angular/core';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';

/** What the user chose: a sheet, or whichever the device is on. */
export const APPEARANCES = ['system', 'light', 'dark'] as const;
export type Appearance = (typeof APPEARANCES)[number];

/**
 * The Preferences key. On the web Preferences is localStorage under the group
 * prefix `CapacitorStorage.`, and `index.html`'s first-paint script reads it
 * from there by that full name, so the two must agree: a spec holds them to it.
 */
export const APPEARANCE_KEY = 'appearance';

/** The class on the root that Ionic's class-based dark palette is keyed on. */
export const DARK_CLASS = 'ion-palette-dark';

/**
 * What a browser colours its own chrome with on each sheet: the light one's
 * primary and the dark one's background, which are `src/theme/variables.css`'s.
 * `index.html`'s `theme-color` tags start with the same two; a spec holds them.
 */
export const THEME_COLOURS = { light: '#1c4587', dark: '#0a1a35' } as const;

/** Gives the system bars icons that read on what is behind them: the page's sheet, or the device's own theme. */
export type StyleSystemBars = (pageDark: boolean, deviceDark: boolean) => Promise<void>;

/** Null in a browser, which has no such bars. */
export const STYLE_SYSTEM_BARS = new InjectionToken<StyleSystemBars | null>('STYLE_SYSTEM_BARS', {
  factory: () => {
    if (!Capacitor.isNativePlatform()) return null;
    const pageBehind = drawsUnderSystemBars(Capacitor.getPlatform(), navigator.userAgent);
    return (pageDark, deviceDark) => {
      const dark = pageBehind ? pageDark : deviceDark;
      return SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light });
    };
  },
});

/** The first Android WebView that Capacitor does not pad clear of the bars. */
const EDGE_TO_EDGE_WEBVIEW = 140;

/** Capacitor fills the space beside an older WebView with the device's theme (client-architecture.md §12). */
export function drawsUnderSystemBars(platform: string, userAgent: string): boolean {
  if (platform !== 'android') return true;
  return Number(/\bChrome\/(\d+)/.exec(userAgent)?.[1]) >= EDGE_TO_EDGE_WEBVIEW;
}

function isAppearance(value: unknown): value is Appearance {
  return typeof value === 'string' && (APPEARANCES as readonly string[]).includes(value);
}

/**
 * The user's appearance, as Ionic's dark class, the `theme-color` tags and the
 * native shell's system bars. The device is followed here: a stylesheet's or a tag's own media query would win
 * over the choice. `index.html` repeats the rule (client-architecture.md §12).
 */
@Injectable({ providedIn: 'root' })
export class AppearanceStore {
  private readonly document = inject(DOCUMENT);
  private readonly styleSystemBars = inject(STYLE_SYSTEM_BARS);
  private readonly choiceState = signal<Appearance>('system');
  private readonly systemDarkState = signal(false);

  /** The user's choice, which is `system` until they make one. */
  readonly choice = this.choiceState.asReadonly();

  /** Whether the dark sheet is on: chosen, or the device's own while the choice is system. */
  readonly isDark = computed(
    () => this.choiceState() === 'dark' || (this.choiceState() === 'system' && this.systemDarkState()),
  );

  constructor() {
    const query = this.document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)');
    if (query) {
      this.systemDarkState.set(query.matches);
      query.addEventListener('change', (event) => this.systemDarkState.set(event.matches));
    }

    effect(() => {
      const dark = this.isDark();
      this.document.documentElement.classList.toggle(DARK_CLASS, dark);
      // Every tag, since the one the browser reads is the device's and not the choice's.
      this.document
        .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
        .forEach((tag) => (tag.content = dark ? THEME_COLOURS.dark : THEME_COLOURS.light));
      // Left as they are where the platform refuses: the page is readable either way.
      this.styleSystemBars?.(dark, this.systemDarkState()).catch(() => undefined);
    });
  }

  /**
   * Reads the stored choice, once, at start-up. A stored value that is not one
   * of the three, or no stored value, leaves `system`; a read that fails does
   * the same, because an appearance is never worth a start that does not happen.
   */
  async restore(): Promise<void> {
    try {
      const { value } = await Preferences.get({ key: APPEARANCE_KEY });
      if (isAppearance(value)) this.choiceState.set(value);
    } catch {
      // Left on system.
    }
  }

  /**
   * Applies the choice at once and keeps it. A write that fails costs the next
   * launch the choice and nothing more, so it is not allowed to fail this one.
   */
  async choose(appearance: Appearance): Promise<void> {
    this.choiceState.set(appearance);
    try {
      await Preferences.set({ key: APPEARANCE_KEY, value: appearance });
    } catch {
      // Applied for this session; the next launch starts on system.
    }
  }
}
