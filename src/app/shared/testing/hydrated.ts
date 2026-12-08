/**
 * For specs only. It is under `shared/` because a feature's spec may import that,
 * and may not reach a file outside its own folder by a relative path
 * (`core/boundaries.spec.ts`).
 */

/** A Stencil host element: resolves once its lazily loaded component has rendered. */
export interface StencilHost extends Element {
  componentOnReady(): Promise<unknown>;
}

/** Every `ion-*` element under `root` that is a lazy Stencil component. */
export function ionicHosts(root: Element): StencilHost[] {
  return [...root.querySelectorAll('*')].filter(
    (el): el is StencilHost => el.tagName.startsWith('ION-') && 'componentOnReady' in el,
  );
}

/**
 * Rejects with `what` named if `work` has not settled in `ms`. For a wait that
 * would otherwise run to Vitest's timeout without saying which one it was.
 */
export async function within<T>(what: string, work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not settle within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tags given up on, for this spec file only, since each file has its own modules.
 * Stencil does not retry a component that failed to load, so its tag never becomes
 * ready again, and waiting for it would cost every later test the bound.
 */
const neverReady = new Set<string>();

/**
 * Long enough for a chunk to load on a busy machine, and clearly under Vitest's
 * default timeout for a test: a bound that meets the timeout loses to it, and the
 * host is never named. Hosts are waited on together, so a call costs it once.
 */
export const HOST_WAIT_MS = 3_000;

/** Forgets which tags were given up on. For the helper's own spec only. */
export function forgetNeverReady(): void {
  neverReady.clear();
}

/**
 * Waits for every Ionic host under `root`. Connecting one starts a lazy import of
 * its chunk, and a chunk that lands after the spec file has finished races the
 * environment's teardown, which can fail a run whose tests all passed.
 */
export async function hydrated(root: Element, hostWaitMs = HOST_WAIT_MS): Promise<void> {
  const hosts = ionicHosts(root).filter((host) => !neverReady.has(host.tagName));
  await Promise.all(
    hosts.map(async (host) => {
      try {
        await within(
          `${host.tagName.toLowerCase()}.componentOnReady()`,
          host.componentOnReady(),
          hostWaitMs,
        );
      } catch (failure) {
        // Not a failure of the test: a component that failed to load has no
        // import left to race the teardown. One that is only slow is given up on
        // too and may still land late, so a spec that must not miss it asserts
        // the `hydrated` class on its hosts, as `tabs.page.spec.ts` does.
        neverReady.add(host.tagName);
        console.warn(`${(failure as Error).message}; not waited on again in this spec file`);
      }
    }),
  );
}
