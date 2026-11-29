import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #691, `docs/client-architecture.md` §16: the web shell's Content-Security-Policy
 * admits script from this origin and two inline scripts by hash. A hash that no
 * longer matches its script blocks it with no error any other gate would see:
 * the appearance script's dark sheet flashes light, and the build's critical-CSS
 * script never switches the stylesheet on, so the production app is unstyled.
 */
const html = readFileSync(join(process.cwd(), 'src', 'index.html'), 'utf8');
const live = html.replace(/<!--[\s\S]*?-->/g, '');

/**
 * The script `@angular/build`'s critical-CSS inlining (Beasties) writes into the
 * production `index.html`, copied by hand from a build. Nothing compares this
 * copy with `dist/`: an `@angular/build` that writes another one ships an
 * unstyled production shell with every gate green, so recopy it on a bump.
 */
const CRITICAL_CSS_SCRIPT =
  "document.querySelectorAll('link[data-beasties-media]').forEach(function(l){l.media=l.getAttribute('data-beasties-media');l.removeAttribute('data-beasties-media')})";

function hash(script: string): string {
  return `'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`;
}

function policy(): string {
  const meta = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(live);
  return meta?.[1] ?? '';
}

function directive(name: string): string[] {
  const found = policy()
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name);
  return found?.slice(1) ?? [];
}

describe('the web shell Content-Security-Policy (#691)', () => {
  it('is the first thing in <head> after the charset', () => {
    const head = live.slice(live.indexOf('<head>'));
    const firstScript = head.indexOf('<script');
    const meta = head.indexOf('http-equiv="Content-Security-Policy"');
    expect(meta).toBeGreaterThan(-1);
    expect(meta).toBeLessThan(firstScript);
  });

  it('admits script from this origin, inline only by hash, and never unsafe-inline or eval', () => {
    const sources = directive('script-src');
    expect(sources[0]).toBe("'self'");
    expect(sources).not.toContain("'unsafe-inline'");
    expect(sources).not.toContain("'unsafe-eval'");
    expect(sources.slice(1).every((source) => source.startsWith("'sha256-"))).toBe(true);
  });

  it("lists exactly the hash of every inline script in the source and the build's", () => {
    const inline = [...live.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    expect(inline.length).toBeGreaterThan(0);
    const expected = [...inline, CRITICAL_CSS_SCRIPT].map(hash).sort();
    expect(directive('script-src').slice(1).sort()).toEqual(expected);
  });

  it('allows no plugins and no other base URL', () => {
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('base-uri')).toEqual(["'self'"]);
  });
});
