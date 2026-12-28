import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { WritableSignal, signal } from '@angular/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { OrderQuote } from '@core/api/types';
import { CartPersistence } from '@core/cart/cart.persistence';
import { CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { environment } from '@core/config/environment';
import { ENVIRONMENT } from '@core/config/environment.token';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { REQUEST_TIMEOUT_MS, requestTimeoutInterceptor } from '@core/errors/request-timeout.interceptor';
import { hydrated } from '@shared/testing/hydrated';
import { CheckoutPage } from './checkout.page';

const validAddress = {
  line1: '1 Example Street',
  line2: '',
  city: 'Doha',
  postalCode: '00000',
  country: 'QA',
};

const QUOTE = 'http://localhost:5000/api/v1/orders/quote';
/**
 * Priced in GBP where the cart line is listed in EUR: with one currency for both, a page
 * that read the cart's, or had `'EUR'` written in, would pass.
 */
const quoted = (overrides: Partial<OrderQuote> = {}): OrderQuote => ({
  currency: 'GBP',
  pricesIncludeTax: true,
  lines: [
    {
      productId: 'p1',
      productName: 'Widget',
      unit: 'C62',
      quantity: 1,
      unitPrice: 10,
      lineTotal: 10,
      discount: 0,
      tax: 0,
    },
  ],
  charges: [],
  subtotal: 10,
  discount: 0,
  chargesTotal: 0,
  tax: 0,
  total: 10,
  upperBound: 10,
  ...overrides,
});

const SAVED = 'http://localhost:5000/bff/v1/saved-address';
const savedAddress = {
  line1: '9 Saved Road',
  line2: 'Flat 2',
  city: 'Leeds',
  postalCode: 'LS1 1AA',
  country: 'GB',
};

describe('CheckoutPage', () => {
  let fixture: ComponentFixture<CheckoutPage>;
  let controller: HttpTestingController;
  let navigate: ReturnType<typeof vi.fn>;
  let signIn: ReturnType<typeof vi.fn>;
  /** Writable, so a test can hand the session to somebody else mid-sign-in. */
  let user: WritableSignal<CurrentUser | null>;

  function mount(): void {
    signIn = vi.fn(async () => undefined);
    user = signal<CurrentUser | null>({
      username: 'demo',
      subject: 'subject-demo',
      permissions: ['orders:write'],
      expiresAt: 0,
    });
    TestBed.configureTestingModule({
      imports: [CheckoutPage],
      providers: [
        provideRouter([]),
        { provide: ENVIRONMENT, useValue: environment },
        // The real interceptors, because it is they and not the page that open the
        // 429 window and give up on a request nobody answers.
        provideHttpClient(withInterceptors([rateLimitInterceptor, requestTimeoutInterceptor])),
        provideHttpClientTesting(),
        CartStore,
        { provide: CartPersistence, useValue: { read: async () => [], write: async () => undefined } },
        {
          provide: AuthService,
          useValue: { signIn, user: () => user, accessToken: () => 't' },
        },
      ],
    });

    TestBed.inject(CartStore).add({
      productId: 'p1',
      name: 'Widget',
      thumbnailUrl: null,
      amount: 10,
      currency: 'EUR',
      publishedAt: '2026-09-10T00:00:00Z',
      quantityAvailable: null,
      unit: 'C62',
      quantityStep: 1,
    });
    TestBed.inject(CheckoutHandoff).set('GBP');

    navigate = vi.fn(async () => true);
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(navigate as never);

    fixture = TestBed.createComponent(CheckoutPage);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  }

  /** Asks for a quote of the form as it stands, and answers it. */
  function getQuote(overrides: Partial<OrderQuote> = {}): void {
    expect(fixture.componentInstance.quote.ask()).toBe(true);
    controller.expectOne(QUOTE).flush(quoted(overrides));
  }

  // The Ionic chunks of the page's first render load here and not under the
  // cases: one that lands mid-file renders the hosts of every case before it
  // inside the case then running, which is seconds of work against its 5 s.
  beforeAll(async () => {
    mount();
    await hydrated(fixture.nativeElement, 50_000);
    TestBed.resetTestingModule();
  }, 60_000);

  beforeEach(async () => {
    mount();
    await fixture.whenStable();

    fixture.componentInstance.form.setValue(validAddress);
    getQuote();
  });

  afterEach(() => {
    // The page asks for a saved address whenever somebody is signed in, and a read
    // left open would fail `verify()`, so it is answered as for a buyer with none
    // saved. Reads only: an unexpected PUT is a failure `verify()` should report.
    for (const read of controller.match((r) => r.url === SAVED && r.method === 'GET')) {
      read.flush(null, { status: 404, statusText: 'Not Found' });
    }
    controller.verify();
  });

  it('sends the cart as items and the address as five fields with line2 null when blank', () => {
    fixture.componentInstance.placeOrder();

    const body = controller.expectOne('http://localhost:5000/api/v1/orders').request.body;

    expect(body.items).toEqual([{ productId: 'p1', quantity: 1 }]);
    expect(body.shippingAddress).toEqual({
      line1: '1 Example Street',
      line2: null,
      city: 'Doha',
      postalCode: '00000',
      country: 'QA',
    });
    expect(body.currency).toBe('GBP');
  });

  it('reuses the same commandId when a 5xx is retried, so the retry is a replay', async () => {
    fixture.componentInstance.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await fixture.whenStable();

    fixture.componentInstance.placeOrder();
    const second = controller.expectOne('http://localhost:5000/api/v1/orders');

    expect(second.request.body.commandId).toBe(firstId);
    second.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    // The success schedules change detection and `CartStore`'s persistence
    // effect, which would otherwise be left to whichever test runs next.
    await fixture.whenStable();
  });

  it('releases an order nobody answers, shows the retry banner and keeps the id (#697)', () => {
    const page = fixture.componentInstance;

    vi.useFakeTimers();
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS);
    vi.useRealTimers();
    fixture.detectChanges();

    expect(first.cancelled).toBe(true);
    expect(page.submitting()).toBe(false);
    expect(page.error()?.kind).toBe('retry');
    expect(fixture.nativeElement.querySelector('app-error-banner [data-kind="retry"]')).not.toBeNull();

    page.placeOrder();
    const second = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(second.request.body.commandId).toBe(first.request.body.commandId);
    second.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
  });

  it('mints a new commandId after the form is edited following a validation failure', async () => {
    fixture.componentInstance.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;
    first.flush(
      { status: 400, errors: { 'ShippingAddress.PostalCode': ['Not a postal code.'] } },
      { status: 400, statusText: 'Bad Request' },
    );
    await fixture.whenStable();

    fixture.componentInstance.form.controls.postalCode.setValue('12345');
    getQuote();
    fixture.componentInstance.placeOrder();

    const second = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(second.request.body.commandId).not.toBe(firstId);
    second.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('treats command.already_committed as success pending confirmation and moves on', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush(
        { status: 409, code: 'command.already_committed', detail: 'Already applied.' },
        { status: 409, statusText: 'Conflict' },
      );
    await fixture.whenStable();

    // No order id came back, so the placed page is given the sentinel.
    expect(navigate).toHaveBeenCalledWith(['/tabs/cart/placed', 'already-committed']);
    expect(TestBed.inject(CartStore).isEmpty()).toBe(true);
    expect(fixture.componentInstance.identity.isSpent()).toBe(true);
  });

  it('on command.id_reused stays put with the edited address, and spends the basket and the id', async () => {
    // How the platform comes to answer this: the first attempt committed though
    // its reply was a failure, and the edited form goes out under the held id.
    fixture.componentInstance.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await fixture.whenStable();

    fixture.componentInstance.form.controls.postalCode.setValue('12345');
    getQuote();
    fixture.componentInstance.placeOrder();
    const second = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(second.request.body.commandId).toBe(firstId);
    second.flush(
      { status: 409, code: 'command.id_reused', detail: 'Already used for a different request.' },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    fixture.detectChanges();

    // The placed page would say that the edited order was placed, and the one
    // placed is the earlier.
    expect(navigate).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error()?.kind).toBe('idReused');
    expect(fixture.componentInstance.form.controls.postalCode.value).toBe('12345');
    expect(fixture.nativeElement.textContent).toContain('any changes you made since were not applied');

    // The earlier order exists, so its basket is spent as on a 200, and this
    // form cannot send again: under the old id it meets the same refusal, and
    // under a new one it would be a second order.
    expect(TestBed.inject(CartStore).isEmpty()).toBe(true);
    expect(TestBed.inject(CheckoutHandoff).currency()).toBeNull();
    expect(fixture.componentInstance.identity.isSpent()).toBe(true);

    const place = [...fixture.nativeElement.querySelectorAll('ion-button')].find(
      (el: HTMLElement) => el.textContent?.trim() === 'Place order',
    );
    expect(place.disabled).toBe(true);

    fixture.componentInstance.placeOrder();
    controller.expectNone('http://localhost:5000/api/v1/orders');
  });

  it('does not navigate on request.in_progress — the first attempt is still running', async () => {
    fixture.componentInstance.placeOrder();
    const request = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = request.request.body.commandId;

    request.flush(
      { status: 409, code: 'request.in_progress', detail: 'Already in progress. Retry.' },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();

    expect(navigate).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error()?.kind).toBe('inProgress');
    // Nothing is decided yet, so the basket and the id stay. A page that went by
    // the 409 alone would spend both, as on `command.already_committed`.
    expect(TestBed.inject(CartStore).isEmpty()).toBe(false);
    expect(fixture.componentInstance.identity.current()).toBe(firstId);
  });

  it('takes the ordered goods from the cart and navigates to the order on success', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    expect(TestBed.inject(CartStore).isEmpty()).toBe(true);
    // The currency goes with the basket it was chosen for.
    expect(TestBed.inject(CheckoutHandoff).currency()).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/tabs/cart/placed', '44444444-4444-4444-4444-444444444444']);
  });

  describe('goods added while an order is out (#1001)', () => {
    const ORDERS = 'http://localhost:5000/api/v1/orders';
    const add = (productId: string): boolean =>
      TestBed.inject(CartStore).add({
        productId,
        name: 'Widget',
        thumbnailUrl: null,
        amount: 10,
        currency: 'EUR',
        publishedAt: '2026-09-10T00:00:00Z',
        quantityAvailable: null,
        unit: 'C62',
        quantityStep: 1,
      });
    const left = () =>
      TestBed.inject(CartStore)
        .lines()
        .map(({ productId, quantity }) => [productId, quantity]);
    const place = () => {
      expect(fixture.componentInstance.placeOrder()).toBe(true);
      return controller.expectOne(ORDERS);
    };
    const conflict = (code: string) =>
      [
        { status: 409, code },
        { status: 409, statusText: 'Conflict' },
      ] as const;
    const serverError = [
      { title: 'Server error', status: 500 },
      { status: 500, statusText: 'Error' },
    ] as const;

    it('stay in the cart when the order goes through', () => {
      const order = place();
      add('p1');
      add('p2');

      order.flush('44444444-4444-4444-4444-444444444444');

      expect(left()).toEqual([
        ['p1', 1],
        ['p2', 1],
      ]);
      expect(TestBed.inject(CheckoutHandoff).currency()).toBeNull();
    });

    it('stay in the cart on command.already_committed', () => {
      const order = place();
      add('p2');

      order.flush(...conflict('command.already_committed'));

      expect(left()).toEqual([['p2', 1]]);
    });

    it.each(['command.id_reused', 'command.already_committed'])(
      'stay when a retry that holds them too meets %s, since the order placed is the earlier one',
      (code) => {
        place().flush(...serverError);
        add('p2');
        getQuote();

        place().flush(...conflict(code));

        expect(left()).toEqual([['p2', 1]]);
      },
    );

    it.each([
      ['another command.id_reused', conflict('command.id_reused')],
      ['command.already_committed', conflict('command.already_committed')],
    ])('are not taken again when a second press is answered %s', (_, second) => {
      place().flush(...serverError);
      TestBed.inject(CartStore).setQuantity('p1', 3);
      getQuote();
      fixture.componentInstance.placeOrder();
      fixture.componentInstance.placeOrder();
      const [one, two] = controller.match(ORDERS);

      one.flush(...conflict('command.id_reused'));
      two.flush(...second);

      expect(left()).toEqual([['p1', 2]]);
    });

    it("are not taken again when the placed order's own answer lands after command.id_reused", () => {
      const order = place();
      TestBed.inject(CartStore).setQuantity('p1', 3);
      getQuote();
      place().flush(...conflict('command.id_reused'));

      order.flush('44444444-4444-4444-4444-444444444444');

      expect(left()).toEqual([['p1', 2]]);
    });

    it('are taken when the order that held them is the one placed, an earlier one having been refused', () => {
      place().flush({ status: 422, code: 'order.rule' }, { status: 422, statusText: 'Unprocessable Content' });
      add('p2');
      getQuote();
      place().flush(...serverError);
      add('p3');
      getQuote();

      place().flush(...conflict('command.id_reused'));

      expect(left()).toEqual([['p3', 1]]);
    });
  });

  it('does not throw or send a second request if placeOrder() runs again after a success', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    // A press that lands before the navigation does. The form is still valid and
    // the new id is unspent, so only the missing quote can refuse it.
    expect(() => fixture.componentInstance.placeOrder()).not.toThrow();
    controller.expectNone('http://localhost:5000/api/v1/orders');
  });

  it('replays only after sign-in has actually completed, not merely been started', async () => {
    // Pending until the test settles it. A mock that resolves at once starts and
    // finishes the sign-in in the same instant, so a page that replayed as soon
    // as it had started one, with the token just refused, would pass too.
    let finishSignIn: () => void = () => undefined;
    signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));

    fixture.componentInstance.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;

    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone('http://localhost:5000/api/v1/orders');

    finishSignIn();
    await fixture.whenStable();

    const replay = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(replay.request.body.commandId).toBe(firstId);

    replay.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('does not replay when sign-in fails or is dismissed', async () => {
    // `NativeAuthStrategy` rejects when the buyer backs out of the system browser
    // or the code cannot be exchanged. A replay would carry the refused token.
    signIn.mockRejectedValue(new Error('Sign-in was dismissed before it completed.'));

    fixture.componentInstance.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    controller.expectNone('http://localhost:5000/api/v1/orders');
    expect(fixture.componentInstance.error()).not.toBeNull();
  });

  it('invokes sign-in on a 401 and replays the order under the same commandId', async () => {
    fixture.componentInstance.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;

    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();

    const replay = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(replay.request.body.commandId).toBe(firstId);

    replay.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('does not replay when somebody else completes the sign-in', async () => {
    // A native sign-in finished by another account, as on a shared device. Under
    // that subject the same command id is a new command, so a replay would be an
    // order on their account that they never pressed for.
    signIn.mockImplementation(async () => {
      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    });

    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone('http://localhost:5000/api/v1/orders');
    // The refused buyer's banner and address are not left for them either.
    fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBeNull();
    expect(fixture.componentInstance.form.controls.line1.value).toBe('');
  });

  it('starts the form again for a different subject: address, banner and id', async () => {
    const page = fixture.componentInstance;
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;
    // A 5xx, after which the id is held: an edit alone would not mint a new
    // one, so a new id below can only be the subject change's.
    first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await fixture.whenStable();
    expect(page.error()).not.toBeNull();

    // A native sign-out and somebody else's sign-in, with this page still on
    // the Cart tab's stack.
    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page.form.getRawValue()).toEqual({
      line1: '',
      line2: '',
      city: '',
      postalCode: '',
      country: '',
    });
    expect(page.error()).toBeNull();
    expect(page.identity.current()).not.toBe(firstId);

    const place = [...fixture.nativeElement.querySelectorAll('ion-button')].find(
      (el: HTMLElement) => el.textContent?.trim() === 'Place order',
    );
    expect(place.disabled).toBe(true);
  });

  it("drops the previous subject's field messages", async () => {
    const page = fixture.componentInstance;
    page.placeOrder();
    controller.expectOne('http://localhost:5000/api/v1/orders').flush(
      {
        title: 'One or more validation errors occurred.',
        status: 400,
        errors: { 'ShippingAddress.City': ['City is required.'] },
      },
      { status: 400, statusText: 'Bad Request' },
    );
    await fixture.whenStable();
    expect(page.fieldErrors().city).toEqual(['City is required.']);

    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.fieldErrors()).toEqual({});
  });

  it('keeps the form and the held id when the same buyer signs out and back in', async () => {
    const page = fixture.componentInstance;
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;
    // A 5xx: the order may have been placed, so the id is held and the retry
    // has to carry it.
    first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await fixture.whenStable();

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.form.getRawValue()).toEqual(validAddress);
    page.placeOrder();
    const retry = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(retry.request.body.commandId).toBe(firstId);
    retry.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('renders no form while nobody is signed in, and gives it back with its values and id to the owner (#159)', async () => {
    const page = fixture.componentInstance;
    const host: HTMLElement = fixture.nativeElement;
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('form')).not.toBeNull();

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host.querySelector('form')).toBeNull();
    expect(host.querySelector('ion-input')).toBeNull();
    expect(host.querySelector('[data-testid="order-summary"]')).toBeNull();
    expect(host.querySelector('app-error-banner')).toBeNull();
    expect(host.querySelector('[data-testid="signed-out"]')).not.toBeNull();

    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host.querySelector('[data-testid="signed-out"]')).toBeNull();
    expect(host.querySelector('form')).not.toBeNull();
    expect(page.form.getRawValue()).toEqual(validAddress);
    page.placeOrder();
    const retry = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(retry.request.body.commandId).toBe(firstId);
    retry.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('starts the form again when a different buyer signs in after a sign-out', async () => {
    const page = fixture.componentInstance;
    const firstId = page.identity.current();

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.form.getRawValue()).toEqual(validAddress);

    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.form.controls.line1.value).toBe('');
    expect(page.identity.current()).not.toBe(firstId);
  });

  it('drops a reply that lands once its buyer has signed out, and keeps their id', async () => {
    const page = fixture.componentInstance;
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    first.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    expect(navigate).not.toHaveBeenCalled();
    expect(TestBed.inject(CartStore).isEmpty()).toBe(false);
    expect(page.submitting()).toBe(false);

    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();
    page.placeOrder();
    const retry = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(retry.request.body.commandId).toBe(firstId);
    retry.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('holds the id through a dropped 5xx, so a later validation refusal does not release it', async () => {
    const page = fixture.componentInstance;
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');
    const firstId = first.request.body.commandId;

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
    await fixture.whenStable();
    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    page.form.controls.postalCode.setValue('refused');
    getQuote();
    page.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush(
        { status: 400, errors: { 'ShippingAddress.PostalCode': ['Not a postal code.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
    await fixture.whenStable();

    page.form.controls.postalCode.setValue('12345');
    getQuote();
    page.placeOrder();
    const third = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(third.request.body.commandId).toBe(firstId);
    third.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  describe('a second press while the first is out (#425)', () => {
    const refuseWithValidation = async (): Promise<void> => {
      fixture.componentInstance.placeOrder();
      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush(
          { status: 400, errors: { 'ShippingAddress.PostalCode': ['Not a postal code.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
      await fixture.whenStable();
    };

    it('holds the id through the second press’s validation refusal and the edit after it', async () => {
      const page = fixture.componentInstance;
      page.placeOrder();
      const slow = controller.expectOne('http://localhost:5000/api/v1/orders');
      const firstId = slow.request.body.commandId;

      page.form.controls.postalCode.setValue('refused');
      getQuote();
      await refuseWithValidation();

      page.form.controls.postalCode.setValue('12345');
      expect(page.identity.current()).toBe(firstId);
      getQuote();
      page.placeOrder();
      const third = controller.expectOne('http://localhost:5000/api/v1/orders');
      expect(third.request.body.commandId).toBe(firstId);

      slow.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      third.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();
    });

    it('retries under the first id when the request that was out then fails', async () => {
      const page = fixture.componentInstance;
      page.placeOrder();
      const slow = controller.expectOne('http://localhost:5000/api/v1/orders');
      const firstId = slow.request.body.commandId;

      page.form.controls.postalCode.setValue('refused');
      getQuote();
      await refuseWithValidation();
      page.form.controls.postalCode.setValue('12345');

      slow.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      getQuote();
      page.placeOrder();
      const retry = controller.expectOne('http://localhost:5000/api/v1/orders');
      expect(retry.request.body.commandId).toBe(firstId);
      retry.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();
    });

    it('shows nothing of a reply that lands after its id has been spent by a success', async () => {
      const page = fixture.componentInstance;
      page.placeOrder();
      page.placeOrder();
      const [first, second] = controller.match('http://localhost:5000/api/v1/orders');

      first.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();
      const fresh = page.identity.current();

      second.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      expect(page.error()).toBeNull();
      expect(page.submitting()).toBe(false);
      expect(page.identity.current()).toBe(fresh);
      expect(navigate).toHaveBeenCalledTimes(1);
    });
  });

  it("does not take another buyer's sign-in for a late 401's refused subject", async () => {
    const page = fixture.componentInstance;
    page.placeOrder();
    const first = controller.expectOne('http://localhost:5000/api/v1/orders');

    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).not.toHaveBeenCalled();
    expect(page.error()).toBeNull();
    expect(page.submitting()).toBe(false);
    controller.expectNone('http://localhost:5000/api/v1/orders');
  });

  it('keeps the form while the same subject stays signed in', async () => {
    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.componentInstance.form.getRawValue()).toEqual(validAddress);
  });

  it('does not loop when the replay is refused with another 401', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    // The replay is refused too. Sign-in is offered again, because a 401 always
    // means the caller must authenticate, but the one replay is spent.
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone('http://localhost:5000/api/v1/orders');
  });

  it('keeps the one replay when an earlier sign-in was dismissed and sent nothing (#157)', async () => {
    signIn.mockRejectedValueOnce(new Error('Sign-in was dismissed before it completed.'));

    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    controller.expectNone('http://localhost:5000/api/v1/orders');

    // The buyer presses again, is refused again, and this time completes the sign-in.
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne('http://localhost:5000/api/v1/orders');
  });

  it('replays once when two presses are refused with a 401 before one sign-in resolves (#533)', async () => {
    const releases: (() => void)[] = [];
    signIn.mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));

    fixture.componentInstance.placeOrder();
    fixture.componentInstance.placeOrder();
    const [first, second] = controller.match('http://localhost:5000/api/v1/orders');
    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    second.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    // Both refusals landed with the replay unspent; each sign-in then resolves.
    expect(releases).toHaveLength(2);
    releases.forEach((release) => release());
    await fixture.whenStable();

    const replays = controller.match('http://localhost:5000/api/v1/orders');
    expect(replays).toHaveLength(1);
    // The second sign-in sends nothing, and the replay it would have sent is out.
    expect(fixture.componentInstance.error()).toBeNull();
    replays[0].flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('a sign-in that returns into an open window sends no replay and keeps the one replay (#584)', async () => {
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    signIn.mockImplementationOnce(async () =>
      window.open({
        kind: 'rateLimited',
        title: 'Too many requests',
        detail: null,
        retryAfterSeconds: 30,
      }),
    );

    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone('http://localhost:5000/api/v1/orders');
    // The stale sign-in banner gives way to the window's own.
    expect(fixture.componentInstance.error()).toBeNull();
    expect(fixture.componentInstance.rateLimit.refusal()?.kind).toBe('rateLimited');

    // The bound was not spent on a send that never happened: once the window
    // closes, a second refusal is still replayed.
    window.close();
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne('http://localhost:5000/api/v1/orders');
  });

  it('says an order was not sent when its quote went while the sign-in was pending', async () => {
    const url = 'http://localhost:5000/api/v1/orders';
    const unauthorized = { status: 401, statusText: 'Unauthorized' };
    // The basket changes from another tab, and the quote goes with it.
    signIn.mockImplementationOnce(async () => TestBed.inject(CartStore).setQuantity('p1', 2));

    fixture.componentInstance.placeOrder();
    controller.expectOne(url).flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await fixture.whenStable();

    controller.expectNone(url);
    // Place order is disabled without a quote, so the line must not say to press it.
    expect(fixture.componentInstance.error()).toMatchObject({
      title: 'That was not sent.',
      detail: null,
    });

    // Nothing was sent, so the one replay is still owed under the next quote.
    getQuote({ total: 20, upperBound: 20 });
    fixture.componentInstance.placeOrder();
    controller.expectOne(url).flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await fixture.whenStable();
    controller.expectOne(url);
  });

  it('disables Place order while a 429 window is open', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Too many requests', status: 429 }, { status: 429, statusText: 'Too Many Requests' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.rateLimit.blocked()).toBe(true);

    const place = [...fixture.nativeElement.querySelectorAll('ion-button')].find(
      (el: HTMLElement) => el.textContent?.trim() === 'Place order',
    );
    expect(place.disabled).toBe(true);
  });

  it('surfaces field errors keyed as the backend keyed them', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush(
        { status: 400, errors: { 'ShippingAddress.City': ['City is required.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
    await fixture.whenStable();

    expect(fixture.componentInstance.error()?.fields).toEqual({
      'ShippingAddress.City': ['City is required.'],
    });
  });

  describe('per-field messages, the summary and the busy state', () => {
    const refuse = async (errors: Record<string, string[]>) => {
      fixture.componentInstance.placeOrder();
      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush(
          { title: 'One or more validation errors occurred.', status: 400, errors },
          { status: 400, statusText: 'Bad Request' },
        );
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const notes = (field: string): string[] =>
      [...fixture.nativeElement.querySelectorAll(`.field-error[data-field="${field}"]`)].map(
        (el: HTMLElement) => el.textContent?.trim() ?? '',
      );

    it('puts each address message under its control and keeps the rest in the banner', async () => {
      await refuse({
        'ShippingAddress.City': ['City is required.'],
        'ShippingAddress.Country': ["'Country' is not in the correct format."],
        Items: ['An order cannot contain more than 100 items.'],
      });

      expect(notes('city')).toEqual(['City is required.']);
      expect(notes('country')).toEqual(["'Country' is not in the correct format."]);
      expect(fixture.componentInstance.bannerError()?.fields).toEqual({
        Items: ['An order cannot contain more than 100 items.'],
      });
    });

    it('keeps the banner title when every message landed on a control', async () => {
      await refuse({ 'ShippingAddress.City': ['City is required.'] });

      const banner = fixture.componentInstance.bannerError();
      expect(banner?.title).toBe('One or more validation errors occurred.');
      expect(banner?.fields).toBeUndefined();
    });

    it('drops a field message when that field is edited, and only that one', async () => {
      await refuse({
        'ShippingAddress.City': ['City is required.'],
        'ShippingAddress.PostalCode': ['Too long.'],
      });

      fixture.componentInstance.form.controls.city.setValue('Lusail');
      fixture.detectChanges();

      expect(notes('city')).toEqual([]);
      expect(notes('postalCode')).toEqual(['Too long.']);
    });

    it('is busy from the tap to the answer, says so on the button, and leaves it live', async () => {
      fixture.componentInstance.placeOrder();
      fixture.detectChanges();

      expect(fixture.componentInstance.submitting()).toBe(true);
      const button = [...fixture.nativeElement.querySelectorAll('ion-button')].find(
        (el: HTMLElement) => el.getAttribute('type') === 'submit',
      );
      expect(button.textContent).toContain('Placing order');
      // The busy state is not a guard: a double-click while the request is
      // out still reaches the platform, which answers it with
      // request.in_progress (client-architecture.md §4).
      expect(button.disabled).toBe(false);

      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      expect(fixture.componentInstance.submitting()).toBe(false);
    });

    it('stays busy until the last of two double-clicked requests is answered', async () => {
      fixture.componentInstance.placeOrder();
      fixture.componentInstance.placeOrder();
      const [first, second] = controller.match('http://localhost:5000/api/v1/orders');
      expect(second).toBeDefined();

      first.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();
      expect(fixture.componentInstance.submitting()).toBe(true);

      second.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();
      expect(fixture.componentInstance.submitting()).toBe(false);
    });

    it('summarises the quote it will order against, as the BFF priced it', () => {
      // Three figures that differ, none the product or sum of the others: the
      // beforeEach quote's 10 / 10 / 10 would let a deleted Total row, or one
      // the client added up, pass unseen.
      const [line] = quoted().lines;
      getQuote({
        lines: [{ ...line, quantity: 2, lineTotal: 7, discount: 3, tax: 2 }],
        charges: [{ kind: 'delivery', amount: 5, discount: 0, tax: 0 }],
        subtotal: 31,
        discount: 4,
        chargesTotal: 5,
        tax: 6,
        total: 99,
        upperBound: 99,
      });
      fixture.detectChanges();
      const list: HTMLElement = fixture.nativeElement.querySelector('[data-testid="order-summary"]');
      const summary: string = (list?.textContent ?? '').replace(/\s+/g, ' ');

      expect(summary).toContain('Widget');
      expect(summary).toContain('2 × £10.00 = £7.00');
      expect(summary).not.toContain('£20.00');

      const rows = [...list.querySelectorAll('ion-item')].map((item) =>
        (item.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
      expect(rows.find((row) => row.startsWith('Total'))?.replace(/\s/g, '')).toBe('Total£99.00');
      expect(rows[0]).toContain('Discount −£3.00');
      expect(rows[0]).toContain('Tax £2.00');
      expect(rows.slice(1, 5)).toEqual([
        'Items£31.00',
        'Delivery£5.00',
        'Discount−£4.00',
        'Tax, included in the prices£6.00',
      ]);
    });

    it('chooses the country from a select of codes, sending the code', () => {
      const select: HTMLSelectElement = fixture.nativeElement.querySelector('#checkout-country');
      const qatar = [...select.options].find((o) => o.value === 'QA');

      expect(qatar?.textContent?.trim()).toBe('Qatar');
      expect(select.value).toBe('QA');

      // View to model: the beforeEach value only proves the other direction.
      select.value = 'GB';
      select.dispatchEvent(new Event('change'));

      expect(fixture.componentInstance.form.controls.country.value).toBe('GB');
    });
  });

  describe('the saved address (#109)', () => {
    it('holds the read while the authenticated window is open, and sends it once it closes (#572)', async () => {
      // The page built above has asked already; a second one is built inside the window.
      controller.expectOne(SAVED).flush(null, { status: 404, statusText: 'Not Found' });
      const authenticated = TestBed.inject(RateLimitWindows).forPartition('authenticated');
      authenticated.open({ kind: 'rateLimited', title: 'Too many', detail: null, retryAfterSeconds: 30 });

      const second = TestBed.createComponent(CheckoutPage);
      second.detectChanges();
      await second.whenStable();
      controller.expectNone(SAVED);

      authenticated.close();
      await second.whenStable();
      controller.expectOne(SAVED).flush(savedAddress);
      await second.whenStable();

      expect(second.componentInstance.form.getRawValue()).toEqual(savedAddress);
    });

    /** Starts from an empty form, as the page does when nothing has been typed. */
    function pristine(): void {
      fixture.componentInstance.form.reset();
    }

    it('asks for it once somebody is signed in, and fills the empty form from it', async () => {
      pristine();
      const read = controller.expectOne(SAVED);
      expect(read.request.method).toBe('GET');
      read.flush(savedAddress);
      await fixture.whenStable();

      expect(fixture.componentInstance.form.getRawValue()).toEqual(savedAddress);
      expect(fixture.componentInstance.form.valid).toBe(true);
    });

    it('sends the prefilled address as the order’s, with no edit needed', async () => {
      pristine();
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();

      getQuote();
      fixture.componentInstance.placeOrder();

      expect(controller.expectOne('http://localhost:5000/api/v1/orders').request.body.shippingAddress).toEqual(
        savedAddress,
      );
    });

    it('fills a saved address with no second line as an empty one', async () => {
      pristine();
      controller.expectOne(SAVED).flush({ ...savedAddress, line2: null });
      await fixture.whenStable();

      expect(fixture.componentInstance.form.controls.line2.value).toBe('');
    });

    it('does not announce the prefill as an edit, so it leaves the command id alone', async () => {
      const page = fixture.componentInstance;
      page.placeOrder();
      const first = controller.expectOne('http://localhost:5000/api/v1/orders');
      const firstId = first.request.body.commandId;
      first.flush(
        { status: 400, errors: { 'ShippingAddress.PostalCode': ['Not a postal code.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
      await fixture.whenStable();

      // The read lands after a refusal. Were it an edit it would mint a fresh id.
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();
      getQuote();
      page.placeOrder();

      const second = controller.expectOne('http://localhost:5000/api/v1/orders');
      expect(second.request.body.commandId).toBe(firstId);
      second.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();
    });

    it('never replaces an address the buyer has begun to type', async () => {
      const page = fixture.componentInstance;
      page.form.controls.line1.setValue('Typed Street');
      page.form.controls.line1.markAsDirty();

      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();

      expect(page.form.controls.line1.value).toBe('Typed Street');
      expect(page.form.controls.city.value).toBe('Doha');
    });

    it('leaves the form empty and usable when none is saved', async () => {
      pristine();
      controller.expectOne(SAVED).flush(null, { status: 404, statusText: 'Not Found' });
      await fixture.whenStable();

      expect(fixture.componentInstance.form.getRawValue()).toEqual({
        line1: '',
        line2: '',
        city: '',
        postalCode: '',
        country: '',
      });
    });

    it('leaves the form as it was when the read fails, and says nothing about it', async () => {
      pristine();
      controller.expectOne(SAVED).flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fixture.componentInstance.form.controls.line1.value).toBe('');
      expect(fixture.componentInstance.error()).toBeNull();
    });

    it('drops a read that lands after the session moved to somebody else', async () => {
      pristine();
      const [mine] = controller.match(SAVED);
      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
      fixture.detectChanges();
      await fixture.whenStable();

      mine.flush(savedAddress);
      await fixture.whenStable();

      expect(fixture.componentInstance.form.controls.line1.value).toBe('');
    });

    it('asks again for the next buyer, whose form was started again', async () => {
      pristine();
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();

      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(fixture.componentInstance.form.controls.line1.value).toBe('');

      controller.expectOne(SAVED).flush({ ...savedAddress, line1: '1 Other Lane' });
      await fixture.whenStable();

      expect(fixture.componentInstance.form.controls.line1.value).toBe('1 Other Lane');
    });

    it('takes a prefilled address out of the form when the session ends, because it is not kept after sign-out', async () => {
      const page = fixture.componentInstance;
      pristine();
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();
      expect(page.form.controls.line1.value).toBe('9 Saved Road');

      user.set(null);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(page.form.getRawValue()).toEqual({
        line1: '',
        line2: '',
        city: '',
        postalCode: '',
        country: '',
      });
    });

    it('asks again when the same buyer signs back in, and prefills the empty form', async () => {
      const page = fixture.componentInstance;
      pristine();
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();
      user.set(null);
      fixture.detectChanges();
      await fixture.whenStable();

      user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
      fixture.detectChanges();
      await fixture.whenStable();
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();

      expect(page.form.getRawValue()).toEqual(savedAddress);
    });

    it('keeps what the buyer typed when the session ends, as the form keeps its values for the owner', async () => {
      const page = fixture.componentInstance;
      pristine();
      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();
      page.form.controls.line1.setValue('Typed Street');
      page.form.controls.line1.markAsDirty();

      user.set(null);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(page.form.controls.line1.value).toBe('Typed Street');
    });

    it('saves the address after the order is placed, when the buyer asked', async () => {
      const page = fixture.componentInstance;
      page.saveAddress.setValue(true);
      page.placeOrder();
      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();

      const put = controller.expectOne((r) => r.url === SAVED && r.method === 'PUT');
      expect(put.request.body).toEqual({ ...validAddress, line2: null });
      put.flush({ ...validAddress, line2: null });
    });

    it('does not save it when the buyer did not ask', async () => {
      fixture.componentInstance.placeOrder();
      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();

      expect(controller.match((r) => r.url === SAVED && r.method === 'PUT')).toEqual([]);
    });

    it('does not save an address the order was refused with', async () => {
      const page = fixture.componentInstance;
      page.saveAddress.setValue(true);
      page.placeOrder();
      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      expect(controller.match((r) => r.url === SAVED && r.method === 'PUT')).toEqual([]);
    });

    it('keeps the order placed when saving the address fails', async () => {
      const page = fixture.componentInstance;
      page.saveAddress.setValue(true);
      page.placeOrder();
      controller
        .expectOne('http://localhost:5000/api/v1/orders')
        .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();

      controller
        .expectOne((r) => r.url === SAVED && r.method === 'PUT')
        .flush(null, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      expect(navigate).toHaveBeenCalledWith(['/tabs/cart/placed', '44444444-4444-4444-4444-444444444444']);
      expect(page.error()).toBeNull();
    });

    it('is a checkbox beside the address, off until the buyer turns it on', () => {
      const box: HTMLInputElement = fixture.nativeElement.querySelector('#checkout-save-address');

      expect(box.type).toBe('checkbox');
      expect(box.checked).toBe(false);
      expect(fixture.nativeElement.querySelector('label[for="checkout-save-address"]')?.textContent).toContain(
        'Save this address',
      );

      box.click();

      expect(fixture.componentInstance.saveAddress.value).toBe(true);
    });
  });

  it('says it was not sent when a completed sign-in sends no replay, the bound being spent (#599, #610)', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    // The second sign-in completed and sent nothing, so "Sign in to continue."
    // must give way to a banner that says so.
    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone('http://localhost:5000/api/v1/orders');
    expect(fixture.componentInstance.error()).toMatchObject({
      kind: 'retry',
      title: 'That was not sent.',
    });
  });

  it('says it was not sent while the only order out is one it will drop (#727)', async () => {
    const url = 'http://localhost:5000/api/v1/orders';
    const unauthorized = () =>
      controller
        .expectOne(url)
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    fixture.componentInstance.placeOrder();
    const stranded = controller.expectOne(url);
    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.form.setValue(validAddress);
    getQuote();

    fixture.componentInstance.placeOrder();
    unauthorized();
    await fixture.whenStable();
    unauthorized(); // the one replay, refused again
    await fixture.whenStable();

    controller.expectNone(url);
    expect(fixture.componentInstance.error()).toMatchObject({ title: 'That was not sent.' });
    // The order that will be dropped is still out, so the button stays busy.
    expect(fixture.componentInstance.submitting()).toBe(true);
    stranded.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  describe('what may change after the order is placed', () => {
    const ORDERS = 'http://localhost:5000/api/v1/orders';
    const select = (): HTMLSelectElement => fixture.nativeElement.querySelector('#checkout-substitution');
    const choose = (policy: string): void => {
      select().value = policy;
      select().dispatchEvent(new Event('change'));
    };
    const place = () => {
      fixture.componentInstance.placeOrder();
      return controller.expectOne(ORDERS);
    };

    it('asks before replacing a product unless the buyer says otherwise', () => {
      expect(select().value).toBe('ask');
      expect(place().request.body.substitution).toBe('ask');
    });

    it.each(['allow', 'refuse'])('sends the policy the buyer chose: %s', (policy) => {
      choose(policy);

      expect(place().request.body.substitution).toBe(policy);
    });

    it('takes a changed policy for an edit, so a refused order goes out under a new id', async () => {
      const first = place();
      first.flush(
        { status: 400, errors: { Substitution: ['Not a known substitution policy.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
      await fixture.whenStable();

      choose('refuse');

      expect(place().request.body.commandId).not.toBe(first.request.body.commandId);
    });

    it('does not hold back the saved address when it was chosen first', async () => {
      fixture.componentInstance.form.reset();
      choose('allow');

      controller.expectOne(SAVED).flush(savedAddress);
      await fixture.whenStable();

      expect(fixture.componentInstance.form.controls.city.value).toBe('Leeds');
    });

    it('starts again at the default for a different buyer', async () => {
      choose('allow');

      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
      await fixture.whenStable();

      expect(fixture.componentInstance.substitution.value).toBe('ask');
    });

    it('says the most the order may come to, only where that is above the total', () => {
      const upTo = (): HTMLElement | null => fixture.nativeElement.querySelector('[data-testid="up-to"]');
      expect(upTo()).toBeNull();

      getQuote({
        lines: [
          {
            productId: 'p1',
            productName: 'Apples',
            unit: 'KGM',
            quantity: 1.2,
            unitPrice: 3,
            lineTotal: 3.6,
            discount: 0,
            tax: 0,
          },
        ],
        total: 3.6,
        upperBound: 3.96,
      });
      fixture.detectChanges();

      expect(upTo()?.textContent).toContain('£3.96');
      const summary = fixture.nativeElement.querySelector('[data-testid="order-summary"]');
      expect(summary.textContent.replace(/\s+/g, ' ')).toContain('1.2 kg × £3.00 = £3.60');
    });
  });

  describe('the quote (#845)', () => {
    const ORDERS = 'http://localhost:5000/api/v1/orders';
    const page = () => fixture.componentInstance;
    const button = (label: string): (HTMLElement & { disabled: boolean }) | undefined =>
      [...fixture.nativeElement.querySelectorAll('ion-button')].find(
        (el: HTMLElement) => el.textContent?.trim() === label,
      );
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const changedNote = (): HTMLElement | null => fixture.nativeElement.querySelector('[data-testid="total-changed"]');
    const refuseTotal = async () => {
      page().placeOrder();
      const order = controller.expectOne(ORDERS);
      order.flush(
        {
          title: 'Unprocessable',
          status: 422,
          code: 'order.total_changed',
          detail: 'The order now costs 12.00 GBP, and at most 13.00 GBP.',
        },
        { status: 422, statusText: 'Unprocessable' },
      );
      await settle();
      return order.request.body;
    };

    it('asks for what the order would hold, the trimmed code included', () => {
      page().code.setValue('  SPRING  ');
      page().quote.ask();

      const request = controller.expectOne(QUOTE).request;
      expect(request.method).toBe('POST');
      expect(request.body).toEqual({
        items: [{ productId: 'p1', quantity: 1 }],
        shippingAddress: { ...validAddress, line2: null },
        currency: 'GBP',
        codes: ['SPRING'],
      });
    });

    it('places the order it priced, with the figures the buyer was shown', () => {
      page().code.setValue('SPRING');
      getQuote({ total: 8, upperBound: 9 });
      page().placeOrder();

      expect(controller.expectOne(ORDERS).request.body).toMatchObject({
        codes: ['SPRING'],
        quotedTotal: 8,
        quotedUpperBound: 9,
        currency: 'GBP',
      });
    });

    it.each([
      ['the address', () => page().form.controls.city.setValue('Lusail')],
      ['the code', () => page().code.setValue('SPRING')],
      ['the basket, from another screen', () => TestBed.inject(CartStore).setQuantity('p1', 2)],
    ])('stands until %s changes, and then nothing is placed on it', async (_, change) => {
      expect(page().quote.current()).not.toBeNull();

      change();
      await settle();

      expect(page().quote.current()).toBeNull();
      expect(button('Place order')?.disabled).toBe(true);
      expect(page().placeOrder()).toBe(false);
    });

    it.each([
      ['the address', () => page().form.controls.city.setValue('Lusail')],
      ['the basket', () => TestBed.inject(CartStore).setQuantity('p1', 2)],
    ])('does not take a reply for %s as it was before', (_, change) => {
      page().quote.ask();
      const request = controller.expectOne(QUOTE);
      change();
      request.flush(quoted());

      expect(page().quote.current()).toBeNull();
      expect(page().quote.asking()).toBe(false);
    });

    it('keeps the newer quote when an older reply lands after it', () => {
      page().quote.ask();
      page().quote.ask();
      const [older, newer] = controller.match(QUOTE);
      newer.flush(quoted({ total: 20 }));
      older.flush({ title: 'Down', status: 500 }, { status: 500, statusText: 'Error' });

      expect(page().quote.current()?.total).toBe(20);
      expect(page().error()).toBeNull();
    });

    it('cannot be asked for until the address is whole', async () => {
      page().form.controls.city.setValue('');
      await settle();

      expect(button('Get quote')?.disabled).toBe(true);
      expect(page().quote.ask()).toBe(false);
      controller.expectNone(QUOTE);
    });

    it('shows a refused code in the platform’s words, and a quote without it clears them', async () => {
      page().code.setValue('NOPE');
      page().quote.ask();
      controller
        .expectOne(QUOTE)
        .flush(
          { title: 'Unprocessable', status: 422, code: 'order.code_unknown', detail: 'The code NOPE is not known.' },
          { status: 422, statusText: 'Unprocessable' },
        );
      await settle();
      expect(fixture.nativeElement.querySelector('app-error-banner').textContent).toContain(
        'The code NOPE is not known.',
      );
      expect(page().quote.current()).toBeNull();

      page().code.setValue('');
      getQuote();
      expect(page().error()).toBeNull();
    });

    it('puts a 400 on the address under its control, as the order’s is', async () => {
      page().quote.ask();
      controller
        .expectOne(QUOTE)
        .flush(
          { title: 'Invalid', status: 400, errors: { 'ShippingAddress.City': ['Too long.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
      await settle();

      expect(page().fieldErrors().city).toEqual(['Too long.']);
    });

    it('names a line by the cart where the quote has no name for it', () => {
      getQuote({ lines: [{ ...quoted().lines[0], productName: null }] });
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('[data-testid="order-summary"]').textContent).toContain('Widget');
    });

    it('shows the new figures when the total has changed, and waits to be told again', async () => {
      const first = await refuseTotal();
      // The old figures are gone while the new ones are on their way.
      expect(page().quote.current()).toBeNull();

      controller.expectOne(QUOTE).flush(quoted({ total: 12, upperBound: 13 }));
      await settle();

      expect(changedNote()).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="order-total"]').textContent).toContain('£12.00');
      expect(page().error()?.detail).toContain('now costs 12.00 GBP');
      expect(navigate).not.toHaveBeenCalled();
      controller.expectNone(ORDERS);

      page().placeOrder();
      const again = controller.expectOne(ORDERS);
      expect(again.request.body).toMatchObject({
        commandId: first.commandId,
        quotedTotal: 12,
        quotedUpperBound: 13,
      });
      again.flush('44444444-4444-4444-4444-444444444444');
      await settle();
      expect(navigate).toHaveBeenCalledOnce();
    });

    it('drops the note about a changed total once the order is priced anew', async () => {
      await refuseTotal();
      controller.expectOne(QUOTE).flush(quoted({ total: 12 }));
      getQuote();
      await settle();

      expect(changedNote()).toBeNull();
      expect(page().error()).toBeNull();
    });

    it('asks for no new figures into an open window, and leaves none standing', async () => {
      page().placeOrder();
      const order = controller.expectOne(ORDERS);
      TestBed.inject(RateLimitWindows).forPartition('authenticated').open({
        kind: 'rateLimited',
        title: '',
        detail: null,
        retryAfterSeconds: 30,
      });
      order.flush({ status: 422, code: 'order.total_changed' }, { status: 422, statusText: 'Unprocessable' });
      await settle();

      controller.expectNone(QUOTE);
      expect(page().quote.current()).toBeNull();
    });

    it('signs in on a 401 and asks once more', async () => {
      page().quote.ask();
      controller.expectOne(QUOTE).flush(null, { status: 401, statusText: 'Unauthorized' });
      await settle();

      expect(signIn).toHaveBeenCalledOnce();
      controller.expectOne(QUOTE).flush(quoted());
      expect(page().quote.current()).not.toBeNull();
      expect(page().error()).toBeNull();
    });

    it('clears the sign-in banner when the figures asked for again needed one', async () => {
      await refuseTotal();
      controller.expectOne(QUOTE).flush(null, { status: 401, statusText: 'Unauthorized' });
      await settle();
      controller.expectOne(QUOTE).flush(quoted({ total: 12 }));
      await settle();

      expect(page().error()).toBeNull();
      expect(changedNote()).not.toBeNull();
    });

    it('starts again for a different buyer, the code included', async () => {
      page().code.setValue('SPRING');
      page().quote.ask();
      const request = controller.expectOne(QUOTE);
      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
      await settle();
      request.flush(quoted());

      expect(page().code.value).toBe('');
      expect(page().quote.current()).toBeNull();
    });
  });
});
