import { DOCUMENT } from '@angular/common';
import { Signal, computed, effect, inject, untracked } from '@angular/core';
import { PERMISSIONS } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';

/**
 * How often the queue and an order are read again while one is on screen: another
 * packer's claim and the customer's answer change them, and nothing here is told so
 * (`client-architecture.md` §24).
 */
export const PACKING_READ_MS = 10_000;

/**
 * Whose the area is now: the signed-in subject while the token carries the permission,
 * and null otherwise. Each page drops all it holds when this moves, since Ionic keeps a
 * page alive across a sign-out. It hides, and the platform decides.
 */
export function currentPacker(): Signal<string | null> {
  const user = inject(AuthService).user();

  return computed(() => {
    const now = user();
    return now?.permissions.includes(PERMISSIONS.ordersFulfil) ? now.subject : null;
  });
}

/**
 * Calls `changed` each time the packer is another than was last seen, and not for who it
 * is at the start: a page reads on its entry, and would read twice.
 */
export function onPackerChange(
  packer: Signal<string | null>,
  changed: (packer: string | null) => void,
): void {
  let lastSeen = untracked(packer);
  effect(() => {
    const now = packer();
    if (now === lastSeen) return;
    lastSeen = now;
    untracked(() => changed(now));
  });
}

/** Calls `read` on that interval for as long as `active` holds and the page can be seen. */
export function readWhile(active: Signal<boolean>, read: () => void): void {
  const document = inject(DOCUMENT);

  effect((onCleanup) => {
    if (!active()) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') read();
    }, PACKING_READ_MS);
    onCleanup(() => clearInterval(timer));
  });
}
