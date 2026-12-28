import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnProduct } from '@core/api/types';
import { AuthService, CurrentUser } from '@core/auth/auth.service';
import { CatalogRefresh } from '@core/catalog/catalog-refresh';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { rateLimitInterceptor } from '@core/errors/rate-limit.interceptor';
import { hydrated, within } from '@shared/testing/hydrated';
import { OwnProductsComponent } from './own-products.component';

/**
 * Longer than one `whenStable()` here takes, and shorter than the timeout Vitest
 * gives a test, so one that hangs is named. The bound is per wait: a test that
 * settles several times can still reach Vitest's limit before any one fires.
 */
const WAIT_MS = 3_000;

const MINE = 'http://localhost:5000/api/v1/catalog/products/mine';
const withdrawalOf = (id: string) => `http://localhost:5000/api/v1/catalog/products/${id}/withdrawal`;

const UNAUTH = { title: 'Unauthorized', status: 401 };
const UNAUTH_INIT = { status: 401, statusText: '' };

function product(id: string, withdrawnAt: string | null = null): OwnProduct {
  return {
    productId: id,
    name: `Product ${id}`,
    thumbnailUrl: null,
    amount: 12.5,
    currency: 'EUR',
    publishedAt: '2026-10-18T02:57:27Z',
    withdrawnAt,
    status: 'Published',
    quantityAvailable: null,
  };
}

describe('OwnProductsComponent', () => {
  let fixture: ComponentFixture<OwnProductsComponent>;
  let controller: HttpTestingController;
  let user: WritableSignal<CurrentUser | null>;
  let signIn: ReturnType<typeof vi.fn>;

  const page = () => fixture.componentInstance;
  const mine = (match?: (cursor: string | null) => boolean) =>
    controller.expectOne((r) => r.url === MINE && (match ? match(r.params.get('cursor')) : true));

  async function settle(): Promise<void> {
    await within('fixture.whenStable()', fixture.whenStable(), WAIT_MS);
    fixture.detectChanges();
  }

  beforeEach(async () => {
    signIn = vi.fn(async () => undefined);
    user = signal<CurrentUser | null>({
      username: 'demo',
      subject: 'subject-demo',
      permissions: ['catalog:write'],
      expiresAt: 0,
    });

    TestBed.configureTestingModule({
      imports: [OwnProductsComponent],
      providers: [
        provideHttpClient(withInterceptors([rateLimitInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { signIn, user: () => user, accessToken: () => 't' } },
      ],
    });

    fixture = TestBed.createComponent(OwnProductsComponent);
    controller = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    await hydrated(fixture.nativeElement);
  });

  afterEach(async () => {
    controller.verify();
    fixture.detectChanges();
    await hydrated(fixture.nativeElement);
  });

  it('reads the first page of the seller’s own products on construction, with a skeleton until it lands', async () => {
    expect(page().showSkeleton()).toBe(true);

    mine((cursor) => cursor === null).flush({ items: [product('a')], nextCursor: null });
    await settle();

    expect(
      page()
        .products()
        .map((p) => p.productId),
    ).toEqual(['a']);
    expect(page().reachedEnd()).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-testid="end-of-own-list"]')).not.toBeNull();
  });

  it('says so when this account has published nothing', async () => {
    mine().flush({ items: [], nextCursor: null });
    await settle();

    expect(page().isEmpty()).toBe(true);
    expect(fixture.nativeElement.querySelector('app-empty-state')).not.toBeNull();
    // A name `main.ts` registers, because an unregistered one renders nothing.
    // Read from the property Angular binds: Stencil reflects the attribute later.
    const icon: { name?: string } | null = fixture.nativeElement.querySelector('app-empty-state ion-icon');
    expect(icon?.name).toBe('cloud-upload-outline');
  });

  it('pages on with the cursor the last page gave', async () => {
    mine().flush({ items: [product('a')], nextCursor: 'next' });
    await settle();
    expect(page().canLoadMore()).toBe(true);

    const complete = vi.fn();
    page().loadMore({ target: { complete } });
    mine((cursor) => cursor === 'next').flush({ items: [product('b')], nextCursor: null });
    await settle();

    expect(complete).toHaveBeenCalled();
    expect(
      page()
        .products()
        .map((p) => p.productId),
    ).toEqual(['a', 'b']);
  });

  it('marks a withdrawn product with its time and offers it no Withdraw', async () => {
    mine().flush({
      items: [product('a', '2026-10-18T02:57:29Z'), product('b')],
      nextCursor: null,
    });
    await settle();

    const rows = fixture.nativeElement.querySelectorAll('[data-testid="own-product"]');
    expect(rows[0].querySelector('[data-testid="withdrawn"]')).not.toBeNull();
    expect(rows[0].querySelector('[data-testid="withdraw"]')).toBeNull();
    expect(rows[1].querySelector('[data-testid="withdraw"]')).not.toBeNull();
  });

  it('shows a failed page with its banner and a Try again that resumes at that page', async () => {
    mine().flush({ items: [product('a')], nextCursor: 'next' });
    await settle();

    page().loadMore();
    mine((cursor) => cursor === 'next').flush(
      { title: 'Service Unavailable', status: 503 },
      { status: 503, statusText: '' },
    );
    await settle();

    expect(page().error()?.kind).toBe('unavailable');
    expect(page().canLoadMore()).toBe(false);

    page().retryLoad();
    mine((cursor) => cursor === 'next').flush({ items: [product('b')], nextCursor: null });
    await settle();
    expect(page().error()).toBeNull();
    expect(page().products()).toHaveLength(2);
  });

  it('names catalog:write on a 403, the claim the read is behind', async () => {
    mine().flush({ title: 'Forbidden', status: 403 }, { status: 403, statusText: 'Forbidden' });
    await settle();

    expect(page().error()?.permission).toBe('catalog:write');
  });

  it('asks before it withdraws, and Keep sends nothing', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().askToWithdraw(page().products()[0]);
    fixture.detectChanges();
    expect(page().confirming()).toBe('a');
    expect(fixture.nativeElement.querySelector('[data-testid="confirm-withdraw"]')).not.toBeNull();

    page().cancelWithdraw();
    expect(page().confirming()).toBeNull();
    controller.expectNone(withdrawalOf('a'));
  });

  it('withdraws under a command id, then asks the catalogue to refresh and reads its own row back', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const refresh = TestBed.inject(CatalogRefresh);
    const before = refresh.current();

    page().askToWithdraw(page().products()[0]);
    page().withdraw(page().products()[0]);
    const request = controller.expectOne(withdrawalOf('a'));
    expect(request.request.body.commandId).toMatch(/^[0-9a-f-]{36}$/);
    expect(page().isPending(page().products()[0])).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="withdrawing"]')).not.toBeNull();

    request.flush(null, { status: 204, statusText: 'No Content' });
    await settle();

    // The Products tab hears this to drop the product; this list hears it too.
    expect(refresh.current()).toBe(before + 1);
    // The rows stay until the fresh page replaces them.
    expect(page().products()).toHaveLength(1);
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();
    expect(page().products()[0].withdrawnAt).toBe('2026-10-18T02:57:29Z');
    expect(page().isPending(page().products()[0])).toBe(false);
  });

  it('sends a second press while the first is out under the same id, as client-architecture §4 has it', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    page().withdraw(page().products()[0]);
    const [first, second] = controller.match(withdrawalOf('a'));
    expect(second.request.body.commandId).toBe(first.request.body.commandId);

    // The platform refuses the replay while the first holds the key.
    second.flush(
      { title: 'Conflict', status: 409, code: 'request.in_progress' },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    expect(page().actionError()?.kind).toBe('inProgress');
    // One is still out, so the row still says so.
    expect(page().isPending(page().products()[0])).toBe(true);

    first.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    // The withdrawal the replay was waiting on is the answer that counts.
    expect(page().actionError()).toBeNull();
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();
  });

  it('signs in on a 401 and sends the same withdrawal once more, for the same subject', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    const first = controller.expectOne(withdrawalOf('a'));
    const id = first.request.body.commandId;
    first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
    await settle();

    expect(signIn).toHaveBeenCalledTimes(1);
    const replay = controller.expectOne(withdrawalOf('a'));
    expect(replay.request.body.commandId).toBe(id);

    // A second 401 is a loop, not a replay: no third request.
    replay.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
    await settle();
    controller.expectNone(withdrawalOf('a'));
    // The second sign-in completed and sent nothing, so the banner says that and
    // does not go on asking somebody signed in to sign in.
    expect(page().actionError()).toMatchObject({ kind: 'retry', title: 'That was not sent.' });
  });

  it('replays nothing when a different subject signs in', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    signIn.mockImplementation(async () => {
      user.set({
        username: 'other',
        subject: 'subject-other',
        permissions: ['catalog:write'],
        expiresAt: 0,
      });
    });

    page().withdraw(page().products()[0]);
    controller
      .expectOne(withdrawalOf('a'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
    await settle();

    controller.expectNone(withdrawalOf('a'));
    // The next subject's list, which the subject change asked for.
    mine().flush({ items: [], nextCursor: null });
    await settle();
  });

  it('shows a sign-in that fails', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    signIn.mockImplementation(async () => {
      throw 'discovery failed';
    });

    page().withdraw(page().products()[0]);
    controller
      .expectOne(withdrawalOf('a'))
      .flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
    await settle();

    expect(page().actionError()?.kind).toBe('retry');
  });

  it('retries a failed withdrawal under the same id, since it may have committed', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    const first = controller.expectOne(withdrawalOf('a'));
    const id = first.request.body.commandId;
    first.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
    await settle();
    expect(page().actionError()?.kind).toBe('retry');

    page().withdraw(page().products()[0]);
    const second = controller.expectOne(withdrawalOf('a'));
    expect(second.request.body.commandId).toBe(id);
    second.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();
  });

  it('reads already_committed as the withdrawal it reports, not as an error', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const refresh = TestBed.inject(CatalogRefresh);
    const before = refresh.current();

    page().withdraw(page().products()[0]);
    controller
      .expectOne(withdrawalOf('a'))
      .flush(
        { title: 'Conflict', status: 409, code: 'command.already_committed' },
        { status: 409, statusText: 'Conflict' },
      );
    await settle();

    expect(page().actionError()).toBeNull();
    expect(refresh.current()).toBe(before + 1);
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();
  });

  it('shows product.withdrawn as sent and reads the list again, since the row was stale', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(
      {
        title: 'Unprocessable Entity',
        status: 422,
        code: 'product.withdrawn',
        detail: 'The product has been withdrawn.',
      },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await settle();

    expect(page().actionError()?.detail).toBe('The product has been withdrawn.');
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();
    expect(page().products()[0].withdrawnAt).not.toBeNull();
  });

  it('reads the list again on a 404, a product this account no longer owns', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    controller
      .expectOne(withdrawalOf('a'))
      .flush(
        { title: 'Not Found', status: 404, detail: 'No product with that id.' },
        { status: 404, statusText: 'Not Found' },
      );
    await settle();

    expect(page().actionError()?.detail).toBe('No product with that id.');
    mine().flush({ items: [], nextCursor: null });
    await settle();
  });

  it('withdraws nothing already withdrawn, or inside a closed window', async () => {
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z'), product('b')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    controller.expectNone(withdrawalOf('a'));

    TestBed.inject(RateLimitWindows).forPartition('authenticated').open({
      kind: 'rateLimited',
      title: '',
      detail: null,
      retryAfterSeconds: 30,
    });
    page().withdraw(page().products()[1]);
    controller.expectNone(withdrawalOf('b'));
  });

  it('keeps the one replay when the sign-in returned into a closed window and sent nothing (#542)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    signIn.mockImplementationOnce(async () => {
      window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
    });

    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();
    controller.expectNone(withdrawalOf('a'));

    // The window ends and the seller presses again: refused again, and the
    // replay the blocked one never used is still owed.
    window.close();
    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectOne(withdrawalOf('a')).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
  });

  it('replays a withdrawal once when two presses are refused before one sign-in resolves (#533)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const releases: (() => void)[] = [];
    signIn.mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));

    page().withdraw(page().products()[0]);
    page().withdraw(page().products()[0]);
    const [first, second] = controller.match(withdrawalOf('a'));
    first.flush(UNAUTH, UNAUTH_INIT);
    second.flush(UNAUTH, UNAUTH_INIT);
    expect(releases).toHaveLength(2);
    releases.forEach((release) => release());
    await settle();

    const replays = controller.match(withdrawalOf('a'));
    expect(replays).toHaveLength(1);
    expect(page().actionError()).toBeNull();
    replays[0].flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
  });

  it('says nothing of a late 401 while the withdrawal’s replay is out (#653)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    page().withdraw(page().products()[0]);
    const [first, second] = controller.match(withdrawalOf('a'));
    first.flush(UNAUTH, UNAUTH_INIT);
    await settle();
    const replay = controller.expectOne(withdrawalOf('a'));
    second.flush(UNAUTH, UNAUTH_INIT);
    await settle();

    controller.expectNone(withdrawalOf('a'));
    expect(page().actionError()).toBeNull();
    replay.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
  });

  it('says it was not sent while only a withdrawal it will drop is out (#732)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    page().withdraw(page().products()[0]);
    const [first, retired] = controller.match(withdrawalOf('a'));
    first.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    const reread = mine();

    // The row still reads unwithdrawn until the list lands, so a press goes
    // out under a new id.
    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();

    controller.expectNone(withdrawalOf('a'));
    expect(page().actionError()).toMatchObject({ kind: 'retry', title: 'That was not sent.' });
    retired.flush(null, { status: 204, statusText: 'No Content' });
    reread.flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();
  });

  it('drops a second press’s late reply once the first has withdrawn the product (#533)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    page().withdraw(page().products()[0]);
    const [first, second] = controller.match(withdrawalOf('a'));
    first.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    mine().flush({ items: [product('a', '2026-10-18T02:57:29Z')], nextCursor: null });
    await settle();

    // Its 401 would sign in and send the withdrawal again as a new command.
    second.flush(UNAUTH, UNAUTH_INIT);
    await settle();

    expect(signIn).not.toHaveBeenCalled();
    controller.expectNone(withdrawalOf('a'));
    expect(page().actionError()).toBeNull();
    expect(page().isPending(page().products()[0])).toBe(false);
  });

  it('holds a refresh asked for inside a closed window, and takes it when the window ends', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
    TestBed.inject(CatalogRefresh).request();
    await settle();
    controller.expectNone((r) => r.url === MINE);

    window.close();
    await settle();
    mine((cursor) => cursor === null).flush({ items: [product('a')], nextCursor: null });
    await settle();
  });

  it('forgets the last subject’s list and reads the next one’s', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    page().askToWithdraw(page().products()[0]);

    user.set({
      username: 'other',
      subject: 'subject-other',
      permissions: ['catalog:write'],
      expiresAt: 0,
    });
    fixture.detectChanges();

    expect(page().products()).toEqual([]);
    expect(page().confirming()).toBeNull();
    mine().flush({ items: [product('b')], nextCursor: null });
    await settle();
    expect(
      page()
        .products()
        .map((p) => p.productId),
    ).toEqual(['b']);
  });

  it('drops a withdrawal reply that lands for a subject who has gone', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const refresh = TestBed.inject(CatalogRefresh);
    const before = refresh.current();

    page().withdraw(page().products()[0]);
    const request = controller.expectOne(withdrawalOf('a'));
    user.set(null);
    fixture.detectChanges();

    request.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(refresh.current()).toBe(before);
  });

  it('drops a refusal that lands for a subject who has gone', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    const request = controller.expectOne(withdrawalOf('a'));
    user.set(null);
    fixture.detectChanges();

    request.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
    await settle();
    expect(page().actionError()).toBeNull();
  });

  it('drops a page that lands after a reload superseded it', async () => {
    mine().flush({ items: [product('a')], nextCursor: 'next' });
    await settle();

    page().loadMore();
    const stale = mine((cursor) => cursor === 'next');
    page().reload();
    const fresh = mine((cursor) => cursor === null);

    fresh.flush({ items: [product('c')], nextCursor: null });
    stale.flush({ items: [product('b')], nextCursor: null });
    await settle();
    expect(
      page()
        .products()
        .map((p) => p.productId),
    ).toEqual(['c']);
  });

  it('drops a failure that lands after a reload superseded it', async () => {
    mine().flush({ items: [product('a')], nextCursor: 'next' });
    await settle();

    page().loadMore();
    const stale = mine((cursor) => cursor === 'next');
    page().reload();
    const fresh = mine((cursor) => cursor === null);

    // The stale failure lands after the fresh page: in the other order the fresh
    // page clears the error itself, and the guard goes untested.
    fresh.flush({ items: [product('a')], nextCursor: 'more' });
    await settle();
    stale.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
    await settle();
    expect(page().error()).toBeNull();
    expect(page().canLoadMore()).toBe(true);
  });

  describe('repricing (#176)', () => {
    const priceOf = (id: string) => `http://localhost:5000/api/v1/catalog/products/${id}/price`;

    async function listed(...items: OwnProduct[]): Promise<void> {
      mine().flush({ items, nextCursor: null });
      await settle();
    }

    function type(amount: number | null): void {
      page().priceControl.setValue(amount);
    }

    it('offers Reprice on a live row and none on a withdrawn one', async () => {
      await listed(product('a'), product('b', '2026-10-18T02:57:29Z'));

      const rows = fixture.nativeElement.querySelectorAll('[data-testid="own-product"]');
      expect(rows[0].querySelector('[data-testid="reprice"]')).not.toBeNull();
      expect(rows[1].querySelector('[data-testid="reprice"]')).toBeNull();
    });

    it('says a draft is one and has no price yet, offers it no Reprice and sends none', async () => {
      await listed({ ...product('a'), amount: null, currency: null, status: 'Draft' });

      const row = fixture.nativeElement.querySelector('[data-testid="own-product"]');
      expect(row.querySelector('[data-testid="draft"]')?.textContent).toContain('not on sale');
      expect(row.textContent).not.toContain('Published');
      expect(row.querySelector('[data-testid="unpriced"]')?.textContent).toContain('No price yet');
      expect(row.querySelector('[data-testid="reprice"]')).toBeNull();
      expect(row.querySelector('[data-testid="withdraw"]')).not.toBeNull();

      const sendReprice = (page() as unknown as { sendReprice(p: OwnProduct, n: number): boolean }).sendReprice;
      expect(sendReprice.call(page(), page().products()[0], 5)).toBe(false);
      controller.expectNone(priceOf('a'));
    });

    it('opens on the product’s own price, in its own currency, and Cancel sends nothing', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      fixture.detectChanges();

      expect(page().pricing()).toBe('a');
      expect(page().priceControl.value).toBe(12.5);
      const input: HTMLElement & { label?: string } =
        fixture.nativeElement.querySelector('[data-testid="price-input"]');
      // A property binding on the Ionic element, so a property and not an attribute.
      expect(input.label).toBe('New price in EUR');

      page().cancelReprice();
      expect(page().pricing()).toBeNull();
      controller.expectNone(priceOf('a'));
    });

    it('puts the amount as typed with the product’s currency, then refreshes and reads the row back', async () => {
      await listed(product('a'));
      const refresh = TestBed.inject(CatalogRefresh);
      const before = refresh.current();

      page().askToReprice(page().products()[0]);
      type(54.9);
      page().reprice(page().products()[0]);
      const request = controller.expectOne(priceOf('a'));
      expect(request.request.method).toBe('PUT');
      expect(request.request.body.amount).toBe(54.9);
      expect(request.request.body.currency).toBe('EUR');
      expect(request.request.body.commandId).toMatch(/^[0-9a-f-]{36}$/);
      expect(page().isRepricing(page().products()[0])).toBe(true);

      request.flush(null, { status: 204, statusText: 'No Content' });
      await settle();

      expect(refresh.current()).toBe(before + 1);
      expect(page().pricing()).toBeNull();
      expect(page().isRepricing(page().products()[0])).toBe(false);
      // The server's price is the one shown: the row is read back, never patched.
      expect(page().products()[0].amount).toBe(12.5);
      mine().flush({ items: [{ ...product('a'), amount: 54.9 }], nextCursor: null });
      await settle();
      expect(page().products()[0].amount).toBe(54.9);
    });

    it('sends a price of nothing, since nothing is a price', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(0);
      expect(page().priceControl.valid).toBe(true);
      page().reprice(page().products()[0]);

      expect(controller.expectOne(priceOf('a')).request.body.amount).toBe(0);
    });

    it('sends nothing for a blank field, rather than a null the backend would turn into a 400', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(null);
      page().reprice(page().products()[0]);

      controller.expectNone(priceOf('a'));
      expect(page().priceControl.invalid).toBe(true);
    });

    it('sends nothing for a withdrawn product', async () => {
      const withdrawn = product('a', '2026-10-18T02:57:29Z');
      await listed(withdrawn);

      page().askToReprice(withdrawn);
      type(3);
      page().reprice(withdrawn);

      controller.expectNone(priceOf('a'));
    });

    it('puts a 400’s Amount messages under the field and keeps the rest in the banner', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(-1);
      page().reprice(page().products()[0]);
      controller
        .expectOne(priceOf('a'))
        .flush(
          { status: 400, errors: { Amount: ['Must be at least 0.'], CommandId: ['Required.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
      await settle();
      fixture.detectChanges();

      expect(page().priceMessages()).toEqual(['Must be at least 0.']);
      expect(page().actionError()?.fields).toEqual({ CommandId: ['Required.'] });
      expect(fixture.nativeElement.querySelector('[data-field="amount"]')?.textContent).toContain(
        'Must be at least 0.',
      );
      // The editor stays open, with what was typed.
      expect(page().pricing()).toBe('a');
      expect(page().priceControl.value).toBe(-1);
    });

    it('drops the banner’s fields when every key landed on the field', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(-1);
      page().reprice(page().products()[0]);
      controller
        .expectOne(priceOf('a'))
        .flush(
          { status: 400, errors: { Amount: ['Must be at least 0.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
      await settle();

      expect(page().actionError()?.kind).toBe('validation');
      expect(page().actionError()?.fields).toBeUndefined();
    });

    it('mints a new id after an edit that follows a validation failure, and clears the messages', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(-1);
      page().reprice(page().products()[0]);
      const first = controller.expectOne(priceOf('a'));
      const firstId = first.request.body.commandId;
      first.flush(
        { status: 400, errors: { Amount: ['Must be at least 0.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
      await settle();

      type(5);
      expect(page().priceMessages()).toEqual([]);
      page().reprice(page().products()[0]);
      const second = controller.expectOne(priceOf('a'));
      expect(second.request.body.commandId).not.toBe(firstId);
      second.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('holds the id through a second press’s validation refusal while the first is out (#425)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(5);
      page().reprice(page().products()[0]);
      const slow = controller.expectOne(priceOf('a'));
      const firstId = slow.request.body.commandId;

      type(-1);
      page().reprice(page().products()[0]);
      controller
        .expectOne(priceOf('a'))
        .flush(
          { status: 400, errors: { Amount: ['Must be at least 0.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
      await settle();

      type(6);
      page().reprice(page().products()[0]);
      const third = controller.expectOne(priceOf('a'));
      expect(third.request.body.commandId).toBe(firstId);

      slow.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      third.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('retries a failed reprice under the same id, since it may have committed', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      const first = controller.expectOne(priceOf('a'));
      const id = first.request.body.commandId;
      first.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      await settle();
      expect(page().actionError()?.kind).toBe('retry');
      expect(page().pricing()).toBe('a');

      page().reprice(page().products()[0]);
      const second = controller.expectOne(priceOf('a'));
      expect(second.request.body.commandId).toBe(id);
      second.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('uses a fresh id for the next reprice once one has landed', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      const first = controller.expectOne(priceOf('a'));
      const id = first.request.body.commandId;
      first.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();

      page().askToReprice(page().products()[0]);
      type(10);
      page().reprice(page().products()[0]);
      const second = controller.expectOne(priceOf('a'));
      expect(second.request.body.commandId).not.toBe(id);
      second.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('keeps a reprice’s id apart from the same product’s withdrawal', async () => {
      await listed(product('a'));

      page().withdraw(page().products()[0]);
      const withdrawal = controller.expectOne(withdrawalOf('a'));
      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      const reprice = controller.expectOne(priceOf('a'));

      expect(reprice.request.body.commandId).not.toBe(withdrawal.request.body.commandId);
      withdrawal.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      reprice.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      await settle();
    });

    it('reads already_committed as the reprice it reports', async () => {
      await listed(product('a'));
      const refresh = TestBed.inject(CatalogRefresh);
      const before = refresh.current();

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      controller
        .expectOne(priceOf('a'))
        .flush(
          { title: 'Conflict', status: 409, code: 'command.already_committed' },
          { status: 409, statusText: 'Conflict' },
        );
      await settle();

      expect(page().actionError()).toBeNull();
      expect(page().pricing()).toBeNull();
      expect(refresh.current()).toBe(before + 1);
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('says an edited reprice was not applied when its id was already used, and reads the list', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      controller
        .expectOne(priceOf('a'))
        .flush({ title: 'Conflict', status: 409, code: 'command.id_reused' }, { status: 409, statusText: 'Conflict' });
      await settle();

      expect(page().actionError()?.kind).toBe('idReused');
      expect(page().pricing()).toBeNull();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('still says an edited second press was not applied when the first press’s 204 landed before its id_reused (#554)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      type(10);
      page().reprice(page().products()[0]);
      // Typed back to what the first press sent, so its success has nothing to say.
      type(9);
      const [first, second] = controller.match(priceOf('a'));
      first.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();

      second.flush(
        { title: 'Conflict', status: 409, code: 'command.id_reused' },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();

      expect(page().actionError()?.kind).toBe('idReused');
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('leaves a newer press’s editor alone when a retired id’s id_reused lands late (#554)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      type(10);
      page().reprice(page().products()[0]);
      const [first, stale] = controller.match(priceOf('a'));
      first.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();

      // The seller reopens the editor and presses again, under a new id.
      page().askToReprice(page().products()[0]);
      type(11);
      page().reprice(page().products()[0]);
      const newer = controller.expectOne(priceOf('a'));

      stale.flush(
        { title: 'Conflict', status: 409, code: 'command.id_reused' },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();
      // The first success already said so, and this press is the correction.
      expect(page().actionError()).toBeNull();
      expect(page().pricing()).toBe('a');

      newer.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(page().pricing()).toBeNull();
      expect(page().actionError()).toBeNull();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    describe('an amount changed while its reprice was out', () => {
      const conflict = (code: string) => ({ title: 'Conflict', status: 409, code });
      const CONFLICT = { status: 409, statusText: 'Conflict' };
      const NO_CONTENT = { status: 204, statusText: 'No Content' };

      /** Two presses with the price corrected from 1 to 100 between them, both unanswered. */
      async function pressTwice() {
        await listed(product('a'));
        page().askToReprice(page().products()[0]);
        type(1);
        page().reprice(page().products()[0]);
        type(100);
        page().reprice(page().products()[0]);
        return controller.match(priceOf('a'));
      }

      async function rereadAt(amount: number): Promise<void> {
        mine().flush({ items: [{ ...product('a'), amount }], nextCursor: null });
        await settle();
      }

      it('keeps the editor and says so, the second press refused before the first success', async () => {
        const [first, second] = await pressTwice();

        second.flush(conflict('request.in_progress'), CONFLICT);
        await settle();
        first.flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);

        expect(page().actionError()?.kind).toBe('idReused');
        expect(page().pricing()).toBe('a');
        expect(page().priceControl.value).toBe(100);

        page().reprice(page().products()[0]);
        const corrected = controller.expectOne(priceOf('a'));
        expect(corrected.request.body.amount).toBe(100);
        expect(corrected.request.body.commandId).not.toBe(first.request.body.commandId);
        corrected.flush(null, NO_CONTENT);
        await settle();
        await rereadAt(100);
        expect(page().actionError()).toBeNull();
        expect(page().pricing()).toBeNull();
      });

      it('says it once when the second press is refused after the first success', async () => {
        const [first, second] = await pressTwice();

        first.flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);
        expect(page().actionError()?.kind).toBe('idReused');

        second.flush(conflict('command.id_reused'), CONFLICT);
        await settle();

        // Nothing is read again: `verify()` would find the request.
        expect(page().actionError()?.kind).toBe('idReused');
        expect(page().pricing()).toBe('a');
        expect(page().priceControl.value).toBe(100);
      });

      it('keeps an amount that was typed and never sent', async () => {
        await listed(product('a'));
        page().askToReprice(page().products()[0]);
        type(1);
        page().reprice(page().products()[0]);
        type(100);
        controller.expectOne(priceOf('a')).flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);

        expect(page().actionError()?.kind).toBe('idReused');
        expect(page().priceControl.value).toBe(100);
        expect(page().pricing()).toBe('a');
      });

      it('says so for a second press whose editor was closed, and leaves it closed', async () => {
        const [first, second] = await pressTwice();
        page().cancelReprice();

        second.flush(conflict('request.in_progress'), CONFLICT);
        first.flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);

        expect(page().actionError()?.kind).toBe('idReused');
        expect(page().pricing()).toBeNull();
      });

      it('says nothing of an amount that was typed and cancelled', async () => {
        await listed(product('a'));
        page().askToReprice(page().products()[0]);
        type(1);
        page().reprice(page().products()[0]);
        type(100);
        page().cancelReprice();
        controller.expectOne(priceOf('a')).flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);

        expect(page().actionError()).toBeNull();
      });

      it('takes an editor reopened and left alone for no change', async () => {
        await listed(product('a'));
        page().askToReprice(page().products()[0]);
        type(1);
        page().reprice(page().products()[0]);
        page().cancelReprice();
        page().askToReprice(page().products()[0]);
        expect(page().priceControl.value).toBe(12.5);
        controller.expectOne(priceOf('a')).flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);

        expect(page().actionError()).toBeNull();
        expect(page().pricing()).toBeNull();
      });

      it('closes the editor when the press that succeeded carried the correction', async () => {
        const [first, second] = await pressTwice();

        first.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
        second.flush(null, NO_CONTENT);
        await settle();
        await rereadAt(100);

        expect(page().actionError()).toBeNull();
        expect(page().pricing()).toBeNull();
      });

      it('shows already_committed and keeps the editor when either amount may be the one applied', async () => {
        const [first, second] = await pressTwice();

        first.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
        second.flush(conflict('command.already_committed'), CONFLICT);
        await settle();
        await rereadAt(1);

        expect(page().actionError()?.kind).toBe('alreadyCommitted');
        expect(page().pricing()).toBe('a');
        expect(page().priceControl.value).toBe(100);
      });

      it('still says an amount was not applied when already_committed landed first and could not say so', async () => {
        const [first, second] = await pressTwice();

        first.flush(conflict('command.already_committed'), CONFLICT);
        await settle();
        await rereadAt(1);
        expect(page().actionError()?.kind).toBe('alreadyCommitted');
        second.flush(conflict('command.id_reused'), CONFLICT);
        await settle();

        expect(page().actionError()?.kind).toBe('idReused');
        expect(page().pricing()).toBe('a');
        await rereadAt(1);
      });

      it('closes the editor on already_committed when the other amount went out under an id since released', async () => {
        await listed(product('a'));
        const press = (amount: number) => {
          type(amount);
          page().reprice(page().products()[0]);
          return controller.expectOne(priceOf('a'));
        };
        page().askToReprice(page().products()[0]);
        const refused = press(-1);
        refused.flush(
          { status: 400, errors: { Amount: ['Must be at least 0.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
        await settle();
        const failed = press(100);
        expect(failed.request.body.commandId).not.toBe(refused.request.body.commandId);
        failed.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
        await settle();
        press(100).flush(conflict('command.already_committed'), CONFLICT);
        await settle();
        await rereadAt(100);

        expect(page().actionError()).toBeNull();
        expect(page().pricing()).toBeNull();
      });

      it('does not replay a refused second press once the first success has kept the editor', async () => {
        let finishSignIn: () => void = () => undefined;
        signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));
        const [first, second] = await pressTwice();

        second.flush(UNAUTH, UNAUTH_INIT);
        await settle();
        first.flush(null, NO_CONTENT);
        await settle();
        await rereadAt(1);
        finishSignIn();
        await settle();

        controller.expectNone(priceOf('a'));
        expect(page().actionError()?.kind).toBe('idReused');
      });
    });

    // The two 422 rows each send their own `code` (the 404 row sends none), so
    // handling that singled one code out would be seen by that code's row
    // rather than pass on a body both rows share.
    it.each([
      ['a 422 product.withdrawn', 422, 'product.withdrawn'],
      ['a 422 product.currency_fixed', 422, 'product.currency_fixed'],
      ['a 404 for a product this account no longer owns', 404, undefined],
    ])('closes the editor, shows why and reads the list again on %s', async (_n, status, code) => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      controller
        .expectOne(priceOf('a'))
        .flush({ title: 'Refused', status, ...(code === undefined ? {} : { code }) }, { status, statusText: '' });
      await settle();

      expect(page().actionError()).not.toBeNull();
      expect(page().pricing()).toBeNull();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('signs in on a 401 and sends the same reprice once more, for the same subject', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      const first = controller.expectOne(priceOf('a'));
      const id = first.request.body.commandId;
      first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await settle();

      expect(signIn).toHaveBeenCalledOnce();
      const replay = controller.expectOne(priceOf('a'));
      expect(replay.request.body.commandId).toBe(id);
      expect(replay.request.body.amount).toBe(9);

      // A second 401 is a loop, not a replay.
      replay.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await settle();
      controller.expectNone(priceOf('a'));
    });

    it('replays nothing when a different subject signs in, and forgets the open editor', async () => {
      await listed(product('a'));
      signIn.mockImplementation(async () => {
        user.set({
          username: 'other',
          subject: 'subject-other',
          permissions: ['catalog:write'],
          expiresAt: 0,
        });
      });

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      controller.expectOne(priceOf('a')).flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await settle();

      controller.expectNone(priceOf('a'));
      expect(page().pricing()).toBeNull();
      mine().flush({ items: [], nextCursor: null });
      await settle();
    });

    it('keeps the one replay when the sign-in returned into a closed window and sent nothing (#542)', async () => {
      await listed(product('a'));
      const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
      signIn.mockImplementationOnce(async () => {
        window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
      });

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      controller.expectOne(priceOf('a')).flush(UNAUTH, UNAUTH_INIT);
      await settle();
      controller.expectNone(priceOf('a'));

      window.close();
      page().reprice(page().products()[0]);
      controller.expectOne(priceOf('a')).flush(UNAUTH, UNAUTH_INIT);
      await settle();

      expect(signIn).toHaveBeenCalledTimes(2);
      controller.expectOne(priceOf('a')).flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('replays a reprice once when two presses are refused before one sign-in resolves (#533)', async () => {
      await listed(product('a'));
      const releases: (() => void)[] = [];
      signIn.mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      page().reprice(page().products()[0]);
      const [first, second] = controller.match(priceOf('a'));
      first.flush(UNAUTH, UNAUTH_INIT);
      second.flush(UNAUTH, UNAUTH_INIT);
      expect(releases).toHaveLength(2);
      releases.forEach((release) => release());
      await settle();

      const replays = controller.match(priceOf('a'));
      expect(replays).toHaveLength(1);
      expect(page().actionError()).toBeNull();
      replays[0].flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('says nothing of a late 401 while the reprice’s replay is out (#653)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      page().reprice(page().products()[0]);
      const [first, second] = controller.match(priceOf('a'));
      first.flush(UNAUTH, UNAUTH_INIT);
      await settle();
      const replay = controller.expectOne(priceOf('a'));
      second.flush(UNAUTH, UNAUTH_INIT);
      await settle();

      controller.expectNone(priceOf('a'));
      expect(page().actionError()).toBeNull();
      replay.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
    });

    it('says it was not sent while only a reprice it will drop is out (#732)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      page().reprice(page().products()[0]);
      const [first, retired] = controller.match(priceOf('a'));
      first.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();

      page().askToReprice(page().products()[0]);
      type(10);
      page().reprice(page().products()[0]);
      controller.expectOne(priceOf('a')).flush(UNAUTH, UNAUTH_INIT);
      await settle();
      controller.expectOne(priceOf('a')).flush(UNAUTH, UNAUTH_INIT);
      await settle();

      controller.expectNone(priceOf('a'));
      expect(page().actionError()).toMatchObject({ kind: 'retry', title: 'That was not sent.' });
      retired.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      await settle();
    });

    it('drops a second press’s late failure once the first has repriced the product (#554)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      page().reprice(page().products()[0]);
      const [first, second] = controller.match(priceOf('a'));
      first.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();
      expect(page().pricing()).toBeNull();

      second.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      await settle();

      expect(page().actionError()).toBeNull();
      expect(page().isRepricing(page().products()[0])).toBe(false);
    });

    it('sends nothing again when a second press’s late 401 follows the first’s success (#554)', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      page().reprice(page().products()[0]);
      const [first, second] = controller.match(priceOf('a'));
      first.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a')], nextCursor: null });
      await settle();

      second.flush(UNAUTH, UNAUTH_INIT);
      await settle();

      expect(signIn).not.toHaveBeenCalled();
      controller.expectNone(priceOf('a'));
      expect(page().actionError()).toBeNull();
    });

    it('drops a reply that lands for a subject who has gone', async () => {
      await listed(product('a'));

      const row = page().products()[0];
      page().askToReprice(row);
      type(9);
      page().reprice(row);
      const request = controller.expectOne(priceOf('a'));
      user.set({
        username: 'other',
        subject: 'subject-other',
        permissions: ['catalog:write'],
        expiresAt: 0,
      });
      fixture.detectChanges();
      await settle();
      mine().flush({ items: [], nextCursor: null });

      request.flush(null, { status: 204, statusText: 'No Content' });
      await settle();

      expect(page().isRepricing(row)).toBe(false);
      expect(page().actionError()).toBeNull();
    });

    it('replays the amount it was refused with, not whatever the shared field holds by then', async () => {
      await listed(product('a'), product('b'));
      let finishSignIn: () => void = () => undefined;
      signIn.mockImplementation(() => new Promise<void>((resolve) => (finishSignIn = resolve)));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      const first = controller.expectOne(priceOf('a'));
      const id = first.request.body.commandId;
      first.flush({ title: 'Unauthorized', status: 401 }, { status: 401, statusText: '' });
      await settle();

      // Nothing is replayed while the sign-in is out.
      controller.expectNone(priceOf('a'));

      // While the sign-in is out, the seller opens another row and types there.
      page().askToReprice(page().products()[1]);
      type(77);
      finishSignIn();
      await settle();

      const replay = controller.expectOne(priceOf('a'));
      expect(replay.request.body.commandId).toBe(id);
      expect(replay.request.body.amount).toBe(9);
      expect(replay.request.body.currency).toBe('EUR');
      replay.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      mine().flush({ items: [product('a'), product('b')], nextCursor: null });
      await settle();
    });

    it('keeps one row’s late answer off another row’s open editor', async () => {
      await listed(product('a'), product('b'));

      page().askToReprice(page().products()[0]);
      type(-1);
      page().reprice(page().products()[0]);
      const late = controller.expectOne(priceOf('a'));
      expect(page().isRepricing(page().products()[0])).toBe(true);

      page().askToReprice(page().products()[1]);
      fixture.detectChanges();
      expect(page().isRepricing(page().products()[1])).toBe(false);
      expect(fixture.nativeElement.querySelector('[data-testid="repricing"]')).toBeNull();

      late.flush(
        { status: 400, errors: { Amount: ['Must be at least 0.'] } },
        { status: 400, statusText: 'Bad Request' },
      );
      await settle();
      fixture.detectChanges();

      expect(page().pricing()).toBe('b');
      expect(page().priceMessages()).toEqual([]);
      expect(fixture.nativeElement.querySelector('[data-field="amount"]')).toBeNull();
    });

    it('keeps one row’s success from clearing another row’s messages', async () => {
      await listed(product('a'), product('b'));

      page().askToReprice(page().products()[1]);
      type(-1);
      page().reprice(page().products()[1]);
      controller
        .expectOne(priceOf('b'))
        .flush(
          { status: 400, errors: { Amount: ['Must be at least 0.'] } },
          { status: 400, statusText: 'Bad Request' },
        );
      await settle();
      expect(page().priceMessages()).toEqual(['Must be at least 0.']);

      // A's reprice lands while B's editor, with its messages, is open.
      const a = product('a');
      (page() as unknown as { sendReprice(p: OwnProduct, n: number): void }).sendReprice(a, 5);
      controller.expectOne(priceOf('a')).flush(null, { status: 204, statusText: 'No Content' });
      await settle();

      expect(page().pricing()).toBe('b');
      expect(page().priceMessages()).toEqual(['Must be at least 0.']);
      mine().flush({ items: [product('a'), product('b')], nextCursor: null });
      await settle();
    });

    it('holds the id through an edit after a 502, and an id_reused then says the edit was not applied', async () => {
      await listed(product('a'));

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);
      const first = controller.expectOne(priceOf('a'));
      const id = first.request.body.commandId;
      first.flush({ title: 'Bad Gateway', status: 502 }, { status: 502, statusText: '' });
      await settle();

      // Edited after a failure that may have committed: the id stays, because
      // a fresh one for a changed amount would be a second reprice if the first
      // had landed.
      type(10);
      page().reprice(page().products()[0]);
      const second = controller.expectOne(priceOf('a'));
      expect(second.request.body.commandId).toBe(id);
      expect(second.request.body.amount).toBe(10);
      second.flush(
        { title: 'Conflict', status: 409, code: 'command.id_reused' },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();

      expect(page().actionError()?.kind).toBe('idReused');
      expect(page().pricing()).toBeNull();
      mine().flush({ items: [{ ...product('a'), amount: 9 }], nextCursor: null });
      await settle();
      expect(page().products()[0].amount).toBe(9);
    });

    it('stays shut while the gateway’s window is closed', async () => {
      await listed(product('a'));
      TestBed.inject(RateLimitWindows).forPartition('authenticated').open({
        kind: 'rateLimited',
        title: '',
        detail: null,
        retryAfterSeconds: 30,
      });

      page().askToReprice(page().products()[0]);
      type(9);
      page().reprice(page().products()[0]);

      controller.expectNone(priceOf('a'));
    });
  });

  it('drops the sign-in banner when a completed sign-in sends no replay, the window being open (#599)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    signIn.mockImplementationOnce(async () => {
      window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
    });

    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();

    controller.expectNone(withdrawalOf('a'));
    expect(page().actionError()).toBeNull();
    window.close();
  });

  it('says it was not sent when a completed sign-in sends no replay, the bound being spent (#599, #610)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();

    expect(signIn).toHaveBeenCalledTimes(2);
    controller.expectNone(withdrawalOf('a'));
    expect(page().actionError()).toMatchObject({ kind: 'retry', title: 'That was not sent.' });
  });

  it('leaves the countdown to speak when the bound is spent and a window is open (#610)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');

    page().withdraw(page().products()[0]);
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();
    signIn.mockImplementationOnce(async () => {
      window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
    });
    controller.expectOne(withdrawalOf('a')).flush(UNAUTH, UNAUTH_INIT);
    await settle();

    controller.expectNone(withdrawalOf('a'));
    expect(page().actionError()).toBeNull();
    window.close();
  });

  it('reads the list again when a renewed token arrives after a 401 on the read (#600)', async () => {
    mine().flush(UNAUTH, UNAUTH_INIT);
    await settle();
    expect(page().error()).toMatchObject({ kind: 'signIn' });

    // The native renewal lands: same seller, a later expiry.
    user.set({ ...user()!, expiresAt: 1_800_000_000 });
    fixture.detectChanges();
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    expect(page().error()).toBeNull();
    expect(
      page()
        .products()
        .map((p) => p.productId),
    ).toEqual(['a']);
  });

  it('reads again when the renewal lands before the 401 of the read sent without it (#832)', async () => {
    const refused = mine();
    user.set({ ...user()!, expiresAt: 1_800_000_000 });
    await settle();
    refused.flush(UNAUTH, UNAUTH_INIT);
    await settle();

    // A refusal of the renewed token itself is not asked about again.
    mine().flush(UNAUTH, UNAUTH_INIT);
    await settle();
    controller.expectNone((r) => r.url === MINE);
    expect(page().error()).toMatchObject({ kind: 'signIn' });
  });

  it('holds the read a renewal asks for until the open window closes (#832)', async () => {
    const window = TestBed.inject(RateLimitWindows).forPartition('authenticated');
    mine().flush(UNAUTH, UNAUTH_INIT);
    window.open({ kind: 'rateLimited', title: '', detail: null, retryAfterSeconds: 30 });
    user.set({ ...user()!, expiresAt: 1_800_000_000 });
    await settle();
    controller.expectNone((r) => r.url === MINE);

    window.close();
    await settle();
    mine().flush({ items: [product('a')], nextCursor: null });
    expect(page().error()).toBeNull();
  });

  it('does not read again on a renewed token when the list did not fail with a 401 (#600)', async () => {
    mine().flush({ items: [product('a')], nextCursor: null });
    await settle();

    user.set({ ...user()!, expiresAt: 1_800_000_000 });
    fixture.detectChanges();

    controller.expectNone((r) => r.url === MINE);
  });
});

describe('OwnProductsComponent inside an open authenticated rate-limit window (#572)', () => {
  const refusal = {
    kind: 'rateLimited',
    title: 'Too many requests',
    detail: null,
    retryAfterSeconds: 30,
  } as const;
  let controller: HttpTestingController;
  let user: WritableSignal<CurrentUser | null>;

  function build(opened: boolean): ComponentFixture<OwnProductsComponent> {
    user = signal<CurrentUser | null>({
      username: 'demo',
      subject: 'subject-demo',
      permissions: ['catalog:write'],
      expiresAt: 0,
    });
    TestBed.configureTestingModule({
      imports: [OwnProductsComponent],
      providers: [
        provideHttpClient(withInterceptors([rateLimitInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { signIn: vi.fn(), user: () => user, accessToken: () => 't' } },
      ],
    });
    if (opened) TestBed.inject(RateLimitWindows).forPartition('authenticated').open(refusal);
    const built = TestBed.createComponent(OwnProductsComponent);
    controller = TestBed.inject(HttpTestingController);
    built.detectChanges();
    return built;
  }

  const authenticated = () => TestBed.inject(RateLimitWindows).forPartition('authenticated');

  it('holds the constructor’s read, and sends it once the window closes', async () => {
    const built = build(true);
    await built.whenStable();
    controller.expectNone((r) => r.url === MINE);

    authenticated().close();
    await built.whenStable();

    controller.expectOne((r) => r.url === MINE).flush({ items: [product('a')], nextCursor: null });
    await built.whenStable();
    expect(built.componentInstance.products().map((p) => p.productId)).toEqual(['a']);
    controller.verify();
  });

  it('holds the read a changed subject asks for, and sends it once the window closes', async () => {
    const built = build(false);
    controller.expectOne((r) => r.url === MINE).flush({ items: [product('a')], nextCursor: null });
    await built.whenStable();
    authenticated().open(refusal);

    user.set({
      username: 'other',
      subject: 'subject-other',
      permissions: ['catalog:write'],
      expiresAt: 0,
    });
    built.detectChanges();
    await built.whenStable();
    controller.expectNone((r) => r.url === MINE);

    authenticated().close();
    await built.whenStable();
    controller.expectOne((r) => r.url === MINE).flush({ items: [], nextCursor: null });
    controller.verify();
  });
});
