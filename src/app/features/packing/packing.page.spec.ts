import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackingQueueOrder } from '@core/api/types';
import { hydrated } from '@shared/testing/hydrated';
import { PACKING_READ_MS } from './packer';
import { PackingPage } from './packing.page';
import { Bench, ORDER_ID, PACKING, bench, packer } from './testing/packing-bench';

const QUEUE = `${PACKING}/orders`;

function row(overrides: Partial<PackingQueueOrder> = {}): PackingQueueOrder {
  return {
    orderId: ORDER_ID,
    placedAt: '2026-12-14T08:00:00Z',
    lineCount: 6,
    claimedBy: null,
    claimLapsesAt: null,
    proposalOpen: false,
    ...overrides,
  };
}

describe('PackingPage', () => {
  let queue: Bench<PackingPage>;

  const answer = (items: readonly PackingQueueOrder[], nextCursor: string | null = null) => {
    queue.controller.expectOne(QUEUE).flush({ items, nextCursor });
    queue.fixture.detectChanges();
  };
  const tick = () => {
    vi.advanceTimersByTime(PACKING_READ_MS);
    queue.fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    queue = bench(PackingPage);
    queue.controller.expectNone(QUEUE);
    queue.fixture.componentInstance.ionViewWillEnter();
    queue.fixture.detectChanges();
  });

  afterEach(async () => {
    await hydrated(queue.fixture.nativeElement);
    queue.fixture.destroy();
    vi.useRealTimers();
    queue.controller.verify();
  });

  it('names an order by the end of its id, with its lines and whose it is', () => {
    answer([
      row(),
      row({ orderId: 'o2', claimedBy: 'another' }),
      row({ orderId: 'o3', claimedBy: 'caller', proposalOpen: true }),
    ]);

    const rows = [...queue.fixture.nativeElement.querySelectorAll('[data-testid="packing-row"]')];
    const texts = rows.map((r: HTMLElement) => r.textContent?.replace(/\s+/g, ' '));
    expect(texts[0]).toContain('7F3A21');
    expect(texts[0]).toContain('Lines: 6');
    expect(texts[0]).not.toContain('Taken');
    expect(texts[1]).toContain('Taken');
    expect(texts[2]).toContain('Yours');
    expect(texts[2]).toContain("Waiting for the customer's answer");
  });

  it('says there is nothing to pack, and goes on saying it while it looks again', () => {
    answer([]);
    expect(queue.text()).toContain('Nothing to pack');

    tick();
    expect(queue.text()).toContain('Nothing to pack');
    expect(queue.fixture.nativeElement.querySelector('app-skeleton-list')).toBeNull();
    answer([row()]);
    expect(queue.text()).not.toContain('Nothing to pack');
  });

  it('is read again on the timer, and not once the page is left', () => {
    answer([row()]);
    tick();
    answer([row({ claimedBy: 'another' })]);
    expect(queue.text()).toContain('Taken');

    queue.fixture.componentInstance.ionViewWillLeave();
    queue.fixture.detectChanges();
    tick();
    queue.controller.expectNone(QUEUE);
  });

  it('leaves a later page on screen alone', () => {
    answer([row()], 'c1');
    queue.fixture.componentInstance['list'].loadMore();
    queue.controller
      .expectOne(`${QUEUE}?cursor=c1`)
      .flush({ items: [row({ orderId: 'o2' })], nextCursor: null });

    tick();
    queue.controller.expectNone(QUEUE);
  });

  it('raises a failed look and tries again at the next tick', () => {
    answer([row()]);
    tick();
    queue.controller.expectOne(QUEUE).flush(null, { status: 503, statusText: '' });
    queue.fixture.detectChanges();
    expect(queue.text()).toContain('temporarily unavailable');
    expect(queue.text()).toContain('7F3A21');

    tick();
    answer([row()]);
    expect(queue.text()).not.toContain('temporarily unavailable');
  });

  it('names the permission a refused read needed', () => {
    queue.controller.expectOne(QUEUE).flush(null, { status: 403, statusText: '' });
    queue.fixture.detectChanges();

    expect(queue.text()).toContain('orders:fulfil');
  });

  it('forgets the queue when the session ends, and drops the read that was out', () => {
    answer([row()]);
    tick();
    const out = queue.controller.expectOne(QUEUE);

    queue.user.set(null);
    queue.fixture.detectChanges();
    out.flush({ items: [row()], nextCursor: null });
    queue.fixture.detectChanges();

    expect(queue.text()).not.toContain('7F3A21');
    tick();
    queue.controller.expectNone(QUEUE);
  });

  it('forgets the queue when the token stops carrying the permission', () => {
    answer([row()]);
    queue.user.set({ ...packer, permissions: ['orders:write'] });
    queue.fixture.detectChanges();

    expect(queue.text()).not.toContain('7F3A21');
  });

  it('reads for the next packer, who sees none of the last one’s rows meanwhile', () => {
    answer([row({ claimedBy: 'caller' })]);
    queue.user.set({ ...packer, subject: 'b' });
    queue.fixture.detectChanges();

    expect(queue.text()).not.toContain('Yours');
    answer([row({ claimedBy: 'another' })]);
    expect(queue.text()).toContain('Taken');
  });
});
