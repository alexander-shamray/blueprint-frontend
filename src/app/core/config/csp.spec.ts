import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The shell's policy admits two inline scripts by hash (client-architecture.md
// §16), and a hash that does not match its script blocks it. Without the
// appearance script a dark page flashes light; without the build's critical-CSS
// script the stylesheet is never switched on and the production app is unstyled.
const html = readFileSync(join(process.cwd(), 'src', 'index.html'), 'utf8');
const page = new DOMParser().parseFromString(html, 'text/html');
const POLICY = 'meta[http-equiv="Content-Security-Policy"]';

/**
 * What `@angular/build`'s critical-CSS inlining writes into the production
 * `index.html`, copied by hand. A version that writes another script fails
 * `tools/release-check` in the `web` job; recopy it then.
 */
const CRITICAL_CSS_SCRIPT =
  "document.querySelectorAll('link[data-beasties-media]').forEach(function(l){l.media=l.getAttribute('data-beasties-media');l.removeAttribute('data-beasties-media')})";

function hash(script: string): string {
  return `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`;
}

function policy(): string {
  return page.head.querySelector(POLICY)?.getAttribute('content') ?? '';
}

function directive(name: string): string[] {
  const found = policy()
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name);
  return found?.slice(1) ?? [];
}

describe('the web shell Content-Security-Policy (#691)', () => {
  it('is in <head>, above every script', () => {
    const [first, ...rest] = page.querySelectorAll(`${POLICY}, script`);
    expect(first.matches(`head > ${POLICY}`)).toBe(true);
    expect(rest.length).toBeGreaterThan(0);
  });

  it('admits script from this origin, inline only by hash, and never unsafe-inline or eval', () => {
    const sources = directive('script-src');
    expect(sources[0]).toBe("'self'");
    expect(sources).not.toContain("'unsafe-inline'");
    expect(sources).not.toContain("'unsafe-eval'");
    expect(sources.slice(1).every((source) => source.startsWith("'sha256-"))).toBe(true);
  });

  it("lists exactly the hash of every inline script in the source and the build's", () => {
    const inline = [...page.querySelectorAll('script:not([src])')].map((tag) => tag.textContent);
    expect(inline.length).toBeGreaterThan(0);
    const expected = [...inline, CRITICAL_CSS_SCRIPT].map(hash).sort();
    expect(directive('script-src').slice(1).sort()).toEqual(expected);
  });

  it('allows no plugins and no other base URL', () => {
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('base-uri')).toEqual(["'self'"]);
  });
});
