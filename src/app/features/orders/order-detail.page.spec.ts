import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { WritableSignal, signal } from '@angular/core';
import { BehaviorSubject, map } from 'rxjs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderDetail, ProposalFacts } from '@core/api/types';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { environment } from '@core/config/environment';
import { ENVIRONMENT } from '@core/config/environment.token';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { REQUEST_TIMEOUT_MS, requestTimeoutInterceptor } from '@core/errors/request-timeout.interceptor';
import { notSentError } from '@shared/not-sent-error';
import { hydrated } from '@shared/testing/hydrated';
import { AMENDABLE_READ_MS } from './order-changes';
import { OrderDetailPage } from './order-detail.page';
import { timelineOf } from './order-timeline.component';

const GUID_A = '44444444-4444-4444-4444-444444444444';
const GUID_B = '55555555-5555-5555-5555-555555555555';
const READ = 'http://localhost:5000/bff/v1/orders/';

function order(overrides: Partial<OrderDetail> = {}): OrderDetail {
  return {
    orderId: GUID_A,
    status: 'placed',
    timeline: { placed: '2026-10-05T10:00:00Z', confirmed: null, dispatched: null, delivered: null, cancelled: null },
    refunded: false,
    refundedAt: null,
    cancellable: true,
    total: { amount: 25, currency: 'EUR' },
    lines: [
      {
        productId: 'p1',
        productName: 'Kettle',
        lineTotal: { amount: 25, currency: 'EUR' },
        quantity: 2,
        unitPrice: { amount: 12.5, currency: 'EUR' },
        unit: 'C62',
        orderedQuantity: 2,
        discount: null,
        tax: null,
      },
    ],
    asOf: '2026-10-05T10:00:01Z',
    payment: null,
    shipment: null,
    authorisationAmount: null,
    packedAt: null,
    proposal: null,
    breakdown: null,
    receiptIssuedAt: null,
    ...overrides,
  };
}

const demo: CurrentUser = { username: 'demo', subject: 'a', permissions: [], expiresAt: 0 };
const other: CurrentUser = { username: 'other', subject: 'b', permissions: [], expiresAt: 0 };

let signIn: ReturnType<typeof vi.fn>;

function mount(id: string, beforeCreate?: () => void) {
  TestBed.resetTestingModule();
  const paramMap = new BehaviorSubject(id);
  // One writable signal for the whole mount, as the real service holds one,
  // so a test can sign somebody else in under the page.
  const user: WritableSignal<CurrentUser | null> = signal(demo);
  signIn = vi.fn(async () => undefined);

  TestBed.configureTestingModule({
    imports: [OrderDetailPage],
    providers: [
      provideRouter([]),
      { provide: ENVIRONMENT, useValue: environment },
      provideHttpClient(withInterceptors([rateLimitInterceptor, requestTimeoutInterceptor])),
      provideHttpClientTesting(),
      {
        provide: AuthService,
        useValue: { signIn, user: () => user, accessToken: () => 't' },
      },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: { paramMap: { get: () => paramMap.value } },
          paramMap: paramMap.pipe(map((value) => convertToParamMap({ id: value }))),
        },
      },
    ],
  });

  beforeCreate?.();
  const fixture: ComponentFixture<OrderDetailPage> = TestBed.createComponent(OrderDetailPage);
  fixture.detectChanges();
  const controller = TestBed.inject(HttpTestingController);
  return { fixture, paramMap, user, controller };
}

/** Mounts, answers the first read with `body`, and renders. */
async function mountWith(body: OrderDetail) {
  const mounted = mount(body.orderId);
  mounted.controller.expectOne(`${READ}${body.orderId}`).flush(body);
  await mounted.fixture.whenStable();
  mounted.fixture.detectChanges();
  return mounted;
}

function cancelButton(fixture: ComponentFixture<OrderDetailPage>): HTMLElement | undefined {
  return [...fixture.nativeElement.querySelectorAll('ion-button')].find(
    (el: HTMLElement) => el.textContent?.trim() === 'Cancel order',
  );
}

describe('timelineOf', () => {
  it('draws every forward step of a moving order, the unreached ones as not reached', () => {
    const steps = timelineOf(order());

    expect(steps.map((s) => s.key)).toEqual(['placed', 'confirmed', 'dispatched', 'delivered']);
    expect(steps.map((s) => s.at)).toEqual(['2026-10-05T10:00:00Z', null, null, null]);
  });

  it('draws an unhappy ending as the last step of a finished timeline, not as more steps to come', () => {
    const steps = timelineOf(
      order({
        status: 'declined',
        timeline: { placed: 't1', confirmed: null, dispatched: null, delivered: null, cancelled: 't2' },
      }),
    );

    expect(steps).toEqual([
      { key: 'placed', label: 'Placed', at: 't1', ending: false },
      { key: 'declined', label: 'Payment declined', at: 't2', ending: true },
    ]);
  });

  it('keeps a despatch the cancellation outranked, since both are facts (§10.7)', () => {
    const steps = timelineOf(
      order({
        status: 'cancelled',
        timeline: { placed: 't1', confirmed: 't2', dispatched: 't3', delivered: null, cancelled: 't4' },
      }),
    );

    expect(steps.map((s) => s.key)).toEqual(['placed', 'confirmed', 'dispatched', 'cancelled']);
  });

  it('appends a refund after the ending it followed, beside the status rather than as one', () => {
    const steps = timelineOf(
      order({
        status: 'out_of_stock',
        refunded: true,
        refundedAt: 't9',
        timeline: { placed: 't1', confirmed: null, dispatched: null, delivered: null, cancelled: 't2' },
      }),
    );

    expect(steps.at(-1)).toEqual({ key: 'refunded', label: 'Refunded', at: 't9', ending: true });
    expect(steps.at(-2)?.key).toBe('out_of_stock');
  });
});

describe('OrderDetailPage', () => {
  let controller: HttpTestingController | undefined;

  // The Ionic chunks of the skeleton and then of a plain order load here and not
  // under the cases: one that lands mid-file renders the hosts of every case
  // before it inside the case then running, which is seconds of work against
  // its 5 s.
  beforeAll(async () => {
    const mounted = mount(GUID_A);
    await hydrated(mounted.fixture.nativeElement, 25_000);
    mounted.controller.expectOne(`${READ}${GUID_A}`).flush(order());
    mounted.fixture.detectChanges();
    await hydrated(mounted.fixture.nativeElement, 25_000);
    TestBed.resetTestingModule();
  }, 60_000);

  afterEach(() => {
    controller?.verify();
    controller = undefined;
  });

  it('reads the order by id and renders lines, total and the BFF timestamp it is as of', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    const text: string = mounted.fixture.nativeElement.textContent;
    expect(text).toContain(GUID_A);
    expect(text).toContain('Kettle');
    expect(text).toContain('Not reached yet');
    expect(text).toContain('As the platform last recorded it');
  });

  it('names a line whose product name never resolved, rather than dropping it', async () => {
    const mounted = await mountWith(
      order({
        lines: [
          {
            productId: 'p1',
            productName: null,
            lineTotal: { amount: 5, currency: 'EUR' },
            quantity: 1,
            unitPrice: { amount: 5, currency: 'EUR' },
            unit: 'C62',
            orderedQuantity: 2,
            discount: null,
            tax: null,
          },
        ],
      }),
    );
    controller = mounted.controller;

    expect(mounted.fixture.nativeElement.textContent).toContain('Unnamed product');
  });

  it('says why there is no Cancel after despatch, before anyone tries', async () => {
    const mounted = await mountWith(order({ status: 'dispatched', cancellable: false }));
    controller = mounted.controller;

    expect(cancelButton(mounted.fixture)).toBeUndefined();
    expect(mounted.fixture.nativeElement.querySelector('[data-testid="cannot-cancel"]').textContent).toContain(
      'dispatched, so it can no longer be cancelled',
    );
  });

  it('offers nothing and explains nothing more for an order that has already ended', async () => {
    const mounted = await mountWith(
      order({
        status: 'cancelled',
        cancellable: false,
        timeline: {
          placed: '2026-10-05T10:00:00Z',
          confirmed: null,
          dispatched: null,
          delivered: null,
          cancelled: '2026-10-05T10:05:00Z',
        },
      }),
    );
    controller = mounted.controller;

    expect(cancelButton(mounted.fixture)).toBeUndefined();
    expect(mounted.fixture.nativeElement.querySelector('[data-testid="cannot-cancel"]')).toBeNull();
  });

  it('shows the 404 the backend sends for an order this buyer cannot see, with Try again', async () => {
    const mounted = mount(GUID_A);
    controller = mounted.controller;
    controller
      .expectOne(`${READ}${GUID_A}`)
      .flush(
        { title: 'Not Found', status: 404, detail: 'No order with that id.' },
        { status: 404, statusText: 'Not Found' },
      );
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(mounted.fixture.nativeElement.textContent).toContain('No order with that id.');
    expect(mounted.fixture.nativeElement.textContent).toContain('Try again');
  });

  it('sends customer_request and offers no other reason, via the rendered Cancel button', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    cancelButton(mounted.fixture)?.click();

    // The other codes are the platform's own findings, which a customer cannot
    // truthfully assert (`client-architecture.md` §12).
    const request = controller.expectOne((r) => r.url.endsWith('/cancel'));
    expect(request.request.url).toBe(`http://localhost:5000/api/v1/orders/${GUID_A}/cancel`);
    expect(request.request.body).toEqual({ reason: 'customer_request' });
    expect(mounted.fixture.nativeElement.querySelector('ion-select')).toBeNull();

    request.flush(null, { status: 204, statusText: 'No Content' });
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
  });

  it('reports the 204, clears a prior error, and reads the order again', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });
    expect(mounted.fixture.componentInstance.error()).not.toBeNull();

    mounted.fixture.componentInstance.cancel();
    controller.expectOne((r) => r.url.endsWith('/cancel')).flush(null, { status: 204, statusText: 'No Content' });

    // The projection lags the command, so the re-read may still say placed.
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(mounted.fixture.componentInstance.cancelled()).toBe(true);
    expect(mounted.fixture.componentInstance.error()).toBeNull();
    expect(mounted.fixture.nativeElement.textContent).toContain('the platform answered 204');
    expect(cancelButton(mounted.fixture)).toBeUndefined();
  });

  it('guards a second tap while a cancel is in flight — no commandId here to replay under', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    mounted.fixture.componentInstance.cancel();

    controller.expectOne((r) => r.url.endsWith('/cancel')).flush(null, { status: 204, statusText: 'No Content' });
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
  });

  it('releases a cancel nobody answers, and shows the retry banner (#697)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;

    vi.useFakeTimers();
    page.cancel();
    const sent = controller.expectOne((r) => r.url.endsWith('/cancel'));
    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS);
    vi.useRealTimers();
    mounted.fixture.detectChanges();

    expect(sent.cancelled).toBe(true);
    expect(page.error()?.kind).toBe('retry');
    expect(mounted.fixture.nativeElement.querySelector('app-error-banner [data-kind="retry"]')).not.toBeNull();

    // Released: the next tap sends.
    page.cancel();
    controller.expectOne((r) => r.url.endsWith('/cancel'));
  });

  it('maps a 403 to a banner naming orders:cancel', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });

    expect(mounted.fixture.componentInstance.error()).toMatchObject({
      kind: 'forbidden',
      permission: 'orders:cancel',
    });
  });

  it('shows the platform its own 422 when the hint said cancellable and the command disagreed', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush(
        {
          title: 'Order already shipped',
          status: 422,
          detail: 'The order has shipped.',
          code: 'order.already_shipped',
        },
        { status: 422, statusText: 'Unprocessable Entity' },
      );
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(mounted.fixture.componentInstance.error()).toMatchObject({ kind: 'rule' });
    expect(mounted.fixture.nativeElement.textContent).toContain('The order has shipped.');
  });

  it('invokes sign-in on a 401 and replays the cancellation for the same order', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    const replay = controller.expectOne((r) => r.url.endsWith('/cancel'));
    expect(replay.request.url).toContain(GUID_A);
    expect(replay.request.body).toEqual({ reason: 'customer_request' });

    replay.flush(null, { status: 204, statusText: 'No Content' });
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    expect(mounted.fixture.componentInstance.cancelled()).toBe(true);
  });

  it('replays the cancellation only after sign-in has completed, not merely been started', async () => {
    // The stub resolves at once, so a page that only started the sign-in
    // would pass the case above. Here the sign-in stays pending until the
    // case settles it, and nothing may be on the wire before then.
    const mounted = await mountWith(order());
    controller = mounted.controller;
    let finishSignIn: () => void = () => undefined;
    signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone((r) => r.url.endsWith('/cancel'));

    finishSignIn();
    await mounted.fixture.whenStable();

    const replay = controller.expectOne((r) => r.url.endsWith('/cancel'));
    expect(replay.request.url).toContain(GUID_A);
    replay.flush(null, { status: 204, statusText: 'No Content' });
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    expect(mounted.fixture.componentInstance.cancelled()).toBe(true);
  });

  it('keeps the one replay when an earlier sign-in was dismissed and sent nothing (#157)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    signIn.mockRejectedValueOnce(new Error('Sign-in was dismissed before it completed.'));

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();
    controller.expectNone((r) => r.url.endsWith('/cancel'));

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne((r) => r.url.endsWith('/cancel'));
  });

  it('does not replay a cancellation onto a different order the route handed this instance', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    mounted.paramMap.next(GUID_B);
    mounted.fixture.detectChanges();
    controller.expectOne(`${READ}${GUID_B}`).flush(order({ orderId: GUID_B }));
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone((r) => r.url.endsWith('/cancel'));
  });

  it('disables Cancel order while a 429 window is open', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Too many requests', status: 429 }, { status: 429, statusText: 'Too Many Requests' });
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(mounted.fixture.componentInstance.rateLimit.blocked()).toBe(true);
    expect((cancelButton(mounted.fixture) as HTMLElement & { disabled: boolean }).disabled).toBe(true);
  });

  it('drops a cancel reply for the prior order when the route hands this instance a new :id', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    const forA = controller.expectOne((r) => r.url.endsWith('/cancel'));

    mounted.paramMap.next(GUID_B);
    mounted.fixture.detectChanges();
    controller.expectOne(`${READ}${GUID_B}`).flush(order({ orderId: GUID_B }));

    // A's 204 lands late. Applied, it would put the cancelled note under B.
    forA.flush(null, { status: 204, statusText: 'No Content' });
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(mounted.fixture.componentInstance.cancelled()).toBe(false);
    expect(mounted.fixture.nativeElement.textContent).not.toContain('the platform answered 204');

    // And B's Cancel is live: the in-flight guard was released with the id change.
    mounted.fixture.componentInstance.cancel();
    const forB = controller.expectOne((r) => r.url.endsWith('/cancel'));
    expect(forB.request.url).toContain(GUID_B);
    forB.flush(null, { status: 204, statusText: 'No Content' });
    controller.expectOne(`${READ}${GUID_B}`).flush(order({ orderId: GUID_B }));
  });

  it('drops a cancel FAILURE for the prior order the same way, banner included', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.cancel();
    const forA = controller.expectOne((r) => r.url.endsWith('/cancel'));

    mounted.paramMap.next(GUID_B);
    mounted.fixture.detectChanges();
    controller.expectOne(`${READ}${GUID_B}`).flush(order({ orderId: GUID_B }));

    forA.flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });
    expect(mounted.fixture.componentInstance.error()).toBeNull();
  });

  it('drops a read reply for the prior order, so A is never drawn under B', async () => {
    const mounted = mount(GUID_A);
    controller = mounted.controller;
    const forA = controller.expectOne(`${READ}${GUID_A}`);

    mounted.paramMap.next(GUID_B);
    mounted.fixture.detectChanges();
    const forB = controller.expectOne(`${READ}${GUID_B}`);

    forA.flush(order());
    expect(mounted.fixture.componentInstance.order()).toBeNull();

    forB.flush(order({ orderId: GUID_B }));
    expect(mounted.fixture.componentInstance.order()?.orderId).toBe(GUID_B);
  });

  it('drops an older read failure that lands after a newer success', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;

    // Two reads out at once, for one order and one subject, so neither the id
    // nor the subject tells them apart.
    page.refresh();
    page.refresh();
    const [older, newer] = controller.match(`${READ}${GUID_A}`);
    expect(newer).toBeDefined();

    newer.flush(order({ status: 'confirmed' }));
    older.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(page.loadError()).toBeNull();
    expect(page.error()).toBeNull();
    expect(page.order()?.status).toBe('confirmed');
  });

  it('drops an older read success that lands after a newer one', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;

    page.refresh();
    page.refresh();
    const [older, newer] = controller.match(`${READ}${GUID_A}`);
    expect(newer).toBeDefined();

    newer.flush(order({ status: 'dispatched', cancellable: false }));
    older.flush(order());

    expect(page.order()?.status).toBe('dispatched');
    expect(page.loading()).toBe(false);
  });

  it("forgets one buyer's order when the subject changes, and reads it for the next", async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    expect(cancelButton(mounted.fixture)).toBeDefined();

    mounted.user.set(other);
    mounted.fixture.detectChanges();
    expect(mounted.fixture.componentInstance.order()).toBeNull();

    // Somebody else's order answers 404 (backend §10.7).
    controller
      .expectOne(`${READ}${GUID_A}`)
      .flush({ title: 'Not Found', status: 404 }, { status: 404, statusText: 'Not Found' });
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(mounted.fixture.componentInstance.order()).toBeNull();
    expect(cancelButton(mounted.fixture)).toBeUndefined();
  });

  it('reads nothing once the buyer signs out, and drops what they were shown', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.user.set(null);
    mounted.fixture.detectChanges();

    expect(mounted.fixture.componentInstance.order()).toBeNull();
    controller.expectNone((r) => r.url.startsWith(READ));
  });

  it('drops a read reply issued for the previous subject', () => {
    const mounted = mount(GUID_A);
    controller = mounted.controller;
    const forA = controller.expectOne(`${READ}${GUID_A}`);

    mounted.user.set(other);
    mounted.fixture.detectChanges();
    const forB = controller.expectOne(`${READ}${GUID_A}`);

    forA.flush(order());
    expect(mounted.fixture.componentInstance.order()).toBeNull();

    forB.flush({ title: 'Not Found', status: 404 }, { status: 404, statusText: 'Not Found' });
    expect(mounted.fixture.componentInstance.order()).toBeNull();
  });

  it('reads again on every entry but the first, which the id effect has covered', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.fixture.componentInstance.ionViewWillEnter();
    controller.expectNone((r) => r.url.startsWith(READ));

    // A cached detail revisited from the tab: the order may have moved since.
    mounted.fixture.componentInstance.ionViewWillEnter();
    controller.expectOne(`${READ}${GUID_A}`).flush(order({ status: 'dispatched', cancellable: false }));
    expect(mounted.fixture.componentInstance.order()?.status).toBe('dispatched');
  });

  const refusal = {
    kind: 'rateLimited',
    title: 'Too many requests',
    detail: null,
    retryAfterSeconds: 30,
  } as const;

  it('holds the first read while the authenticated window is open, and sends it once it closes (#568)', async () => {
    const mounted = mount(GUID_A, () => TestBed.inject(RateLimitWindows).forPartition('authenticated').open(refusal));
    controller = mounted.controller;
    await mounted.fixture.whenStable();

    controller.expectNone((r) => r.url.startsWith(READ));

    TestBed.inject(RateLimitWindows).forPartition('authenticated').close();
    await mounted.fixture.whenStable();

    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    expect(mounted.fixture.componentInstance.order()?.orderId).toBe(GUID_A);
  });

  it('holds the read a changed subject asks for inside the window, and sends it once it closes (#568)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const authenticated = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    authenticated.open(refusal);

    mounted.user.set(other);
    mounted.fixture.detectChanges();
    await mounted.fixture.whenStable();
    controller.expectNone((r) => r.url.startsWith(READ));

    authenticated.close();
    await mounted.fixture.whenStable();
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
  });

  it('drops a held read when the buyer signs out, and sends nothing once the window closes (#568)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const authenticated = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    authenticated.open(refusal);

    mounted.user.set(other);
    mounted.fixture.detectChanges();
    await mounted.fixture.whenStable();
    mounted.user.set(null);
    mounted.fixture.detectChanges();
    await mounted.fixture.whenStable();

    authenticated.close();
    await mounted.fixture.whenStable();
    controller.expectNone((r) => r.url.startsWith(READ));
  });

  it('reads nothing on an entry inside an open authenticated window', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;
    page.ionViewWillEnter();

    // Opened by another request on the same bucket, as a cancel's 429 would.
    const authenticated = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    authenticated.open({
      kind: 'rateLimited',
      title: 'Too many requests',
      detail: null,
      retryAfterSeconds: 30,
    });

    page.ionViewWillEnter();
    controller.expectNone((r) => r.url.startsWith(READ));
    expect(page.order()?.orderId).toBe(GUID_A);

    // Once it closes, arriving reads again.
    authenticated.close();
    page.ionViewWillEnter();
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
  });

  it('does not replay a cancellation when somebody else completes the sign-in', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    signIn.mockImplementation(async () => mounted.user.set(other));

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();
    mounted.fixture.detectChanges();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone((r) => r.url.endsWith('/cancel'));
    // The page reads the order for whoever is signed in now, and sends nothing in their name.
    controller
      .expectOne(`${READ}${GUID_A}`)
      .flush({ title: 'Not Found', status: 404 }, { status: 404, statusText: 'Not Found' });
  });

  it('sends no replay into a window that opened during the sign-in, and keeps the one replay (#589)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    signIn.mockImplementationOnce(async () => window.open(refusal));

    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone((r) => r.url.endsWith('/cancel'));
    // The stale sign-in banner gives way to the window's own.
    expect(mounted.fixture.componentInstance.error()).toBeNull();
    expect(mounted.fixture.componentInstance.rateLimit.refusal()?.kind).toBe('rateLimited');

    // The bound was not spent on a send that never happened: once the window
    // closes, a second refusal is still replayed.
    window.close();
    mounted.fixture.componentInstance.cancel();
    controller
      .expectOne((r) => r.url.endsWith('/cancel'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne((r) => r.url.endsWith('/cancel'));
  });

  it('holds a cancel reply to the session that sent it, so it cannot release a newer cancel (#596)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;

    page.cancel();
    mounted.user.set(null);
    mounted.fixture.detectChanges();
    mounted.user.set(demo);
    mounted.fixture.detectChanges();
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    await mounted.fixture.whenStable();

    page.cancel();
    const sent = controller.match((r) => r.url.endsWith('/cancel'));
    expect(sent).toHaveLength(2);

    // The first cancel's reply lands while the second is still out.
    sent[0].flush(null, { status: 204, statusText: 'No Content' });
    expect(page.cancelled()).toBe(false);

    page.cancel();
    controller.expectNone((r) => r.url.endsWith('/cancel'));
  });

  it('reads again when a renewed token arrives after a 401 on the read (#601)', async () => {
    const mounted = mount(GUID_A);
    controller = mounted.controller;
    controller
      .expectOne(`${READ}${GUID_A}`)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();
    expect(mounted.fixture.componentInstance.error()).toMatchObject({ kind: 'signIn' });

    // The native renewal lands: same buyer, a later expiry.
    mounted.user.set({ ...demo, expiresAt: 1_800_000_000 });
    mounted.fixture.detectChanges();
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    await mounted.fixture.whenStable();

    expect(mounted.fixture.componentInstance.error()).toBeNull();
    expect(mounted.fixture.componentInstance.order()).not.toBeNull();
  });

  it('reads again when the renewal lands before the 401 of the read sent without it (#832)', async () => {
    const mounted = mount(GUID_A);
    controller = mounted.controller;
    const refused = controller.expectOne(`${READ}${GUID_A}`);

    mounted.user.set({ ...demo, expiresAt: 1_800_000_000 });
    await mounted.fixture.whenStable();
    refused.flush({ status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();

    // A refusal of the renewed token itself is not asked about again.
    const renewed = controller.expectOne(`${READ}${GUID_A}`);
    expect(mounted.fixture.componentInstance.error()).toBeNull();
    renewed.flush({ status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await mounted.fixture.whenStable();
    controller.expectNone(`${READ}${GUID_A}`);
    expect(mounted.fixture.componentInstance.error()).toMatchObject({ kind: 'signIn' });
  });

  it('does not read again on a renewed token when the read did not fail with a 401 (#601)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;

    mounted.user.set({ ...demo, expiresAt: 1_800_000_000 });
    mounted.fixture.detectChanges();

    controller.expectNone(`${READ}${GUID_A}`);
  });

  it('says it was not sent when a completed sign-in sends no replay, the bound being spent (#599, #610)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const refuse = () =>
      controller!
        .expectOne((r) => r.url.endsWith('/cancel'))
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    mounted.fixture.componentInstance.cancel();
    refuse();
    await mounted.fixture.whenStable();
    refuse();
    await mounted.fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone((r) => r.url.endsWith('/cancel'));
    expect(mounted.fixture.componentInstance.error()).toMatchObject({
      kind: 'retry',
      title: 'That was not sent.',
    });
  });

  it('leaves the not-sent line unsaid while a cancel it will read is out (#730)', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;
    const sent = () => controller!.expectOne((r) => r.url.endsWith('/cancel'));
    const unauthorized = { status: 401, statusText: 'Unauthorized' };

    page.cancel();
    sent().flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await mounted.fixture.whenStable();
    // The replay is refused too, and this sign-in stays pending.
    let finishSignIn: () => void = () => undefined;
    signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));
    sent().flush({ title: 'Unauthorized', status: 401 }, unauthorized);

    page.cancel();
    const pressed = sent();
    finishSignIn();
    await mounted.fixture.whenStable();

    controller.expectNone((r) => r.url.endsWith('/cancel'));
    expect(page.error()).toBeNull();

    pressed.flush(null, { status: 204, statusText: 'No Content' });
    controller.expectOne(`${READ}${GUID_A}`).flush(order());
    expect(page.cancelled()).toBe(true);
  });

  it('keeps the one replay when a sign-in finds a cancel already out', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;
    const sent = () => controller!.expectOne((r) => r.url.endsWith('/cancel'));
    const unauthorized = { status: 401, statusText: 'Unauthorized' };
    let finishSignIn: () => void = () => undefined;
    signIn.mockImplementationOnce(() => new Promise<void>((resolve) => (finishSignIn = resolve)));

    page.cancel();
    sent().flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    page.cancel();
    const pressed = sent();
    finishSignIn();
    await mounted.fixture.whenStable();

    // The buyer is signed in, and the cancel they pressed will say what became of it.
    controller.expectNone((r) => r.url.endsWith('/cancel'));
    expect(page.error()).toBeNull();

    pressed.flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await mounted.fixture.whenStable();
    sent();
  });

  it('replays once when two sign-ins are pending at once', async () => {
    const mounted = await mountWith(order());
    controller = mounted.controller;
    const page = mounted.fixture.componentInstance;
    const finish: (() => void)[] = [];
    signIn.mockImplementation(() => new Promise<void>((resolve) => finish.push(resolve)));
    const refuse = () =>
      controller!
        .expectOne((r) => r.url.endsWith('/cancel'))
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    page.cancel();
    refuse();
    page.cancel();
    refuse();

    // The first sign-in sends the one replay, which is refused in turn.
    finish[0]();
    await mounted.fixture.whenStable();
    refuse();

    finish[1]();
    await mounted.fixture.whenStable();

    controller.expectNone((r) => r.url.endsWith('/cancel'));
    expect(page.error()).toMatchObject({ kind: 'retry', title: 'That was not sent.' });
  });

  describe('what the order costs, and its receipts', () => {
    const eur = (amount: number) => ({ amount, currency: 'EUR' });
    const rowsOf = (fixture: ComponentFixture<OrderDetailPage>, id: string): string[] =>
      [...fixture.nativeElement.querySelectorAll(`[data-testid="${id}"]`)].map((el: HTMLElement) =>
        (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );

    it('shows what makes up the total, and what a line was discounted and taxed', async () => {
      const [kettle] = order().lines;
      const mounted = await mountWith(
        order({
          lines: [{ ...kettle, discount: eur(3), tax: eur(4) }],
          breakdown: {
            subtotal: eur(50),
            discount: eur(6),
            chargesTotal: eur(7),
            tax: eur(8),
            pricesIncludeTax: false,
            charges: [{ kind: 'delivery', amount: eur(9), discount: eur(1), tax: eur(2) }],
          },
        }),
      );
      controller = mounted.controller;

      expect(rowsOf(mounted.fixture, 'line-discount')).toEqual(['Discount −€3.00']);
      expect(rowsOf(mounted.fixture, 'line-tax')).toEqual(['Tax €4.00']);
      expect(rowsOf(mounted.fixture, 'subtotal')).toEqual(['Items€50.00']);
      expect(rowsOf(mounted.fixture, 'charge')).toEqual(['Delivery€9.00']);
      expect(rowsOf(mounted.fixture, 'discount')).toEqual(['Discount−€6.00']);
      expect(rowsOf(mounted.fixture, 'tax')).toEqual(['Tax€8.00']);
    });

    it('offers receipts only once one is issued, and drops them with the buyer', async () => {
      const mounted = await mountWith(order());
      controller = mounted.controller;
      expect(rowsOf(mounted.fixture, 'receipts')).toEqual([]);

      mounted.fixture.componentInstance.load();
      controller.expectOne(`${READ}${GUID_A}`).flush(order({ receiptIssuedAt: '2026-10-06T10:00:00Z' }));
      await mounted.fixture.whenStable();
      mounted.fixture.detectChanges();
      expect(rowsOf(mounted.fixture, 'receipts')).toHaveLength(1);

      mounted.user.set(null);
      await mounted.fixture.whenStable();
      mounted.fixture.detectChanges();
      expect(rowsOf(mounted.fixture, 'receipts')).toEqual([]);
    });
  });

  describe('what the packer changed, and the change put to the buyer', () => {
    const PROPOSALS = `http://localhost:5000/api/v1/orders/${GUID_A}/proposals/`;
    const eur = (amount: number) => ({ amount, currency: 'EUR' });
    const proposal = (proposalId = 'q1'): ProposalFacts => ({
      proposalId,
      proposedAt: '2026-10-05T10:00:00Z',
      expiresAt: '2026-10-05T10:05:00Z',
      total: eur(21),
      lines: [
        {
          productId: 'p1',
          productName: 'Kettle',
          unit: 'C62',
          unitPrice: eur(12.5),
          quantity: 0,
          currentQuantity: 2,
          lineTotal: eur(0),
          replacesProductId: null,
        },
        {
          productId: 'p2',
          productName: 'Pears',
          unit: 'KGM',
          unitPrice: eur(14),
          quantity: 1.5,
          currentQuantity: 0,
          lineTotal: eur(21),
          replacesProductId: 'p1',
        },
      ],
    });
    const open = () => order({ status: 'confirmed', proposal: proposal() });
    const find = (fixture: ComponentFixture<OrderDetailPage>, id: string): HTMLElement | null =>
      fixture.nativeElement.querySelector(`[data-testid="${id}"]`);
    const textOf = (element: HTMLElement | null) => element?.textContent?.replace(/\s+/g, ' ');
    const press = (fixture: ComponentFixture<OrderDetailPage>, label: string): void => {
      const buttons: HTMLElement[] = [...fixture.nativeElement.querySelectorAll('ion-button')];
      buttons.find((el) => el.textContent?.trim() === label)?.click();
    };
    const settle = async (fixture: ComponentFixture<OrderDetailPage>) => {
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('says what was ordered beside what was packed, only on a line that differs', async () => {
      const [kettle] = order().lines;
      const apples = { ...kettle, productId: 'p2', productName: 'Apples', unit: 'KGM' };
      const mounted = await mountWith(
        order({
          status: 'confirmed',
          packedAt: '2026-10-05T11:00:00Z',
          lines: [kettle, { ...apples, orderedQuantity: 1.2, quantity: 1.26 }],
        }),
      );
      controller = mounted.controller;

      const changes = mounted.fixture.nativeElement.querySelectorAll('[data-testid="line-change"]');
      expect(changes).toHaveLength(1);
      expect(textOf(changes[0])).toContain('Ordered 1.2 kg, packed 1.26 kg');
    });

    it('says the most an order may come to while it can still change, and not once packed', async () => {
      const mounted = await mountWith(order({ authorisationAmount: eur(27.5) }));
      controller = mounted.controller;
      expect(textOf(find(mounted.fixture, 'up-to'))).toContain('€27.50');

      mounted.fixture.componentInstance.load();
      controller
        .expectOne(`${READ}${GUID_A}`)
        .flush(order({ authorisationAmount: eur(27.5), packedAt: '2026-10-05T11:00:00Z' }));
      await settle(mounted.fixture);
      expect(find(mounted.fixture, 'up-to')).toBeNull();
    });

    it("shows the proposal's lines, its total and the platform's time limit", async () => {
      const mounted = await mountWith(open());
      controller = mounted.controller;

      const card = textOf(find(mounted.fixture, 'proposal'));
      expect(card).toContain('2 taken out of the order');
      expect(card).toContain('In place of Kettle');
      expect(card).toContain('1.5 kg × €14.00 / kg');
      expect(textOf(find(mounted.fixture, 'proposal-total'))).toContain('€21.00');
      expect(textOf(find(mounted.fixture, 'proposal-expiry'))).toContain('Answer by Oct 5, 2026');
    });

    it.each([
      ['Accept', 'accept', 'You accepted this'],
      ['Decline', 'decline', 'You declined this'],
    ])('sends %s once, says so and reads the order again', async (label, route, said) => {
      const mounted = await mountWith(open());
      controller = mounted.controller;

      press(mounted.fixture, label);
      // Before any render could disable the buttons, as a double tap arrives.
      press(mounted.fixture, label);
      controller.expectOne(`${PROPOSALS}q1/${route}`).flush(null, { status: 204, statusText: 'No Content' });

      // The read lags the command, so the proposal is still in it.
      controller.expectOne(`${READ}${GUID_A}`).flush(open());
      await settle(mounted.fixture);

      expect(textOf(find(mounted.fixture, 'proposal-answered'))).toContain(said);
      press(mounted.fixture, label);
      controller.expectNone(`${PROPOSALS}q1/${route}`);
    });

    it('asks again for a proposal opened after the one answered', async () => {
      const mounted = await mountWith(open());
      controller = mounted.controller;

      press(mounted.fixture, 'Decline');
      controller.expectOne(`${PROPOSALS}q1/decline`).flush(null, { status: 204, statusText: 'No Content' });
      controller.expectOne(`${READ}${GUID_A}`).flush(order({ status: 'confirmed', proposal: proposal('q2') }));
      await settle(mounted.fixture);

      expect(find(mounted.fixture, 'proposal-answered')).toBeNull();
      press(mounted.fixture, 'Accept');
      controller.expectOne(`${PROPOSALS}q2/accept`);
    });

    it("shows the platform's refusal of a closed proposal, and reads what became of it", async () => {
      const mounted = await mountWith(open());
      controller = mounted.controller;

      press(mounted.fixture, 'Accept');
      controller
        .expectOne(`${PROPOSALS}q1/accept`)
        .flush(
          { title: 'Unprocessable', status: 422, code: 'order.proposal_closed', detail: 'The proposal is closed.' },
          { status: 422, statusText: 'Unprocessable Entity' },
        );
      controller.expectOne(`${READ}${GUID_A}`).flush(order({ status: 'confirmed' }));
      await settle(mounted.fixture);

      expect(find(mounted.fixture, 'proposal')).toBeNull();
      expect(mounted.fixture.nativeElement.textContent).toContain('The proposal is closed.');
    });

    it('replays an answer after a 401 to the same proposal', async () => {
      const mounted = await mountWith(open());
      controller = mounted.controller;

      press(mounted.fixture, 'Accept');
      controller
        .expectOne(`${PROPOSALS}q1/accept`)
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
      await mounted.fixture.whenStable();

      expect(signIn).toHaveBeenCalledOnce();
      controller.expectOne(`${PROPOSALS}q1/accept`);
    });

    it('says an answer was not sent when the sign-in passed through a signed-out page', async () => {
      const mounted = await mountWith(open());
      controller = mounted.controller;
      const { fixture, user } = mounted;
      let signedIn = (): void => undefined;
      signIn.mockReturnValue(new Promise<void>((resolve) => (signedIn = resolve)));
      press(fixture, 'Accept');
      controller
        .expectOne(`${PROPOSALS}q1/accept`)
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
      user.set(null);
      await settle(fixture);

      user.set(demo);
      signedIn();
      await settle(fixture);

      controller.expectNone((r) => r.url.startsWith(PROPOSALS));
      expect(fixture.componentInstance.error()).toEqual(notSentError());
      controller.expectOne(`${READ}${GUID_A}`).flush(open());
    });

    it('never replays an answer onto a proposal the buyer was not looking at', async () => {
      const mounted = await mountWith(open());
      controller = mounted.controller;
      let signedIn = (): void => undefined;
      signIn.mockReturnValue(new Promise<void>((resolve) => (signedIn = resolve)));

      press(mounted.fixture, 'Accept');
      controller
        .expectOne(`${PROPOSALS}q1/accept`)
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

      mounted.fixture.componentInstance.load();
      controller.expectOne(`${READ}${GUID_A}`).flush(order({ status: 'confirmed', proposal: proposal('q2') }));
      signedIn();
      await mounted.fixture.whenStable();

      controller.expectNone((r) => r.url.startsWith(PROPOSALS));
      // Signed in, so "Sign in to continue." may not stay.
      expect(mounted.fixture.componentInstance.error()).toEqual(notSentError());
    });

    describe('read again on a timer', () => {
      beforeEach(() => void vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
      afterEach(() => void vi.useRealTimers());

      it('finds a proposal the buyer was not told of, and stops once the order is packed', async () => {
        const mounted = await mountWith(order());
        controller = mounted.controller;

        vi.advanceTimersByTime(AMENDABLE_READ_MS);
        controller.expectOne(`${READ}${GUID_A}`).flush(open());
        await settle(mounted.fixture);
        expect(find(mounted.fixture, 'proposal')).not.toBeNull();

        vi.advanceTimersByTime(AMENDABLE_READ_MS);
        controller
          .expectOne(`${READ}${GUID_A}`)
          .flush(order({ status: 'confirmed', packedAt: '2026-10-05T11:00:00Z' }));
        await settle(mounted.fixture);

        vi.advanceTimersByTime(AMENDABLE_READ_MS * 3);
        controller.expectNone(`${READ}${GUID_A}`);
      });

      it('shows no failure of a read nobody asked for, and keeps the order', async () => {
        const mounted = await mountWith(order());
        controller = mounted.controller;

        vi.advanceTimersByTime(AMENDABLE_READ_MS);
        controller.expectOne(`${READ}${GUID_A}`).flush(null, { status: 503, statusText: 'Service Unavailable' });
        await settle(mounted.fixture);

        expect(mounted.fixture.componentInstance.error()).toBeNull();
        expect(mounted.fixture.componentInstance.order()).not.toBeNull();
      });

      it('reads nothing while the page is off screen', async () => {
        const mounted = await mountWith(order());
        controller = mounted.controller;

        mounted.fixture.componentInstance.ionViewWillLeave();
        await settle(mounted.fixture);

        vi.advanceTimersByTime(AMENDABLE_READ_MS * 3);
        controller.expectNone(`${READ}${GUID_A}`);
      });
    });
  });
});
