import { describe, expect, it } from 'vitest';
import { A11Y_ROUTES } from '../../e2e/a11y-routes';
import { routes } from './app.routes';

/**
 * What `e2e/a11y.spec.ts` has to walk. It reads only `A11Y_ROUTES`, so a route
 * added to the router and not to that list would be a page no scan sees, under
 * a green gate. A redirect renders no page to scan.
 */
function renderedTabPaths(): string[] {
  const tabs = routes.find((route) => route.path === 'tabs');
  return (tabs?.children ?? [])
    .filter((route) => route.redirectTo === undefined)
    .map((route) => route.path ?? '');
}

describe('the accessibility walk', () => {
  it('names exactly the routes the router renders under tabs', () => {
    expect([...A11Y_ROUTES].sort()).toEqual(renderedTabPaths().sort());
  });

  it('is reading a router that has pages to scan', () => {
    // The equality above holds between two empty lists too.
    expect(renderedTabPaths().length).toBeGreaterThan(0);
  });
});
