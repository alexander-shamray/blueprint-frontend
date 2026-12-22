import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { WritableSignal, signal } from '@angular/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { CartPersistence } from '@core/cart/cart.persistence';
import { CartStore } from '@core/cart/cart.store';
import { CheckoutHandoff } from '@core/cart/checkout-handoff';
import { environment } from '@core/config/environment';
import { ENVIRONMENT } from '@core/config/environment.token';
import { RateLimitWindows } from '@core/errors/rate-limit';
import {
  REQUEST_TIMEOUT_MS,
  requestTimeoutInterceptor,
} from '@core/errors/request-timeout.interceptor';
import { hydrated } from '@shared/testing/hydrated';
import { CheckoutPage } from './checkout.page';

const validAddress = {
  line1: '1 Example Street', line2: '', city: 'Doha', postalCode: '00000', country: 'QA',
};

const SAVED = 'http://localhost:5000/bff/v1/saved-address';
const savedAddress = {
  line1: '9 Saved Road', line2: 'Flat 2', city: 'Leeds', postalCode: 'LS1 1AA', country: 'GB',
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
      username: 'demo', subject: 'subject-demo', permissions: ['orders:write'], expiresAt: 0,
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
      productId: 'p1', name: 'Widget', thumbnailUrl: null,
      amount: 10, currency: 'EUR', publishedAt: '2026-09-10T00:00:00Z', quantityAvailable: null,
      unit: 'C62', quantityStep: 1,
    });
    // Quoted in GBP where the cart line is listed in EUR: with one currency for
    // both, a page that read the cart's, or had `'EUR'` written in, would pass.
    TestBed.inject(CheckoutHandoff).set({
      currency: 'GBP',
      lines: [{
        productId: 'p1', name: 'Widget', amount: 10, quantity: 1, lineTotal: 10,
        unit: 'C62', quantityStep: 1,
      }],
      total: 10, authorisationAmount: 10, unpriced: [],
    });

    navigate = vi.fn(async () => true);
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(navigate as never);

    fixture = TestBed.createComponent(CheckoutPage);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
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
      line1: '1 Example Street', line2: null, city: 'Doha', postalCode: '00000', country: 'QA',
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
    expect(
      fixture.nativeElement.querySelector('app-error-banner [data-kind="retry"]'),
    ).not.toBeNull();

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
    fixture.componentInstance.placeOrder();

    const second = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(second.request.body.commandId).not.toBe(firstId);
    second.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('treats command.already_committed as success pending confirmation and moves on', async () => {
    fixture.componentInstance.placeOrder();
    controller.expectOne('http://localhost:5000/api/v1/orders').flush(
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
    expect(fixture.nativeElement.textContent).toContain(
      'any changes you made since were not applied',
    );

    // The earlier order exists, so its basket is spent as on a 200, and this
    // form cannot send again: under the old id it meets the same refusal, and
    // under a new one it would be a second order.
    expect(TestBed.inject(CartStore).isEmpty()).toBe(true);
    expect(TestBed.inject(CheckoutHandoff).quote()).toBeNull();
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

  it('clears the cart and navigates to the order on success', async () => {
    fixture.componentInstance.placeOrder();
    controller
      .expectOne('http://localhost:5000/api/v1/orders')
      .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    expect(TestBed.inject(CartStore).isEmpty()).toBe(true);
    // `quoteGuard` opens checkout on this, so a quote left here would let the
    // buyer back in with an empty cart.
    expect(TestBed.inject(CheckoutHandoff).quote()).toBeNull();
    expect(navigate).toHaveBeenCalledWith([
      '/tabs/cart/placed', '44444444-4444-4444-4444-444444444444',
    ]);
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
      line1: '', line2: '', city: '', postalCode: '', country: '',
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
    page.placeOrder();
    controller.expectOne('http://localhost:5000/api/v1/orders').flush(
      { status: 400, errors: { 'ShippingAddress.PostalCode': ['Not a postal code.'] } },
      { status: 400, statusText: 'Bad Request' },
    );
    await fixture.whenStable();

    page.form.controls.postalCode.setValue('12345');
    page.placeOrder();
    const third = controller.expectOne('http://localhost:5000/api/v1/orders');
    expect(third.request.body.commandId).toBe(firstId);
    third.flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  describe('a second press while the first is out (#425)', () => {
    const refuseWithValidation = async (): Promise<void> => {
      fixture.componentInstance.placeOrder();
      controller.expectOne('http://localhost:5000/api/v1/orders').flush(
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
      await refuseWithValidation();

      page.form.controls.postalCode.setValue('12345');
      expect(page.identity.current()).toBe(firstId);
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
      await refuseWithValidation();
      page.form.controls.postalCode.setValue('12345');

      slow.flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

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
    TestBed.inject(CheckoutHandoff).set({
      currency: 'GBP',
      lines: [{
        productId: 'p1', name: 'Widget', amount: 10, quantity: 2, lineTotal: 20,
        unit: 'C62', quantityStep: 1,
      }],
      total: 20, authorisationAmount: 20, unpriced: [],
    });
    fixture.componentInstance.placeOrder();
    controller.expectOne(url).flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await fixture.whenStable();
    controller.expectOne(url);
  });

  it('disables Place order while a 429 window is open', async () => {
    fixture.componentInstance.placeOrder();
    controller.expectOne('http://localhost:5000/api/v1/orders').flush(
      { title: 'Too many requests', status: 429 },
      { status: 429, statusText: 'Too Many Requests' },
    );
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
    controller.expectOne('http://localhost:5000/api/v1/orders').flush(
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
      controller.expectOne('http://localhost:5000/api/v1/orders').flush(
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

      controller.expectOne('http://localhost:5000/api/v1/orders').flush(
        { title: 'Server error', status: 500 },
        { status: 500, statusText: 'Error' },
      );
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
      TestBed.inject(CheckoutHandoff).set({
        currency: 'GBP',
        lines: [{
          productId: 'p1', name: 'Widget', amount: 10, quantity: 2, lineTotal: 7,
          unit: 'C62', quantityStep: 1,
        }],
        total: 99, authorisationAmount: 99, unpriced: [],
      });
      fixture.detectChanges();
      const list: HTMLElement =
        fixture.nativeElement.querySelector('[data-testid="order-summary"]');
      const summary: string = (list?.textContent ?? '').replace(/\s+/g, ' ');

      expect(summary).toContain('Widget');
      expect(summary).toContain('2 × £10.00 = £7.00');
      expect(summary).not.toContain('£20.00');

      const rows = [...list.querySelectorAll('ion-item')].map((item) =>
        (item.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
      expect(rows.find((row) => row.startsWith('Total'))?.replace(/\s/g, '')).toBe('Total£99.00');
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

      fixture.componentInstance.placeOrder();

      expect(controller.expectOne('http://localhost:5000/api/v1/orders').request.body
        .shippingAddress).toEqual(savedAddress);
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
        line1: '', line2: '', city: '', postalCode: '', country: '',
      });
    });

    it('leaves the form as it was when the read fails, and says nothing about it', async () => {
      pristine();
      controller.expectOne(SAVED).flush(
        { title: 'Server error', status: 500 },
        { status: 500, statusText: 'Error' },
      );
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
        line1: '', line2: '', city: '', postalCode: '', country: '',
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
      controller.expectOne('http://localhost:5000/api/v1/orders')
        .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();

      const put = controller.expectOne((r) => r.url === SAVED && r.method === 'PUT');
      expect(put.request.body).toEqual({ ...validAddress, line2: null });
      put.flush({ ...validAddress, line2: null });
    });

    it('does not save it when the buyer did not ask', async () => {
      fixture.componentInstance.placeOrder();
      controller.expectOne('http://localhost:5000/api/v1/orders')
        .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();

      expect(controller.match((r) => r.url === SAVED && r.method === 'PUT')).toEqual([]);
    });

    it('does not save an address the order was refused with', async () => {
      const page = fixture.componentInstance;
      page.saveAddress.setValue(true);
      page.placeOrder();
      controller.expectOne('http://localhost:5000/api/v1/orders')
        .flush({ title: 'Server error', status: 500 }, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      expect(controller.match((r) => r.url === SAVED && r.method === 'PUT')).toEqual([]);
    });

    it('keeps the order placed when saving the address fails', async () => {
      const page = fixture.componentInstance;
      page.saveAddress.setValue(true);
      page.placeOrder();
      controller.expectOne('http://localhost:5000/api/v1/orders')
        .flush('44444444-4444-4444-4444-444444444444', { status: 200, statusText: 'OK' });
      await fixture.whenStable();

      controller.expectOne((r) => r.url === SAVED && r.method === 'PUT')
        .flush(null, { status: 500, statusText: 'Error' });
      await fixture.whenStable();

      expect(navigate).toHaveBeenCalledWith(['/tabs/cart/placed', '44444444-4444-4444-4444-444444444444']);
      expect(page.error()).toBeNull();
    });

    it('is a checkbox beside the address, off until the buyer turns it on', () => {
      const box: HTMLInputElement = fixture.nativeElement.querySelector('#checkout-save-address');

      expect(box.type).toBe('checkbox');
      expect(box.checked).toBe(false);
      expect(fixture.nativeElement.querySelector('label[for="checkout-save-address"]')
        ?.textContent).toContain('Save this address');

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
    const select = (): HTMLSelectElement =>
      fixture.nativeElement.querySelector('#checkout-substitution');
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

    it("starts again at the default for a different buyer", async () => {
      choose('allow');

      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
      await fixture.whenStable();

      expect(fixture.componentInstance.substitution.value).toBe('ask');
    });

    it('says the most the order may come to, only where that is above the total', () => {
      const upTo = (): HTMLElement | null =>
        fixture.nativeElement.querySelector('[data-testid="up-to"]');
      expect(upTo()).toBeNull();

      TestBed.inject(CheckoutHandoff).set({
        currency: 'GBP',
        lines: [{
          productId: 'p1', name: 'Apples', amount: 3, quantity: 1.2, lineTotal: 3.6,
          unit: 'KGM', quantityStep: 0.1,
        }],
        total: 3.6, authorisationAmount: 3.96, unpriced: [],
      });
      fixture.detectChanges();

      expect(upTo()?.textContent).toContain('£3.96');
      const summary = fixture.nativeElement.querySelector('[data-testid="order-summary"]');
      expect(summary.textContent.replace(/\s+/g, ' ')).toContain('1.2 kg × £3.00 = £3.60');
    });
  });
});
