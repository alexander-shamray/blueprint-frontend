import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Route, Router, RouterOutlet, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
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
  return (tabs?.children ?? []).filter((route) => route.redirectTo === undefined).map((route) => route.path ?? '');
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

@Component({ selector: 'app-stand-in', imports: [RouterOutlet], template: '<router-outlet />' })
class StandInPage {}

/** The router's own tree, with every lazy page and guard replaced: only the matching is under test. */
function withStandIns(tree: readonly Route[]): Route[] {
  return tree.map(({ path, pathMatch, redirectTo, children }) =>
    redirectTo === undefined
      ? { path, component: StandInPage, ...(children && { children: withStandIns(children) }) }
      : { path, pathMatch, redirectTo },
  );
}

describe('an address no route names', () => {
  it.each(['/tabs/history', '/tabs/orders/1/lines', '/shop', '/tabs'])('lands %s on the catalogue', async (address) => {
    TestBed.configureTestingModule({ providers: [provideRouter(withStandIns(routes))] });

    await RouterTestingHarness.create(address);

    expect(TestBed.inject(Router).url).toBe('/tabs/products');
  });

  it('leaves an address a route does name alone', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter(withStandIns(routes))] });

    await RouterTestingHarness.create('/tabs/orders/1');

    expect(TestBed.inject(Router).url).toBe('/tabs/orders/1');
  });
});
