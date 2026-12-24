import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderingApi } from './ordering.api';
import { PlaceOrderCommand } from './types';

describe('OrderingApi', () => {
  let api: OrderingApi;
  let controller: HttpTestingController;

  const command: PlaceOrderCommand = {
    commandId: '11111111-1111-1111-1111-111111111111',
    items: [{ productId: 'p1', quantity: 2 }],
    shippingAddress: {
      line1: '1 Example Street',
      line2: null,
      city: 'Doha',
      postalCode: '00000',
      country: 'QA',
    },
    currency: 'EUR',
    substitution: 'ask',
    codes: ['SPRING'],
    quotedTotal: 25,
    quotedUpperBound: 27,
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [OrderingApi, provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(OrderingApi);
    controller = TestBed.inject(HttpTestingController);
  });

  afterEach(() => controller.verify());

  it('posts what an order would hold and hands back its quote, a repeated product kept', () => {
    // Ordering merges a repeated product, so deduplicating here would price a smaller basket.
    const content = {
      items: [
        { productId: 'p1', quantity: 2 },
        { productId: 'p1', quantity: 3 },
      ],
      shippingAddress: command.shippingAddress,
      currency: 'EUR',
      codes: [],
    };
    const seen = vi.fn();
    api.quote(content).subscribe(seen);

    const request = controller.expectOne('http://localhost:5000/api/v1/orders/quote');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(content);

    request.flush({ total: 25 });
    expect(seen).toHaveBeenCalledWith({ total: 25 });
  });

  it('posts the command verbatim and returns the order id from a 200', () => {
    const seen = vi.fn();
    api.place(command).subscribe(seen);

    const request = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(command);

    request.flush('33333333-3333-3333-3333-333333333333', { status: 200, statusText: 'OK' });
    expect(seen).toHaveBeenCalledWith('33333333-3333-3333-3333-333333333333');
  });

  it('sends no customerId — the subject is bound from the principal', () => {
    api.place(command).subscribe();

    const request = controller.expectOne('http://localhost:5000/api/v1/orders');

    // Exactly these keys. A customerId here would be a field any authenticated
    // caller sets to somebody else's GUID; PlaceOrderCommand omits it on
    // purpose and the client must not offer one back.
    expect(Object.keys(request.request.body)).toEqual([
      'commandId',
      'items',
      'shippingAddress',
      'currency',
      'substitution',
      'codes',
      'quotedTotal',
      'quotedUpperBound',
    ]);

    request.flush('33333333-3333-3333-3333-333333333333', { status: 200, statusText: 'OK' });
  });

  it('cancels nothing for an id that is not one path segment, and answers 404', () => {
    // '..' would make the POST /api/v1/cancel with the bearer attached.
    for (const id of ['', '.', '..']) {
      const failed = vi.fn();
      api.cancel(id, 'customer_request').subscribe({ error: failed });

      expect(failed).toHaveBeenCalledOnce();
      expect(failed.mock.calls[0][0]).toMatchObject({ status: 404 });
    }
    controller.expectNone(() => true);
  });

  it('cancels with the reason in the body and accepts a 204', () => {
    const done = vi.fn();
    api.cancel('33333333-3333-3333-3333-333333333333', 'customer_request').subscribe({ complete: done });

    const request = controller.expectOne(
      'http://localhost:5000/api/v1/orders/33333333-3333-3333-3333-333333333333/cancel',
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ reason: 'customer_request' });

    request.flush(null, { status: 204, statusText: 'No Content' });
    expect(done).toHaveBeenCalledOnce();
  });

  it('types the cancel reason as the one code the backend accepts (ADR-087)', () => {
    // The compiler is the assertion: the four codes the platform discovers are
    // in CANCEL_REASONS, and are refused here.
    // @ts-expect-error out_of_stock is the saga's to state, and a 400 from the backend
    api.cancel('33333333-3333-3333-3333-333333333333', 'out_of_stock').subscribe({ error: () => undefined });
    controller.expectOne(() => true).flush(null, { status: 400, statusText: 'Bad Request' });
  });

  it.each(['accept', 'decline'] as const)('posts an %s to the proposal it names', (answer) => {
    const done = vi.fn();
    api.answerProposal('o1', 'q1', answer).subscribe({ complete: done });

    const request = controller.expectOne(`http://localhost:5000/api/v1/orders/o1/proposals/q1/${answer}`);
    expect(request.request.method).toBe('POST');

    request.flush(null, { status: 204, statusText: 'No Content' });
    expect(done).toHaveBeenCalledOnce();
  });

  it('answers nothing for an order or a proposal id that is not one path segment', () => {
    for (const [order, proposal] of [
      ['..', 'q1'],
      ['o1', '..'],
      ['o1', ''],
    ]) {
      const failed = vi.fn();
      api.answerProposal(order, proposal, 'accept').subscribe({ error: failed });

      expect(failed.mock.calls[0][0]).toMatchObject({ status: 404 });
    }
    controller.expectNone(() => true);
  });
});
