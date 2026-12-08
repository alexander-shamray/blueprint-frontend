/**
 * Whether the service worker registers (client-architecture.md §16). Under
 * `ng serve` it would answer with the previous build, and in a native app it is
 * a second cache in front of the app store's update.
 */
export function serviceWorkerEnabled(devMode: boolean, nativePlatform: boolean): boolean {
  return !devMode && !nativePlatform;
}
