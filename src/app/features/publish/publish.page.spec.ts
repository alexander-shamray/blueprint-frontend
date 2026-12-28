import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { HttpRequest } from '@angular/common/http';
import { WritableSignal, signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { ALREADY_COMMITTED } from '@core/commands/command-id';
import { CatalogRefresh } from '@core/catalog/catalog-refresh';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { hydrated } from '@shared/testing/hydrated';
import { REENCODE_IMAGE } from './image-reencoder';
import { ImagePickError, ImageSource } from './image-source';
import { PublishPage } from './publish.page';

/**
 * The reads of the own list under the form, which are answered empty here. The
 * list is not swapped for a stub, because overriding the page's imports recompiles
 * it from metadata and its template's coverage goes with the compiled code.
 */
const isOwnList = (r: HttpRequest<unknown>) => r.url === 'http://localhost:5000/api/v1/catalog/products/mine';

const ISSUE = 'http://localhost:5000/bff/v1/product-images';
const STORE = 'http://127.0.0.1:8333/product-images/uploads/s/k.png?X-Amz-Signature=abc';
const GRANT = {
  uploadUrl: STORE,
  headers: { 'Content-Type': 'image/png', 'Content-Length': '4' },
  key: 'uploads/s/k.png',
  expiresAt: '2026-10-18T03:02:25Z',
};

describe('PublishPage', () => {
  let fixture: ComponentFixture<PublishPage>;
  let controller: HttpTestingController;
  let navigate: ReturnType<typeof vi.fn>;
  let signIn: ReturnType<typeof vi.fn>;
  /** Writable, so a test can hand the session to somebody else mid-sign-in. */
  let user: WritableSignal<CurrentUser | null>;
  /** What the next pick answers; a test sets it before pressing Choose image. */
  let picked: File | null;
  /** What the next pick rejects with instead, when set. */
  let refused: Error | null;
  /** The picked file by default, since no canvas draws here. */
  let reencode: ReturnType<typeof vi.fn<(file: File) => Promise<File>>>;

  beforeEach(async () => {
    picked = null;
    refused = null;
    reencode = vi.fn(async (file: File) => file);
    signIn = vi.fn(async () => undefined);
    user = signal<CurrentUser | null>({
      username: 'demo',
      subject: 'subject-demo',
      permissions: ['catalog:write'],
      expiresAt: 0,
    });

    TestBed.configureTestingModule({
      imports: [PublishPage],
      providers: [
        provideRouter([]),
        // The real interceptor, because it and not the page opens the 429 window.
        // Without it no response would ever disable Publish.
        provideHttpClient(withInterceptors([rateLimitInterceptor])),
        provideHttpClientTesting(),
        {
          provide: AuthService,
          useValue: { signIn, user: () => user, accessToken: () => 't' },
        },
        { provide: REENCODE_IMAGE, useFactory: () => (file: File) => reencode(file) },
        {
          provide: ImageSource,
          useValue: {
            pick: async () => {
              if (refused !== null) throw refused;
              return picked;
            },
          },
        },
      ],
    });

    navigate = vi.fn(async () => true);
    vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(navigate as never);

    fixture = TestBed.createComponent(PublishPage);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await hydrated(fixture.nativeElement);

    fixture.componentInstance.form.setValue({
      name: 'A widget',
      amount: 12.5,
      currency: 'EUR',
    });
  });

  afterEach(async () => {
    // Nothing cancels a list read when the list is destroyed. The check is there
    // because a cancelled request cannot be flushed.
    for (const read of controller.match(isOwnList)) {
      if (!read.cancelled) read.flush({ items: [], nextCursor: null });
    }
    controller.verify();
    // Hosts a test rendered late (the result and error notes) are not in the set
    // beforeEach waited on, and a component chunk that lands after the file has
    // finished can fail a run whose tests all passed.
    fixture.detectChanges();
    await hydrated(fixture.nativeElement);
  });

  it('sends exactly the members Catalog binds, and no thumbnail', async () => {
    fixture.componentInstance.publish();

    const request = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const body = request.request.body;

    // The keys and not just the values: the backend ignores a member it does not
    // bind, so an extra key is a lost input (`client-architecture.md` §12).
    expect(Object.keys(body).sort()).toEqual(['amount', 'commandId', 'currency', 'name']);
    expect(body).toMatchObject({ name: 'A widget', amount: 12.5, currency: 'EUR' });
    expect(fixture.nativeElement.querySelector('[formcontrolname="thumbnailUrl"]')).toBeNull();
    expect(body.commandId).toMatch(/^[0-9a-f-]{36}$/);

    request.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('reuses the commandId across a retried 503', async () => {
    fixture.componentInstance.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();

    fixture.componentInstance.publish();
    const second = controller.expectOne('http://localhost:5000/api/v1/catalog/products');

    expect(second.request.body.commandId).toBe(firstId);
    second.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('mints a fresh commandId after a success and resets the form so a second click cannot resubmit the same product', async () => {
    fixture.componentInstance.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    expect(fixture.componentInstance.identity.current()).not.toBe(firstId);
    expect(fixture.componentInstance.publishedId()).toBe('55555555-5555-5555-5555-555555555555');

    // The fresh id is not spent, so only the emptied form disables the button.
    // Without it the product just published is one click from a duplicate.
    expect(fixture.componentInstance.form.invalid).toBe(true);
  });

  it('mints a new commandId after the form is edited following a validation failure', async () => {
    fixture.componentInstance.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush(
      { status: 400, errors: { Amount: ["'Amount' must be greater than or equal to '0'."] } },
      { status: 400, statusText: 'Bad Request' },
    );
    await fixture.whenStable();

    fixture.componentInstance.form.controls.amount.setValue(5);
    fixture.componentInstance.publish();

    const second = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(second.request.body.commandId).not.toBe(firstId);
    second.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('treats command.already_committed as success and leaves the page usable', async () => {
    const refresh = TestBed.inject(CatalogRefresh);
    const before = refresh.current();

    fixture.componentInstance.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush(
      { status: 409, code: 'command.already_committed', detail: 'Already applied.' },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();

    // The product exists and only its id is lost, so this is a note, not an error.
    expect(fixture.componentInstance.publishedId()).toBe(ALREADY_COMMITTED);
    expect(fixture.componentInstance.error()).toBeNull();
    expect(refresh.current()).toBe(before + 1);

    // Nothing rebuilds this page, so an id left spent would keep Publish disabled
    // for the rest of the session.
    expect(fixture.componentInstance.identity.isSpent()).toBe(false);
    expect(fixture.componentInstance.form.invalid).toBe(true);

    fixture.componentInstance.form.setValue({
      name: 'Another widget',
      amount: 3,
      currency: 'EUR',
    });
    fixture.componentInstance.publish();

    const second = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(second.request.body.commandId).not.toBe(firstId);
    second.flush('66666666-6666-6666-6666-666666666666', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('on command.id_reused keeps the edited product, refreshes the catalogue and starts a new entry', async () => {
    const refresh = TestBed.inject(CatalogRefresh);
    const before = refresh.current();

    fixture.componentInstance.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();

    fixture.componentInstance.form.controls.name.setValue('A renamed widget');
    fixture.componentInstance.publish();
    const second = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(second.request.body.commandId).toBe(firstId);
    second.flush(
      { status: 409, code: 'command.id_reused', detail: 'Already used for a different request.' },
      { status: 409, statusText: 'Conflict' },
    );
    await fixture.whenStable();
    fixture.detectChanges();

    // The earlier publish went through and the rename did not. The product
    // that exists is the one the catalogue should show, and the edit stays
    // on the form for the user to read against it.
    expect(fixture.componentInstance.error()?.kind).toBe('idReused');
    expect(fixture.componentInstance.publishedId()).toBeNull();
    expect(fixture.componentInstance.form.controls.name.value).toBe('A renamed widget');
    expect(refresh.current()).toBe(before + 1);
    expect(fixture.nativeElement.textContent).toContain('Check Products before publishing again');

    // As after `command.already_committed`, an id left spent would keep Publish
    // disabled for the session.
    expect(fixture.componentInstance.identity.isSpent()).toBe(false);
    fixture.componentInstance.publish();
    const third = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(third.request.body.commandId).not.toBe(firstId);
    third.flush('77777777-7777-7777-7777-777777777777', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('shows field errors from a 400 keyed as the validator keyed them', async () => {
    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush(
        { status: 400, errors: { Amount: ["'Amount' must be greater than or equal to '0'."] } },
        { status: 400, statusText: 'Bad Request' },
      );
    await fixture.whenStable();

    expect(fixture.componentInstance.error()?.fields).toEqual({
      Amount: ["'Amount' must be greater than or equal to '0'."],
    });
  });

  it('asks the products tab to refresh rather than relying on navigation', async () => {
    const refresh = TestBed.inject(CatalogRefresh);
    const before = refresh.current();

    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    // ProductsPage is constructed once per app session, so it cannot learn of
    // this publish by being visited.
    expect(refresh.current()).toBe(before + 1);

    // A page that navigated as well would pass the assertion above.
    expect(navigate).not.toHaveBeenCalled();
  });

  it('publishes a free product, because the backend allows an amount of zero', async () => {
    fixture.componentInstance.form.setValue({
      name: 'A free widget',
      amount: 0,
      currency: 'EUR',
    });

    // `Validators.required` checks for null and length and not for a falsy value,
    // so 0 counts as present (`client-architecture.md` §12).
    expect(fixture.componentInstance.form.valid).toBe(true);

    fixture.componentInstance.publish();

    const request = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(request.request.body.amount).toBe(0);

    request.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('invokes sign-in on a 401 and replays the publish under the same commandId', async () => {
    fixture.componentInstance.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;

    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();

    // The platform keys idempotency on the id, so the same one makes this a replay
    // and not a second product (spec §6, `client-architecture.md` §4).
    const replay = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(replay.request.body.commandId).toBe(firstId);

    replay.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    expect(fixture.componentInstance.publishedId()).toBe('55555555-5555-5555-5555-555555555555');
  });

  it('does not replay when somebody else completes the sign-in', async () => {
    // Under another subject the same commandId is a new command: a replay
    // would publish this form as a product of an account that never pressed
    // Publish.
    signIn.mockImplementation(async () => {
      user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    });

    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone('http://localhost:5000/api/v1/catalog/products');
    expect(fixture.componentInstance.publishedId()).toBeNull();
  });

  it('does not replay a form that was started again while sign-in was pending, though the refused buyer is back (#160)', async () => {
    const page = fixture.componentInstance;
    const demo = { username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 0 };
    let settle: () => void = () => undefined;
    signIn.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );

    page.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    expect(signIn).toHaveBeenCalledOnce();

    // Demo, then other, then demo again inside the one pending sign-in. The
    // subject when it settles is the refused one, so a check of the subject alone
    // would replay a form that has been started again since.
    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    user.set(demo);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.form.controls.name.value).toBe('');
    page.form.setValue({ name: 'Typed meanwhile', amount: 3, currency: 'EUR' });

    settle();
    await fixture.whenStable();

    controller.expectNone('http://localhost:5000/api/v1/catalog/products');
    expect(page.publishedId()).toBeNull();
  });

  it('starts the form again when a different buyer signs in: draft, banner and id', async () => {
    const page = fixture.componentInstance;
    page.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    // A 503 holds the id, so a new one below can only be the subject change's.
    first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();
    expect(page.error()).not.toBeNull();

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.form.controls.name.value).toBe('');
    expect(page.error()).toBeNull();
    expect(page.identity.current()).not.toBe(firstId);
  });

  it("drops the previous buyer's published note when a different buyer signs in", async () => {
    const page = fixture.componentInstance;
    page.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
    expect(page.publishedId()).not.toBeNull();

    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.publishedId()).toBeNull();
  });

  it("shows a different buyer nothing of the previous buyer's late reply", async () => {
    const page = fixture.componentInstance;
    page.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');

    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    first.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();

    expect(page.publishedId()).toBeNull();
  });

  it('renders no draft while nobody is signed in, and gives it back with its id to the owner (#159)', async () => {
    const page = fixture.componentInstance;
    const host: HTMLElement = fixture.nativeElement;
    page.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('form')).not.toBeNull();

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host.querySelector('form')).toBeNull();
    expect(host.querySelector('ion-input')).toBeNull();
    expect(host.querySelector('app-error-banner')).toBeNull();
    expect(host.querySelector('[data-testid="signed-out"]')).not.toBeNull();

    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host.querySelector('[data-testid="signed-out"]')).toBeNull();
    expect(host.querySelector('form')).not.toBeNull();
    expect(page.form.controls.name.value).toBe('A widget');
    page.publish();
    const retry = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(retry.request.body.commandId).toBe(firstId);
    retry.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('keeps the draft and the held id when the same buyer signs out and back in', async () => {
    const page = fixture.componentInstance;
    page.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;
    first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.form.controls.name.value).toBe('A widget');
    page.publish();
    const retry = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(retry.request.body.commandId).toBe(firstId);
    retry.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('holds the id through a second press’s validation refusal while the first is out (#425)', async () => {
    const page = fixture.componentInstance;
    page.publish();
    const slow = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = slow.request.body.commandId;

    page.form.controls.amount.setValue(1);
    page.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush(
        { status: 400, errors: { Amount: ["'Amount' must be greater than or equal to '0'."] } },
        { status: 400, statusText: 'Bad Request' },
      );
    await fixture.whenStable();

    page.form.controls.amount.setValue(2);
    page.publish();
    const third = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(third.request.body.commandId).toBe(firstId);

    slow.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    third.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('holds the id through a dropped 503, so a later validation refusal does not release it', async () => {
    const page = fixture.componentInstance;
    page.publish();
    const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    const firstId = first.request.body.commandId;

    user.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();
    user.set({ username: 'demo', subject: 'subject-demo', permissions: [], expiresAt: 1 });
    fixture.detectChanges();
    await fixture.whenStable();

    page.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush(
        { status: 400, errors: { Amount: ["'Amount' must be greater than or equal to '0'."] } },
        { status: 400, statusText: 'Bad Request' },
      );
    await fixture.whenStable();

    page.form.controls.amount.setValue(2);
    page.publish();
    const third = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
    expect(third.request.body.commandId).toBe(firstId);
    third.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('shows nothing of a reply that lands after its id has been spent by a success', async () => {
    const page = fixture.componentInstance;
    page.publish();
    page.publish();
    const [first, second] = controller.match('http://localhost:5000/api/v1/catalog/products');

    first.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
    const fresh = page.identity.current();

    second.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
    await fixture.whenStable();

    expect(page.error()).toBeNull();
    expect(page.publishedId()).toBe('55555555-5555-5555-5555-555555555555');
    expect(page.identity.current()).toBe(fresh);
  });

  describe('a draft changed while its publish was out', () => {
    const PRODUCTS = 'http://localhost:5000/api/v1/catalog/products';
    const ID = '55555555-5555-5555-5555-555555555555';
    const conflict = (code: string) => ({ status: 409, code });
    const CONFLICT = { status: 409, statusText: 'Conflict' };
    const note = () => fixture.nativeElement.textContent;

    /** Two presses with the price corrected between them, both unanswered. */
    function pressTwice() {
      const page = fixture.componentInstance;
      page.form.controls.amount.setValue(1);
      page.publish();
      page.form.controls.amount.setValue(100);
      page.publish();
      return controller.match(PRODUCTS);
    }

    async function settle() {
      await fixture.whenStable();
      fixture.detectChanges();
    }

    function expectKept() {
      const page = fixture.componentInstance;
      expect(page.form.getRawValue()).toEqual({ name: 'A widget', amount: 100, currency: 'EUR' });
      expect(page.publishedId()).toBe(ID);
      expect(page.error()).toBeNull();
      expect(note()).toContain('any changes you made since were not applied');
    }

    it('keeps the correction and says it was not applied, the second press refused before the first success', async () => {
      const refresh = TestBed.inject(CatalogRefresh);
      const before = refresh.current();
      const [first, second] = pressTwice();

      second.flush(conflict('request.in_progress'), CONFLICT);
      await settle();
      first.flush(ID);
      await settle();

      expectKept();
      expect(refresh.current()).toBe(before + 1);
      expect(fixture.componentInstance.identity.current()).not.toBe(first.request.body.commandId);
    });

    it('keeps the correction and the note when the second press is refused after the first success', async () => {
      const [first, second] = pressTwice();

      first.flush(ID);
      await settle();
      expectKept();
      second.flush(conflict('command.id_reused'), CONFLICT);
      await settle();

      expectKept();
    });

    it('keeps a correction that was typed and never sent, and drops the note at the next press', async () => {
      const page = fixture.componentInstance;
      page.publish();
      page.form.controls.amount.setValue(100);
      controller.expectOne(PRODUCTS).flush(ID);
      await settle();
      expectKept();

      page.publish();
      fixture.detectChanges();
      expect(note()).not.toContain('any changes you made since were not applied');
      controller.expectOne(PRODUCTS).flush(ID);
      await settle();
      expect(page.form.invalid).toBe(true);
      expect(note()).not.toContain('any changes you made since were not applied');
    });

    it('empties the form when the press that succeeded carried the correction', async () => {
      const [first, second] = pressTwice();

      first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
      second.flush(ID);
      await settle();

      expect(fixture.componentInstance.form.controls.name.value).toBe('');
      expect(note()).not.toContain('any changes you made since were not applied');
    });

    it('keeps an image chosen since, though its upload has not landed', async () => {
      const page = fixture.componentInstance;
      page.publish();
      picked = new File(['abcd'], 'lamp.png', { type: 'image/png' });
      await page.chooseImage();
      controller.expectOne(PRODUCTS).flush(ID);
      await settle();

      expect(page.image()?.name).toBe('lamp.png');
      expect(page.form.controls.name.value).toBe('A widget');
      controller.expectOne(ISSUE).flush(GRANT);
      controller.expectOne(STORE).flush(null);
      await settle();
      expect(page.imageKey()).toBe(GRANT.key);
    });

    it('keeps the form on already_committed when it cannot be known which press was applied', async () => {
      const [first, second] = pressTwice();

      first.flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
      second.flush(conflict('command.already_committed'), CONFLICT);
      await settle();

      const page = fixture.componentInstance;
      expect(page.publishedId()).toBe(ALREADY_COMMITTED);
      expect(page.form.controls.amount.value).toBe(100);
      expect(page.identity.isSpent()).toBe(false);
      expect(note()).toContain('may have been published without your latest changes');
      expect(note()).not.toContain('any changes you made since were not applied');
    });

    it('does not replay a refused second press once the first success has kept the form', async () => {
      let finishSignIn: () => void = () => undefined;
      signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));
      const [first, second] = pressTwice();

      second.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await settle();
      first.flush(ID);
      await settle();
      finishSignIn();
      await settle();

      controller.expectNone(PRODUCTS);
      expectKept();
    });

    it('shows a different seller neither the note nor the kept draft', async () => {
      const [first, second] = pressTwice();
      first.flush(ID);
      second.flush(conflict('command.id_reused'), CONFLICT);
      await settle();

      user.set({ username: 'other', subject: 'subject-other', permissions: ['catalog:write'], expiresAt: 0 });
      await settle();

      expect(fixture.componentInstance.form.controls.name.value).toBe('');
      expect(note()).not.toContain('any changes you made since were not applied');
    });
  });

  it('does not loop when the replay is refused with another 401', async () => {
    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    // Every 401 starts a sign-in (spec §6), and only the first is followed by a
    // replay.
    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone('http://localhost:5000/api/v1/catalog/products');
  });

  it('keeps the one replay when an earlier sign-in was dismissed and sent nothing (#157)', async () => {
    signIn.mockRejectedValueOnce(new Error('Sign-in was dismissed before it completed.'));

    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    controller.expectNone('http://localhost:5000/api/v1/catalog/products');

    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne('http://localhost:5000/api/v1/catalog/products');
  });

  it('disables Publish while a 429 window is open', async () => {
    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Too many requests', status: 429 }, { status: 429, statusText: 'Too Many Requests' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.rateLimit.blocked()).toBe(true);

    const publish = [...fixture.nativeElement.querySelectorAll('ion-button')].find(
      (el: HTMLElement) => el.textContent?.trim() === 'Publish',
    );
    expect(publish.disabled).toBe(true);
  });

  it('names catalog:write on a 403', async () => {
    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });
    await fixture.whenStable();

    expect(fixture.componentInstance.error()?.permission).toBe('catalog:write');
  });

  it('does nothing when publish() is called on an invalid form', () => {
    fixture.componentInstance.form.controls.name.setValue('');

    fixture.componentInstance.publish();

    controller.expectNone('http://localhost:5000/api/v1/catalog/products');
  });

  it('clears a stale publishedId when a new attempt starts', async () => {
    fixture.componentInstance.publish();
    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
    expect(fixture.componentInstance.publishedId()).not.toBeNull();

    fixture.componentInstance.form.setValue({
      name: 'Another widget',
      amount: 3,
      currency: 'EUR',
    });
    fixture.componentInstance.publish();

    // Asserted before the reply lands: if the attempt then fails, its error must
    // not stand beside the "Published as …" note of the one before.
    expect(fixture.componentInstance.publishedId()).toBeNull();

    controller
      .expectOne('http://localhost:5000/api/v1/catalog/products')
      .flush('66666666-6666-6666-6666-666666666666', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  describe('the image (#108)', () => {
    const png = () => new File(['abcd'], 'lamp.png', { type: 'image/png' });

    /** Choose `file`, and answer the BFF's issue with the grant. Leaves the PUT open. */
    async function chooseAndIssue(file: File) {
      picked = file;
      await fixture.componentInstance.chooseImage();
      const issue = controller.expectOne(ISSUE);
      issue.flush(GRANT);
      // Each state is rendered as it happens, so the template's own branches
      // are what the assertions below are made against, not only the signals.
      fixture.detectChanges();
      return issue;
    }

    async function uploaded(file = png()) {
      await chooseAndIssue(file);
      controller.expectOne(STORE).flush(null, { status: 200, statusText: 'OK' });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[data-testid="image-status"]').textContent).toContain(
        'lamp.png: ready',
      );
    }

    it('asks the BFF for an upload with the file’s own type and size, and leaves the limits to it', async () => {
      const issue = await chooseAndIssue(png());

      expect(issue.request.body).toEqual({ contentType: 'image/png', sizeBytes: 4 });
      const put = controller.expectOne(STORE);
      expect(put.request.method).toBe('PUT');
      expect(put.request.body).toBeInstanceOf(File);
      put.flush(null);
      await fixture.whenStable();
    });

    it('uploads the re-encoded image and never the picked file, holding Publish meanwhile', async () => {
      const clean = new File(['ab'], 'lamp.png', { type: 'image/png' });
      let drawn = (): void => undefined;
      reencode.mockReturnValueOnce(new Promise((resolve) => (drawn = () => resolve(clean))));
      picked = png();
      const chosen = fixture.componentInstance.chooseImage();
      await vi.waitFor(() => expect(reencode).toHaveBeenCalledWith(picked));

      controller.expectNone(ISSUE);
      expect(fixture.componentInstance.image()?.status).toBe('uploading');
      expect(fixture.componentInstance.imageBusy()).toBe(true);

      drawn();
      await chosen;
      const issue = controller.expectOne(ISSUE);
      expect(issue.request.body).toEqual({ contentType: 'image/png', sizeBytes: 2 });
      issue.flush(GRANT);
      expect(controller.expectOne(STORE).request.body).toBe(clean);
    });

    it('uploads nothing of an image it cannot re-encode, and says it could not be read', async () => {
      reencode.mockRejectedValueOnce(new Error('not an image'));
      picked = png();
      await fixture.componentInstance.chooseImage();
      fixture.detectChanges();

      controller.expectNone(ISSUE);
      expect(fixture.componentInstance.image()?.status).toBe('refused');
      expect(fixture.nativeElement.querySelector('[data-field="image"]').textContent).toContain(
        'could not be read as an image',
      );
    });

    it('drops an image removed while it was being re-encoded, readable or not', async () => {
      for (const readable of [true, false]) {
        let settled = (): void => undefined;
        reencode.mockReturnValueOnce(
          new Promise((resolve, reject) => {
            settled = () => (readable ? resolve(png()) : reject(new Error('not an image')));
          }),
        );
        picked = png();
        const chosen = fixture.componentInstance.chooseImage();
        await vi.waitFor(() => expect(fixture.componentInstance.image()).not.toBeNull());
        fixture.componentInstance.removeImage();
        settled();
        await chosen;

        controller.expectNone(ISSUE);
        expect(fixture.componentInstance.image()).toBeNull();
      }
    });

    it('holds Publish while the upload is out, so no product goes out without its image', async () => {
      await chooseAndIssue(png());
      fixture.detectChanges();

      expect(fixture.componentInstance.imageBusy()).toBe(true);
      fixture.componentInstance.publish();
      controller.expectNone('http://localhost:5000/api/v1/catalog/products');
      expect(fixture.nativeElement.querySelector('ion-button[type="submit"]').getAttribute('disabled')).not.toBeNull();

      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();
    });

    it('publishes with the key the upload returned, and never a URL', async () => {
      await uploaded();

      fixture.componentInstance.publish();
      const request = controller.expectOne('http://localhost:5000/api/v1/catalog/products');

      expect(Object.keys(request.request.body).sort()).toEqual(['amount', 'commandId', 'currency', 'imageKey', 'name']);
      expect(request.request.body.imageKey).toBe('uploads/s/k.png');
      request.flush('55555555-5555-5555-5555-555555555555');
      await fixture.whenStable();

      // A success starts a new entry, image and all.
      expect(fixture.componentInstance.image()).toBeNull();
      expect(fixture.componentInstance.imageKey()).toBeNull();
    });

    it('marks a store failure as one to try again, and Try again issues a new key for the same file', async () => {
      const file = png();
      await chooseAndIssue(file);
      controller.expectOne(STORE).flush('<Error/>', { status: 403, statusText: 'Forbidden' });
      await fixture.whenStable();

      expect(fixture.componentInstance.image()?.status).toBe('failed');
      // The store's 403 is a signature's, not a missing permission: no banner names one.
      expect(fixture.componentInstance.imageError()).toBeNull();
      expect(fixture.componentInstance.imageBusy()).toBe(true);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[data-testid="retry-upload"]')).not.toBeNull();

      fixture.componentInstance.retryUpload();
      const again = controller.expectOne(ISSUE);
      expect(again.request.body).toEqual({ contentType: 'image/png', sizeBytes: 4 });
      again.flush(GRANT);
      const put = controller.expectOne(STORE);
      expect(put.request.body).toBe(file);
      put.flush(null);
      await fixture.whenStable();

      expect(fixture.componentInstance.image()?.status).toBe('uploaded');
    });

    it('shows the BFF’s 400 under the image, and holds Publish until the seller chooses again or removes it', async () => {
      picked = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush(
        {
          title: 'One or more validation errors occurred.',
          status: 400,
          errors: { ContentType: ["'Content Type' must be one of image/jpeg, image/png, image/webp."] },
        },
        { status: 400, statusText: 'Bad Request' },
      );
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fixture.componentInstance.image()?.status).toBe('refused');
      const notes = fixture.nativeElement.querySelectorAll('[data-field="image"]');
      expect([...notes].map((n: Element) => n.textContent?.trim())).toEqual([
        "'Content Type' must be one of image/jpeg, image/png, image/webp.",
      ]);
      // Under the control, not repeated in the banner.
      expect(fixture.componentInstance.imageError()).toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="retry-upload"]')).toBeNull();
      // The same file would be refused again, so Try again does nothing.
      fixture.componentInstance.retryUpload();
      controller.expectNone(ISSUE);

      fixture.componentInstance.removeImage();
      expect(fixture.componentInstance.imageBusy()).toBe(false);
      expect(fixture.componentInstance.imageFieldErrors()).toEqual([]);

      fixture.componentInstance.publish();
      const request = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
      expect('imageKey' in request.request.body).toBe(false);
      request.flush('55555555-5555-5555-5555-555555555555');
      await fixture.whenStable();
    });

    it('puts a 400 with no field keys in the banner', async () => {
      picked = png();
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Bad', status: 400 }, { status: 400, statusText: 'Bad Request' });
      await fixture.whenStable();

      expect(fixture.componentInstance.image()?.status).toBe('refused');
      expect(fixture.componentInstance.imageError()?.title).toBe('Bad');
    });

    it('shows the BFF’s other refusals in the banner, and lets the upload be tried again', async () => {
      picked = png();
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Service Unavailable', status: 503 }, { status: 503, statusText: '' });
      await fixture.whenStable();

      expect(fixture.componentInstance.image()?.status).toBe('failed');
      expect(fixture.componentInstance.imageError()?.kind).toBe('unavailable');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-error-banner [role="alert"]')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="choose-image"]').textContent.trim()).toBe(
        'Choose another',
      );

      fixture.componentInstance.retryUpload();
      controller.expectOne(ISSUE).flush(GRANT);
      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();
      expect(fixture.componentInstance.imageError()).toBeNull();
    });

    it('does nothing when the chooser is dismissed', async () => {
      picked = null;
      await fixture.componentInstance.chooseImage();

      controller.expectNone(ISSUE);
      expect(fixture.componentInstance.image()).toBeNull();
    });

    it('drops the reply to an upload the seller has since removed', async () => {
      await chooseAndIssue(png());
      fixture.componentInstance.removeImage();

      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();

      expect(fixture.componentInstance.image()).toBeNull();
      expect(fixture.componentInstance.imageKey()).toBeNull();
    });

    it('drops the reply to a superseded choice, so the key is the last file’s', async () => {
      await chooseAndIssue(png());
      const first = controller.expectOne(STORE);

      picked = new File(['efgh'], 'second.png', { type: 'image/png' });
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ ...GRANT, key: 'uploads/s/second.png' });
      controller.expectOne(STORE).flush(null);
      first.flush(null);
      await fixture.whenStable();

      expect(fixture.componentInstance.image()?.name).toBe('second.png');
      expect(fixture.componentInstance.imageKey()).toBe('uploads/s/second.png');
    });

    it('releases a validation-failed id when the image changes, as an edit to a control does', async () => {
      fixture.componentInstance.publish();
      const first = controller.expectOne('http://localhost:5000/api/v1/catalog/products');
      const firstId = first.request.body.commandId;
      first.flush(
        { title: 'Invalid', status: 400, errors: { Name: ['Too long.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
      await fixture.whenStable();

      await uploaded();

      expect(fixture.componentInstance.identity.current()).not.toBe(firstId);
    });

    it('forgets the last seller’s upload when a different seller signs in', async () => {
      await uploaded();

      user.set({
        username: 'other',
        subject: 'subject-other',
        permissions: ['catalog:write'],
        expiresAt: 0,
      });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(fixture.componentInstance.image()).toBeNull();
      expect(fixture.componentInstance.imageKey()).toBeNull();
    });

    it('drops an upload reply that lands after a different seller signed in', async () => {
      await chooseAndIssue(png());
      user.set({
        username: 'other',
        subject: 'subject-other',
        permissions: ['catalog:write'],
        expiresAt: 0,
      });
      fixture.detectChanges();
      await fixture.whenStable();

      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();
      expect(fixture.componentInstance.imageKey()).toBeNull();
    });

    it('keeps an upload reply that lands during a sign-out, for the draft’s owner (#159)', async () => {
      await chooseAndIssue(png());
      user.set(null);
      fixture.detectChanges();

      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();

      // Not stranded at `uploading` with Publish held and no Try again.
      expect(fixture.componentInstance.image()?.status).toBe('uploaded');
      expect(fixture.componentInstance.imageKey()).toBe('uploads/s/k.png');

      user.set({
        username: 'demo',
        subject: 'subject-demo',
        permissions: ['catalog:write'],
        expiresAt: 0,
      });
      fixture.detectChanges();
      expect(fixture.componentInstance.imageBusy()).toBe(false);
    });

    it('signs in on the issue’s 401 and asks once more for the same file', async () => {
      const file = png();
      picked = file;
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();

      expect(signIn).toHaveBeenCalledTimes(1);
      const again = controller.expectOne(ISSUE);
      expect(again.request.body).toEqual({ contentType: 'image/png', sizeBytes: 4 });

      // A second 401 is a loop, not a replay.
      again.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();
      controller.expectNone(ISSUE);
      expect(fixture.componentInstance.image()?.status).toBe('failed');
      // The seller has signed in, so the second 401's banner goes too.
      expect(signIn).toHaveBeenCalledTimes(2);
      expect(fixture.componentInstance.imageError()).toBeNull();
    });

    it('asks again only once the sign-in has completed, not merely been started', async () => {
      // The shared stub settles at once, so a page that did not wait for the
      // sign-in would pass the case above. This one stays pending until settled.
      let finishSignIn: () => void = () => undefined;
      signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));
      picked = png();
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();

      expect(signIn).toHaveBeenCalledOnce();
      controller.expectNone(ISSUE);

      finishSignIn();
      await fixture.whenStable();

      const again = controller.expectOne(ISSUE);
      expect(again.request.body).toEqual({ contentType: 'image/png', sizeBytes: 4 });
      again.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();
    });

    it('asks nothing again into a window that opened while the sign-in was pending (#584)', async () => {
      const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
      signIn.mockImplementationOnce(async () =>
        window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 }),
      );
      picked = png();
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();

      expect(signIn).toHaveBeenCalledTimes(1);
      controller.expectNone(ISSUE);
      expect(fixture.componentInstance.image()?.status).toBe('failed');
      // The stale sign-in banner gives way to the window's own.
      expect(fixture.componentInstance.imageError()).toBeNull();
      window.close();
    });

    it('asks again for nobody but the seller who was refused', async () => {
      signIn.mockImplementation(async () => {
        user.set({
          username: 'other',
          subject: 'subject-other',
          permissions: ['catalog:write'],
          expiresAt: 0,
        });
      });
      picked = png();
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();

      controller.expectNone(ISSUE);
    });

    it('gives a new owner’s upload its own replay, after the last owner spent theirs', async () => {
      const unauthorized = () =>
        controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });

      picked = png();
      await fixture.componentInstance.chooseImage();
      unauthorized();
      await fixture.whenStable();
      unauthorized(); // the one replay, refused again
      await fixture.whenStable();
      controller.expectNone(ISSUE);

      user.set({
        username: 'other',
        subject: 'subject-other',
        permissions: ['catalog:write'],
        expiresAt: 0,
      });
      fixture.detectChanges();
      await fixture.whenStable();

      picked = png();
      await fixture.componentInstance.chooseImage();
      unauthorized();
      await fixture.whenStable();
      controller.expectOne(ISSUE).flush(GRANT);
      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();
      expect(fixture.componentInstance.image()?.status).toBe('uploaded');
    });

    it('gives a newly chosen file its own replay, after the last file spent its own', async () => {
      const unauthorized = () =>
        controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });

      picked = png();
      await fixture.componentInstance.chooseImage();
      unauthorized();
      await fixture.whenStable();
      unauthorized(); // the one replay, refused again
      await fixture.whenStable();
      controller.expectNone(ISSUE);

      // Choose another, with no Remove in between.
      picked = new File(['efgh'], 'second.png', { type: 'image/png' });
      await fixture.componentInstance.chooseImage();
      unauthorized();
      await fixture.whenStable();
      controller.expectOne(ISSUE).flush(GRANT);
      controller.expectOne(STORE).flush(null);
      await fixture.whenStable();
      expect(fixture.componentInstance.image()?.name).toBe('second.png');
      expect(fixture.componentInstance.image()?.status).toBe('uploaded');
    });

    it('shows a sign-in that fails under the image', async () => {
      signIn.mockImplementation(async () => {
        throw 'discovery failed';
      });
      picked = png();
      await fixture.componentInstance.chooseImage();
      controller.expectOne(ISSUE).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await fixture.whenStable();

      expect(fixture.componentInstance.imageError()?.kind).toBe('retry');
    });

    it('names the status on the image line', () => {
      const text = (s: Parameters<PublishPage['statusText']>[0]) => fixture.componentInstance.statusText(s);
      expect(text('uploading')).toBe('uploading');
      expect(text('uploaded')).toBe('ready');
      expect(text('failed')).toContain('Try again');
      expect(text('refused')).toContain('Choose another');
    });

    it('notes the device’s refusal under the image, never in the banner, and keeps the image it had', async () => {
      await uploaded();

      refused = new ImagePickError('Blueprint may not use the camera.');
      await fixture.componentInstance.chooseImage();
      fixture.detectChanges();

      controller.expectNone(ISSUE);
      expect(fixture.nativeElement.querySelector('[data-testid="image-refusal"]').textContent.trim()).toBe(
        'Blueprint may not use the camera.',
      );
      // Spec §6: banner text is the backend's, so a sentence this client wrote is not one.
      expect(fixture.componentInstance.imageError()).toBeNull();
      expect(fixture.componentInstance.image()).toEqual({ name: 'lamp.png', status: 'uploaded' });
      expect(fixture.componentInstance.imageKey()).toBe(GRANT.key);
    });

    it('drops the refusal once a later choice goes through', async () => {
      refused = new ImagePickError('Blueprint may not open your photos.');
      await fixture.componentInstance.chooseImage();
      refused = null;

      await uploaded();
      expect(fixture.componentInstance.imagePickRefusal()).toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="image-refusal"]')).toBeNull();
    });

    it('drops the refusal when the seller dismisses the next chooser, or removes the image', async () => {
      refused = new ImagePickError('This device has no camera.');
      await fixture.componentInstance.chooseImage();
      refused = null;
      await fixture.componentInstance.chooseImage();
      expect(fixture.componentInstance.imagePickRefusal()).toBeNull();

      refused = new ImagePickError('This device has no camera.');
      await fixture.componentInstance.chooseImage();
      fixture.componentInstance.removeImage();
      expect(fixture.componentInstance.imagePickRefusal()).toBeNull();
    });

    it('lets any other failure of the source through, rather than reading it as a refusal', async () => {
      refused = new Error('a defect');

      await expect(fixture.componentInstance.chooseImage()).rejects.toThrow('a defect');
      expect(fixture.componentInstance.imagePickRefusal()).toBeNull();
    });
  });

  it('replays once when two presses are refused with a 401 before one sign-in resolves (#533)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    const releases: (() => void)[] = [];
    signIn.mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));

    fixture.componentInstance.publish();
    fixture.componentInstance.publish();
    const [first, second] = controller.match(url);
    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    second.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    // Both refusals landed with the replay unspent; each sign-in then resolves.
    expect(releases).toHaveLength(2);
    releases.forEach((release) => release());
    await fixture.whenStable();

    const replays = controller.match(url);
    expect(replays).toHaveLength(1);
    // The second sign-in sends nothing, but the first's replay is still out, and
    // its own reply says what became of the publish.
    expect(fixture.componentInstance.error()).toBeNull();
    replays[0].flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('says nothing when a second 401 lands after the replay has gone out (#653)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    const unauthorized = { status: 401, statusText: 'Unauthorized' };

    fixture.componentInstance.publish();
    fixture.componentInstance.publish();
    const [first, second] = controller.match(url);
    first.flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await fixture.whenStable();
    const replay = controller.expectOne(url);

    second.flush({ title: 'Unauthorized', status: 401 }, unauthorized);
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone(url);
    expect(fixture.componentInstance.error()).toBeNull();
    replay.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('says it was not sent while the only publish out is one it will drop (#653)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    const unauthorized = () =>
      controller
        .expectOne(url)
        .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });

    fixture.componentInstance.publish();
    const stranded = controller.expectOne(url);
    user.set({ username: 'other', subject: 'subject-other', permissions: [], expiresAt: 0 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.form.setValue({ name: 'A lamp', amount: 3, currency: 'EUR' });

    fixture.componentInstance.publish();
    unauthorized();
    await fixture.whenStable();
    unauthorized(); // the one replay, refused again
    await fixture.whenStable();

    controller.expectNone(url);
    expect(fixture.componentInstance.error()).toMatchObject({ title: 'That was not sent.' });
    stranded.flush('55555555-5555-5555-5555-555555555555', { status: 200, statusText: 'OK' });
    await fixture.whenStable();
  });

  it('a sign-in that returns into an open window sends no replay and keeps the one replay (#542, #584)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    signIn.mockImplementationOnce(async () =>
      window.open({ kind: 'rateLimited', title: 'Too many requests', detail: null, retryAfterSeconds: 30 }),
    );

    fixture.componentInstance.publish();
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledOnce();
    controller.expectNone(url);
    // The stale sign-in banner gives way to the window's own.
    expect(fixture.componentInstance.error()).toBeNull();

    // The bound was not spent on a send that never happened: once the window
    // closes, a second refusal is still replayed.
    window.close();
    fixture.componentInstance.publish();
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne(url);
  });

  it('says it was not sent when the replay is refused by the form, the bound still owed (#610)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    signIn.mockImplementationOnce(async () => {
      fixture.componentInstance.form.controls.name.setValue('');
    });
    fixture.componentInstance.publish();
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    controller.expectNone(url);
    expect(fixture.componentInstance.error()).toMatchObject({
      kind: 'retry',
      title: 'That was not sent.',
    });
  });

  it('says it was not sent when a completed sign-in sends no replay, the bound being spent (#599, #610)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    fixture.componentInstance.publish();
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone(url);
    expect(fixture.componentInstance.error()).toMatchObject({
      kind: 'retry',
      title: 'That was not sent.',
    });
  });

  it('leaves the countdown to speak when the bound is spent and a window is open (#610)', async () => {
    const url = 'http://localhost:5000/api/v1/catalog/products';
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    fixture.componentInstance.publish();
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    signIn.mockImplementationOnce(async () => {
      window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
    });
    controller
      .expectOne(url)
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();

    controller.expectNone(url);
    expect(fixture.componentInstance.error()).toBeNull();
    window.close();
  });
});
