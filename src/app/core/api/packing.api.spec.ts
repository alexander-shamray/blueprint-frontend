import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackingApi } from './packing.api';

const BASE = 'http://localhost:5000/api/v1/packing';

describe('PackingApi', () => {
  let api: PackingApi;
  let controller: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(PackingApi);
    controller = TestBed.inject(HttpTestingController);
  });

  afterEach(() => controller.verify());

  it('reads the queue, and a later page at its cursor', () => {
    api.queue(null).subscribe();
    controller.expectOne(`${BASE}/orders`).flush({ items: [], nextCursor: null });

    api.queue('c 1').subscribe();
    controller.expectOne(`${BASE}/orders?cursor=c%201`).flush({ items: [], nextCursor: null });
  });

  it('sends the search as typed, a blank one included', () => {
    api.products('rye & wheat', null).subscribe();
    const found = controller.expectOne((r) => r.url === `${BASE}/products`);
    expect(found.request.params.get('query')).toBe('rye & wheat');
    expect(found.request.params.has('cursor')).toBe(false);

    api.products('', 'c1').subscribe();
    const blank = controller.expectOne((r) => r.params.get('cursor') === 'c1');
    expect(blank.request.params.get('query')).toBe('');
  });

  it('asks the browser to store none of its reads', () => {
    api.queue(null).subscribe();
    api.order('o1').subscribe();
    api.products('', null).subscribe();

    const reads = controller.match(() => true);
    expect(reads.map((r) => r.request.cache)).toEqual(['no-store', 'no-store', 'no-store']);
  });

  it.each<[string, (a: PackingApi) => Observable<void>, string, string]>([
    ['claims', (a) => a.claim('o1'), 'POST', '/orders/o1/claim'],
    ['releases', (a) => a.release('o1'), 'DELETE', '/orders/o1/claim'],
    ['withdraws', (a) => a.withdraw('o1', 'q1'), 'DELETE', '/orders/o1/proposals/q1'],
    ['marks packed', (a) => a.packed('o1'), 'POST', '/orders/o1/packed'],
  ])('%s with no body, and completes on a 204', (_, send, method, path) => {
    const done = vi.fn();
    send(api).subscribe({ complete: done });

    const sent = controller.expectOne(`${BASE}${path}`);
    expect(sent.request.method).toBe(method);
    expect(sent.request.body).toBeNull();

    sent.flush(null, { status: 204, statusText: 'No Content' });
    expect(done).toHaveBeenCalledOnce();
  });

  it('posts an amendment verbatim', () => {
    const done = vi.fn();
    const amendment = {
      amendmentId: 'a1',
      lines: [{ lineId: 'l1', quantity: 1.26 }],
      added: [{ productId: 'p9', quantity: 1, replacesLineId: 'l2' }],
    };
    api.amend('o1', amendment).subscribe({ complete: done });

    const sent = controller.expectOne(`${BASE}/orders/o1/amendments`);
    expect(sent.request.body).toEqual(amendment);
    sent.flush(null, { status: 204, statusText: 'No Content' });
    expect(done).toHaveBeenCalledOnce();
  });

  it('sends nothing for an id that is not one path segment, and answers 404', () => {
    // '..' would make the release a DELETE of another path, with the bearer attached.
    for (const call of [
      api.order('..'),
      api.release(''),
      api.packed('.'),
      api.withdraw('o1', '..'),
    ]) {
      const failed = vi.fn();
      (call as Observable<unknown>).subscribe({ error: failed });
      expect(failed.mock.calls[0][0]).toMatchObject({ status: 404 });
    }
    controller.expectNone(() => true);
  });
});
