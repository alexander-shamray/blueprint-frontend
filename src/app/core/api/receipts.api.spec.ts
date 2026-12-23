import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReceiptsApi } from './receipts.api';

describe('ReceiptsApi', () => {
  let api: ReceiptsApi;
  let controller: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(ReceiptsApi);
    controller = TestBed.inject(HttpTestingController);
  });

  afterEach(() => controller.verify());

  it("reads an order's receipts past the browser's cache", () => {
    const seen = vi.fn();
    api.forOrder('o1').subscribe(seen);

    const request = controller.expectOne('http://localhost:5000/api/v1/receipts/o1');
    expect(request.request.method).toBe('GET');
    expect(request.request.cache).toBe('no-store');

    request.flush({ orderId: 'o1', receipts: [] });
    expect(seen).toHaveBeenCalledWith({ orderId: 'o1', receipts: [] });
  });

  it.each(['', '.', '..'])('sends nothing for %o, which is no path segment', (id) => {
    const failed = vi.fn();
    api.forOrder(id).subscribe({ error: failed });

    controller.expectNone(() => true);
    expect((failed.mock.calls[0][0] as HttpErrorResponse).status).toBe(404);
  });
});
