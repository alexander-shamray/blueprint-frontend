import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// The area keeps nothing beyond the session (client-architecture.md §24), so no file of
// it, nor any file of ours one of them imports, may name anything that stores.
const APP = join(process.cwd(), 'src', 'app');
const FEATURE = join(APP, 'features', 'packing');
const STORES =
  /localStorage|sessionStorage|indexedDB|\bcaches\b|document\.cookie|@capacitor\/(?:preferences|filesystem)|secure-storage|persistence/i;

const named = (file: string): string => relative(APP, file).replaceAll('\\', '/');

/** The file of this application a specifier names, or null for a library's. */
function resolved(from: string, specifier: string): string | null {
  const path = specifier.startsWith('.')
    ? join(dirname(from), specifier)
    : join(APP, specifier.replace(/^@(core|shared|features)\//, '$1/'));
  return existsSync(`${path}.ts`) ? `${path}.ts` : null;
}

/** `starts` and every file they reach by import, at any depth. */
function reached(starts: readonly string[]): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(
      /(?:from|import\()\s*'([^']+)'/g,
    )) {
      const next = resolved(file, specifier);
      if (next !== null) visit(next);
    }
  };
  starts.forEach(visit);
  return [...seen];
}

const storing = (files: readonly string[]): string[] =>
  files.filter((file) => STORES.test(readFileSync(file, 'utf8'))).map(named);

const area = readdirSync(FEATURE, { recursive: true, encoding: 'utf8' })
  .filter((name) => /(?<!\.spec)\.ts$/.test(name) && !name.startsWith('testing'))
  .map((name) => join(FEATURE, name));

describe('the packing area stores nothing', () => {
  it('reaches nothing that writes to the device', () => {
    expect(storing(reached(area))).toEqual([]);
  });

  it('is looking at the area and at what it imports', () => {
    expect(reached(area).map(named)).toEqual(
      expect.arrayContaining([
        'features/packing/packing.page.ts',
        'features/packing/packing-order.page.ts',
        'core/api/packing.api.ts',
        'core/flows/paged-list.ts',
      ]),
    );
  });

  it('would find a store behind an import', () => {
    const cart = join(APP, 'core', 'cart', 'cart.store.ts');

    expect(storing(reached([cart]))).toContain('core/cart/cart.persistence.ts');
  });
});
