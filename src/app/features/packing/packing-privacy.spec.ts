import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The area keeps nothing beyond the session (client-architecture.md §24), so no file of
// it, nor the client it calls through, may reach anything that stores.
const APP = join(process.cwd(), 'src', 'app');
const FEATURE = join(APP, 'features', 'packing');
const STORES =
  /localStorage|sessionStorage|indexedDB|\bcaches\b|document\.cookie|@capacitor\/(?:preferences|filesystem)|secure-storage|persistence/i;

const files = [
  ...readdirSync(FEATURE)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => join(FEATURE, name)),
  join(APP, 'core', 'api', 'packing.api.ts'),
];

describe('the packing area stores nothing', () => {
  it('names nothing that writes to the device', () => {
    const offenders = files.filter((file) => STORES.test(readFileSync(file, 'utf8')));

    expect(offenders).toEqual([]);
  });

  it('is looking at the area, and at a pattern that finds the file that does store', () => {
    const names = files.map((file) => file.split(/[\\/]/).at(-1));
    expect(names).toEqual(
      expect.arrayContaining(['packing.page.ts', 'packing-order.page.ts', 'packing-draft.ts']),
    );

    const cart = readFileSync(join(APP, 'core', 'cart', 'cart.persistence.ts'), 'utf8');
    expect(STORES.test(cart)).toBe(true);
  });
});
