import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CursorPage } from '@core/api/types';
import { DisplayError } from '@core/errors/error-mapper';
import { PagedList, PagedListSource } from './paged-list';

function failure(status: number): HttpErrorResponse {
  return new HttpErrorResponse({ status });
}

describe('PagedList', () => {
  const blocked = signal(false);
  const version = signal(0);
  let reads: { readonly cursor: string | null; readonly reply: Subject<CursorPage<string>> }[];

  beforeEach(() => {
    blocked.set(false);
    version.set(0);
    reads = [];
  });

  function build(overrides: Partial<PagedListSource<string>> = {}): PagedList<string> {
    return TestBed.runInInjectionContext(
      () =>
        new PagedList<string>({
          fetch: (cursor) => {
            const reply = new Subject<CursorPage<string>>();
            reads.push({ cursor, reply });
            return reply;
          },
          rateLimit: { blocked, remaining: signal(0), refusal: signal<DisplayError | null>(null) },
          ...overrides,
        }),
    );
  }

  const land = (n: number, items: string[], nextCursor: string | null): void =>
    reads[n].reply.next({ items, nextCursor });

  /** A list whose first page is on screen, with a second to come. */
  function loaded(overrides: Partial<PagedListSource<string>> = {}): PagedList<string> {
    const list = build(overrides);
    list.restart();
    land(0, ['a'], 'c1');
    return list;
  }

  it('reads nothing until it is asked to', () => {
    const list = build();
    TestBed.tick();

    expect(reads).toEqual([]);
    expect(list.loading()).toBe(false);
    expect(list.isEmpty()).toBe(false);
  });

  it('shows a skeleton for the first page only, then appends each page under its cursor', () => {
    const list = build();
    list.restart();
    expect(reads[0].cursor).toBeNull();
    expect(list.showSkeleton()).toBe(true);

    land(0, ['a'], 'c1');
    expect(list.showSkeleton()).toBe(false);
    expect(list.canLoadMore()).toBe(true);

    list.loadMore();
    expect(reads[1].cursor).toBe('c1');
    expect(list.showSkeleton()).toBe(false);
    // Ionic holds its own scroll: disabling it here would lose its `complete()`.
    expect(list.canLoadMore()).toBe(true);

    land(1, ['b'], null);
    expect(list.items()).toEqual(['a', 'b']);
    expect(list.reachedEnd()).toBe(true);
    expect(list.canLoadMore()).toBe(false);
  });

  it('is empty only once the platform has said there is nothing', () => {
    const list = build();
    list.restart();
    expect(list.isEmpty()).toBe(false);

    land(0, [], null);

    expect(list.isEmpty()).toBe(true);
    expect(list.reachedEnd()).toBe(false);
  });

  it('keeps the rows through a restart, and replaces them with its first page', () => {
    const list = loaded();

    list.restart();
    expect(reads[1].cursor).toBeNull();
    expect(list.items()).toEqual(['a']);
    expect(list.canLoadMore()).toBe(false);

    land(1, ['z'], 'c2');
    expect(list.items()).toEqual(['z']);
    expect(list.canLoadMore()).toBe(true);
  });

  it('asks for a page once when both askers want it, and tells the second its read is over', () => {
    const list = loaded();
    const complete = vi.fn();
    list.loadMore();
    list.loadMore({ target: { complete } });

    expect(reads).toHaveLength(2);
    expect(complete).toHaveBeenCalledOnce();
  });

  it('drops a page a restart overtook, but still tells its scroll it is over', () => {
    const list = loaded();
    const complete = vi.fn();
    list.loadMore({ target: { complete } });

    list.restart();
    land(1, ['late'], 'stale');

    expect(complete).toHaveBeenCalledOnce();
    expect(list.items()).toEqual(['a']);
    expect(list.loading()).toBe(true);

    land(2, ['z'], 'c2');
    list.loadMore();
    expect(reads[3].cursor).toBe('c2');
  });

  it('drops a failure a restart overtook, and still tells its scroll it is over', () => {
    const list = loaded();
    const complete = vi.fn();
    list.loadMore({ target: { complete } });

    list.restart();
    reads[1].reply.error(failure(503));

    expect(complete).toHaveBeenCalledOnce();
    expect(list.error()).toBeNull();
    expect(list.loading()).toBe(true);
  });

  it('stops on a failure without calling it the end, and resumes at the page that failed', () => {
    const list = loaded();
    list.loadMore();
    reads[1].reply.error(failure(503));

    expect(list.error()?.kind).toBe('unavailable');
    expect(list.hasMore()).toBe(true);
    expect(list.canLoadMore()).toBe(false);

    list.retry();
    expect(reads[2].cursor).toBe('c1');
    land(2, ['b'], null);

    expect(list.error()).toBeNull();
    expect(list.items()).toEqual(['a', 'b']);
  });

  it('applies a page once when Try again is tapped twice', () => {
    const list = loaded();
    list.loadMore();
    reads[1].reply.error(failure(503));

    list.retry();
    list.retry();
    land(2, ['b'], null);
    land(3, ['b'], null);

    expect(list.items()).toEqual(['a', 'b']);
  });

  it('keeps the rows when a restart fails, and Try again still replaces them', () => {
    const list = loaded();
    list.restart();
    reads[1].reply.error(failure(503));
    expect(list.items()).toEqual(['a']);

    list.retry();
    expect(reads[2].cursor).toBeNull();
    land(2, ['z'], null);

    expect(list.items()).toEqual(['z']);
  });

  it('names the claim a 403 was refused for', () => {
    const list = build({ permission: 'catalog:write' });
    list.restart();
    reads[0].reply.error(failure(403));

    expect(list.error()).toMatchObject({ kind: 'forbidden', permission: 'catalog:write' });
  });

  it('closes the refresher on its own reply', () => {
    const list = loaded();
    const complete = vi.fn();

    list.refresh({ target: { complete } });
    expect(complete).not.toHaveBeenCalled();
    land(1, ['z'], null);

    expect(complete).toHaveBeenCalledOnce();
  });

  it('forgets its rows on clear, drops what is out, and asks for nothing', () => {
    const list = loaded();
    list.loadMore();

    list.clear();
    expect(list.items()).toEqual([]);
    expect(list.loading()).toBe(false);
    land(1, ['late'], null);

    expect(list.items()).toEqual([]);
    expect(list.hasMore()).toBe(true);
    expect(reads).toHaveLength(2);
    list.loadMore();
    expect(reads[2].cursor).toBeNull();
  });

  it('asks nothing on its own while the window is open', () => {
    const list = loaded();
    blocked.set(true);

    expect(list.canLoadMore()).toBe(false);
    expect(list.hasMore()).toBe(true);
  });

  it('holds a restart nobody pressed for until the window closes, and takes it once', () => {
    const list = build();
    blocked.set(true);
    list.restartOrHold();
    list.restartOrHold();
    TestBed.tick();
    expect(reads).toEqual([]);

    blocked.set(false);
    TestBed.tick();
    TestBed.tick();

    expect(reads).toHaveLength(1);
  });

  it('forgets a held restart when it is cleared, or when a pressed one gets there first', () => {
    const list = build();
    blocked.set(true);
    list.restartOrHold();
    list.clear();
    blocked.set(false);
    TestBed.tick();
    expect(reads).toEqual([]);

    blocked.set(true);
    list.restartOrHold();
    list.restart();
    blocked.set(false);
    TestBed.tick();
    expect(reads).toHaveLength(1);
  });

  it('restarts when the refresh moves, not for the version it was built at', () => {
    version.set(3);
    build({ refresh: version });
    TestBed.tick();
    expect(reads).toEqual([]);

    version.set(4);
    TestBed.tick();
    expect(reads).toHaveLength(1);

    blocked.set(true);
    version.set(5);
    TestBed.tick();
    expect(reads).toHaveLength(1);

    blocked.set(false);
    TestBed.tick();
    expect(reads).toHaveLength(2);
  });

  it('says when a restart is about to ask, and whether a landed page replaces the rows', () => {
    const order: string[] = [];
    const list = build({
      restarting: () => order.push(`restarting before read ${reads.length}`),
      landed: (page, first) => order.push(`${page.items.join()} ${first}`),
    });

    list.restart();
    land(0, ['a'], 'c1');
    list.loadMore();
    land(1, ['b'], 'c2');
    list.restart();
    list.loadMore();
    land(2, ['z'], 'c3');

    expect(order).toEqual(['restarting before read 0', 'a true', 'b false', 'restarting before read 2', 'z true']);
  });
});
