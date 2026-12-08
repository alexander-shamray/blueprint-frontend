import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Without `viewport-fit=cover` every `env(safe-area-inset-*)` reads zero, so
// Ionic's `--ion-safe-area-*` variables pad nothing. The page still renders, so
// no other gate would notice. What it looks like on a device is not covered
// here (client-architecture.md §15).
const html = readFileSync(join(process.cwd(), 'src', 'index.html'), 'utf8');

/** The `content` of the live viewport meta tag, whatever order its attributes are in. */
function viewport(source: string): string | undefined {
  const live = source.replace(/<!--[\s\S]*?-->/g, '');
  const tag = /<meta\b[^>]*\bname="viewport"[^>]*>/.exec(live)?.[0];
  return tag && /\bcontent="([^"]*)"/.exec(tag)?.[1];
}

describe('the viewport lets the page draw under the notch (#86)', () => {
  it('is read from a viewport tag that exists, with a width', () => {
    expect(viewport(html)).toMatch(/\bwidth=device-width\b/);
  });

  it('asks for viewport-fit=cover', () => {
    expect(viewport(html)).toMatch(/(^|,)\s*viewport-fit=cover\s*(,|$)/);
  });

  it('reads the tag and not a mention of it elsewhere', () => {
    const mention = '<!-- <meta name="viewport" content="viewport-fit=cover"> -->';
    expect(viewport(mention + '<meta name="viewport" content="width=device-width">')).not.toMatch(
      /viewport-fit/,
    );
  });
});
