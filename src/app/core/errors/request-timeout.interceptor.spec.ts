import {
  HttpClient,
  HttpContext,
  HttpErrorResponse,
  HttpEventType,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapError } from './error-mapper';
import {
  REQUEST_TIMEOUT,
  REQUEST_TIMEOUT_MS,
  requestTimeoutInterceptor,
} from './request-timeout.interceptor';

const URL = 'http://localhost:5000/bff/v1/orders';

describe('requestTimeoutInterceptor', () => {
  let http: HttpClient;
  let controller: HttpTestingController;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([requestTimeoutInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
    controller.verify();
  });

  /** The gateway's own deadline is backend `GatewayLimits.RequestTimeout`. */
  it('waits longer than the gateway, so its 504 arrives first', () => {
    expect(REQUEST_TIMEOUT_MS).toBeGreaterThan(25_000);
  });

  it('ends an unanswered request as a status 0 error, which maps to retry', () => {
    let failure: unknown;
    http.get(URL).subscribe({ error: (error: unknown) => (failure = error) });
    const request = controller.expectOne(URL);

    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS - 1);
    expect(failure).toBeUndefined();
    expect(request.cancelled).toBe(false);

    vi.advanceTimersByTime(1);

    expect(request.cancelled).toBe(true);
    expect(failure).toBeInstanceOf(HttpErrorResponse);
    expect((failure as HttpErrorResponse).status).toBe(0);
    expect((failure as HttpErrorResponse).url).toBe(URL);
    expect((failure as HttpErrorResponse).error.name).toBe('TimeoutError');
    expect(mapError(failure).kind).toBe('retry');
  });

  it('leaves an answered request alone', () => {
    const bodies: unknown[] = [];
    const failures: unknown[] = [];
    http.get(URL).subscribe({
      next: (body) => bodies.push(body),
      error: (error: unknown) => failures.push(error),
    });
    controller.expectOne(URL).flush({ ok: true });

    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS * 2);

    expect(bodies).toEqual([{ ok: true }]);
    expect(failures).toEqual([]);
  });

  it('gives a request the bound it states for itself', () => {
    let failure: unknown;
    http
      .get(URL, { context: new HttpContext().set(REQUEST_TIMEOUT, REQUEST_TIMEOUT_MS * 3) })
      .subscribe({ error: (error: unknown) => (failure = error) });
    const request = controller.expectOne(URL);

    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS * 3 - 1);
    expect(failure).toBeUndefined();

    vi.advanceTimersByTime(1);
    expect(request.cancelled).toBe(true);
    expect(failure).toBeInstanceOf(HttpErrorResponse);
  });

  it('bounds the silence between a stream’s events, not the whole stream', () => {
    let failure: unknown;
    let events = 0;
    http
      .get(URL, { observe: 'events', reportProgress: true, responseType: 'text' })
      .subscribe({ next: () => events++, error: (error: unknown) => (failure = error) });
    const request = controller.expectOne(URL);

    for (let beat = 1; beat <= 3; beat++) {
      vi.advanceTimersByTime(REQUEST_TIMEOUT_MS - 1);
      request.event({ type: HttpEventType.DownloadProgress, loaded: beat });
    }
    expect(failure).toBeUndefined();
    // The `Sent` event and the three beats.
    expect(events).toBe(4);

    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS);
    expect(request.cancelled).toBe(true);
    expect((failure as HttpErrorResponse).status).toBe(0);
  });
});
