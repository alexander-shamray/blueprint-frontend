import { DestroyRef, InjectionToken, Signal, inject } from '@angular/core';
import { App } from '@capacitor/app';
import { IonTabs, NavController, Platform } from '@ionic/angular';

/** Puts the app behind the home screen. A port, so a test runs with no device. */
export const MINIMIZE_APP = new InjectionToken<() => Promise<void>>('MINIMIZE_APP', {
  factory: () => () => App.minimizeApp(),
});

/** The tab the app opens on, and so the last one Back leaves from. */
const FIRST_TAB = '/tabs/products';

/** Under an open sheet or alert, which Ionic closes first, and over its own pop, at 0. */
const PRIORITY = 1;

/**
 * Answers Android's Back where Ionic does nothing: with no page left to pop. A pushed page that was
 * opened with nothing beneath it goes to its tab's root, as its own back arrow does, another tab's
 * root to the first tab, and the first tab leaves the app running (client-architecture.md §15).
 */
export function answerHardwareBack(tabs: Signal<IonTabs | undefined>): void {
  const nav = inject(NavController);
  const minimize = inject(MINIMIZE_APP);

  const presses = inject(Platform).backButton.subscribeWithPriority(PRIORITY, (next) => {
    const outlet = tabs()?.outlet;
    const tab = outlet?.getActiveStackId();
    if (!outlet || tab === undefined || outlet.canGoBack()) {
      next();
      return;
    }

    const root = `/tabs/${tab}`;
    const atRoot = outlet.getLastUrl(tab) === root;
    if (atRoot && root === FIRST_TAB) void minimize();
    else void nav.navigateBack(atRoot ? FIRST_TAB : root);
  });
  inject(DestroyRef).onDestroy(() => presses.unsubscribe());
}
