import { TestRequest } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackingOrder } from '@core/api/types';
import { hydrated } from '@shared/testing/hydrated';
import { PACKING_READ_MS } from './packer';
import { PackingOrderPage } from './packing-order.page';
import { Bench, NO_CONTENT, ORDER_ID, PACKING, bench, packingOrder } from './testing/packing-bench';

const ORDER = `${PACKING}/orders/${ORDER_ID}`;

describe('PackingOrderPage: an order moved while it is packed', () => {
  let page: Bench<PackingOrderPage>;

  const find = <E extends HTMLElement>(selector: string) =>
    page.fixture.nativeElement.querySelector(selector) as E | null;
  const answer = (overrides: Partial<PackingOrder> = {}) => {
    page.controller.expectOne(ORDER).flush(packingOrder(overrides));
    page.fixture.detectChanges();
  };
  const press = (label: string) => {
    const button = page.button(label);
    expect(button, label).toBeDefined();
    button?.click();
    page.fixture.detectChanges();
  };
  /** The quantity field of the line at `index`, typed into as Ionic reports it. */
  const type = (index: number, value: string) => {
    const field = page.fixture.nativeElement.querySelectorAll('ion-input')[index];
    field.dispatchEvent(new CustomEvent('ionInput', { detail: { value } }));
    page.fixture.detectChanges();
  };
  const sent = (method: string, path: string): TestRequest =>
    page.controller.expectOne({ method, url: `${ORDER}${path}` });
  const take = (request: TestRequest) => {
    request.flush(null, NO_CONTENT);
    page.fixture.detectChanges();
  };
  const tick = () => {
    vi.advanceTimersByTime(PACKING_READ_MS);
    page.fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    page = bench(PackingOrderPage, async () => undefined);
  });

  afterEach(async () => {
    await hydrated(page.fixture.nativeElement);
    page.fixture.destroy();
    vi.useRealTimers();
    page.controller.verify();
  });

  it('drops the ticks and the open question when another packer takes the order', () => {
    answer();
    find('ion-checkbox')?.dispatchEvent(new CustomEvent('ionChange', { detail: {} }));
    press('Packed');
    tick();
    answer({ claimedBy: 'another' });
    tick();
    answer();

    expect(find('[data-testid="confirm-packed"]')).toBeNull();
    press('Packed');
    expect(find('[data-testid="unticked"]')?.textContent).toContain('Lines not ticked: 2');
  });

  it('does not say the changes were cleared when a read overtook the answer to their own press', () => {
    answer();
    type(1, '1.26');
    tick();
    const timed = page.controller.expectOne(ORDER);
    press('Save changes');
    const amendment = sent('POST', '/amendments');
    timed.flush(packingOrder({ revision: 1 }));
    take(amendment);
    answer({ revision: 1 });

    expect(find('[data-testid="cleared"]')).toBeNull();
  });
});
