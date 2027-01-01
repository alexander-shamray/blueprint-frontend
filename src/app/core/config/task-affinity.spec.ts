import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Android builds and runs the same without the attribute, so no other gate
// would notice it gone. What it does to the sign-in is the emulator walk's.
const manifest = readFileSync(join(process.cwd(), 'android/app/src/main/AndroidManifest.xml'), 'utf8');

/** The affinities the manifest's elements of one name set; null where one sets none. */
function affinities(source: string, element: string): (string | null)[] {
  const parsed = new DOMParser().parseFromString(source, 'text/xml');
  return [...parsed.getElementsByTagName(element)].map((found) => found.getAttribute('android:taskAffinity'));
}

describe("the Android application's task affinity (#1047)", () => {
  it('is empty on the application, which every merged activity inherits', () => {
    expect(affinities(manifest, 'application')).toEqual(['']);
  });

  it('is set again by no activity', () => {
    const own = affinities(manifest, 'activity');
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((affinity) => affinity === null)).toBe(true);
  });
});
