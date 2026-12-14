import { TestRequest } from '@angular/common/http/testing';
import { NavController } from '@ionic/angular';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackingOrder } from '@core/api/types';
import { hydrated } from '@shared/testing/hydrated';
import { PACKING_READ_MS } from './packer';
import { PackingOrderPage } from './packing-order.page';
import {
  Bench,
  NO_CONTENT,
  ORDER_ID,
  PACKING,
  bench,
  line,
  packer,
  packingOrder,
  proposal,
} from './testing/packing-bench';

const ORDER = `${PACKING}/orders/${ORDER_ID}`;
const FAILED = { status: 504, statusText: '' };
const bread = {
  productId: 'p9',
  name: 'Wheat bread',
  unit: 'C62',
  quantityStep: 1,
  prices: [{ amount: 1.2, currency: 'EUR' }],
};

describe('PackingOrderPage', () => {
  let page: Bench<PackingOrderPage>;
  let signIn: ReturnType<typeof vi.fn<() => Promise<void>>>;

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
    signIn = vi.fn(async () => undefined);
    page = bench(PackingOrderPage, signIn);
  });

  afterEach(async () => {
    await hydrated(page.fixture.nativeElement);
    page.fixture.destroy();
    vi.useRealTimers();
    page.controller.verify();
  });

  describe('the claim', () => {
    it('takes an order nobody holds, and offers no work before', () => {
      answer({ claimedBy: null, claimLapsesAt: null });
      expect(find('ion-input')).toBeNull();
      expect(page.button('Packed')).toBeUndefined();

      press('Start packing');
      take(sent('POST', '/claim'));
      answer();
      expect(page.button('Packed')).toBeDefined();
    });

    it('offers nothing to press on an order somebody else holds', () => {
      answer({ claimedBy: 'another' });

      expect(page.text()).toContain('Someone else is packing this order');
      expect(page.fixture.nativeElement.querySelectorAll('ion-content ion-button')).toHaveLength(0);
    });

    it('shows a refused claim as sent, and reads whose the order is now', () => {
      answer({ claimedBy: null });
      press('Start packing');
      sent('POST', '/claim').flush(
        { code: 'order.claimed_by_another', title: 'Another packer holds the order.' },
        { status: 422, statusText: '' },
      );
      answer({ claimedBy: 'another' });

      expect(page.text()).toContain('Another packer holds the order.');
      expect(page.button('Start packing')).toBeUndefined();
    });

    it('puts the order back, and what was typed goes with it', () => {
      answer();
      type(1, '1.26');
      press('Put back');
      take(sent('DELETE', '/claim'));
      answer({ claimedBy: null });
      press('Start packing');
      take(sent('POST', '/claim'));
      answer();

      expect(find('[data-testid="send"]')).toBeNull();
    });
  });

  describe('the changes', () => {
    it('sends what was packed as one amendment, and reads what became of it', () => {
      answer();
      expect(find('[data-testid="send"]')).toBeNull();
      type(0, '1');
      type(1, '1.26');

      press('Save changes');
      const amendment = sent('POST', '/amendments');
      expect(amendment.request.body).toEqual({
        amendmentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        lines: [
          { lineId: 'l1', quantity: 1 },
          { lineId: 'l2', quantity: 1.26 },
        ],
        added: [],
      });
      take(amendment);
      answer({ revision: 1, lines: [line({ quantity: 1 })] });

      expect(page.text()).toContain('Ordered 2, now 1');
      expect(find('[data-testid="send"]')).toBeNull();
      expect(find('[data-testid="cleared"]')).toBeNull();
    });

    it('says the customer will be asked above a line’s bound', () => {
      answer();
      type(1, '1.5');
      expect(page.button('Ask the customer')).toBeDefined();
    });

    it('is not sent while a field holds no quantity', () => {
      answer();
      type(1, '');

      expect(page.text()).toContain('Enter a quantity');
      expect(page.button('Save changes')?.disabled).toBe(true);
    });

    it('repeats a lost amendment under its id, and an edited one under another', () => {
      answer();
      type(1, '1.26');
      press('Save changes');
      const first = sent('POST', '/amendments');
      first.flush(null, FAILED);
      answer();

      press('Save changes');
      const again = sent('POST', '/amendments');
      expect(again.request.body).toEqual(first.request.body);
      again.flush(null, FAILED);
      answer();

      type(1, '1.3');
      press('Save changes');
      const edited = sent('POST', '/amendments');
      expect(edited.request.body.amendmentId).not.toBe(first.request.body.amendmentId);
      take(edited);
      answer({ revision: 1 });
    });

    it('takes nothing else until the order has been read again', () => {
      answer();
      type(1, '1.26');
      press('Save changes');
      const amendment = sent('POST', '/amendments');
      expect(page.button('Put back')?.disabled).toBe(true);
      take(amendment);
      expect(page.button('Put back')?.disabled).toBe(true);

      answer({ revision: 1 });
      expect(page.button('Put back')?.disabled).toBe(false);
    });

    it('drops them, and says so, when the order moved under them', () => {
      answer();
      type(1, '1.26');
      tick();
      answer({ revision: 1 });

      expect(find('[data-testid="cleared"]')).not.toBeNull();
      expect(find('[data-testid="send"]')).toBeNull();
    });

    it('keeps them through a claim that only lapsed', () => {
      answer();
      type(1, '1.26');
      tick();
      answer({ claimedBy: null });
      expect(find('ion-input')).toBeNull();

      press('Start packing');
      take(sent('POST', '/claim'));
      answer();
      expect(page.button('Save changes')).toBeDefined();
    });

    it('drops them without a word when they turn up as the proposal after a lost answer', () => {
      answer();
      type(1, '1.5');
      press('Ask the customer');
      const amendment = sent('POST', '/amendments');
      amendment.flush(null, FAILED);
      answer({ proposal: proposal({ proposalId: amendment.request.body.amendmentId }) });

      expect(find('[data-testid="cleared"]')).toBeNull();
      expect(find('[data-testid="open-proposal"]')).not.toBeNull();
    });
  });

  it('writes what became of each line, and undoes a change not sent', () => {
    answer({
      lines: [
        line({ quantity: 0 }),
        line({ lineId: 'l3', productName: null, orderedQuantity: 0, replacesLineId: 'l1' }),
      ],
    });
    expect(page.text()).toContain('Ordered 2, taken out');
    expect(page.text()).toContain('Unnamed product');
    expect(page.text()).toContain('2, added while packing');
    expect(page.text()).toContain('In place of Milk');

    press('Take out');
    expect(page.button('Save changes')).toBeDefined();
    press('Undo');
    expect(page.button('Save changes')).toBeUndefined();
  });

  describe('a product put on the order', () => {
    const search = () => page.controller.expectOne((r) => r.url === `${PACKING}/products`);

    it('replaces a line, and cannot be one with no price here or on the order already', () => {
      answer();
      press('Replace');
      const dollars = { ...bread, productId: 'p8', prices: [{ amount: 1, currency: 'USD' }] };
      const held = { ...bread, productId: 'p2' };
      search().flush({ items: [bread, dollars, held], nextCursor: null });
      page.fixture.detectChanges();

      const choices = [
        ...page.fixture.nativeElement.querySelectorAll('[data-testid="pickable"] ion-button'),
      ];
      expect(choices.map((b: { disabled: boolean }) => b.disabled)).toEqual([false, true, true]);

      choices[0].click();
      page.fixture.detectChanges();
      press('Use this product');
      expect(page.text()).toContain('To be replaced by Wheat bread, 2');

      press('Ask the customer');
      const amendment = sent('POST', '/amendments');
      expect(amendment.request.body).toMatchObject({
        lines: [],
        added: [{ productId: 'p9', quantity: 2, replacesLineId: 'l1' }],
      });
      take(amendment);
      answer({ proposal: proposal() });
    });

    it('goes beside the lines, starting at the product’s own step', () => {
      answer({ substitution: 'allow' });
      press('Add a product');
      search().flush({ items: [{ ...bread, quantityStep: 3 }], nextCursor: null });
      page.fixture.detectChanges();
      press('Choose');
      press('Use this product');

      expect(page.text()).toContain('3, to be added');
      expect(page.button('Save changes')).toBeDefined();
    });

    it('is not offered to a customer who takes no substitutes', () => {
      answer({ substitution: 'refuse' });

      expect(page.text()).toContain('takes no substitutes');
      expect(page.button('Replace')).toBeUndefined();
      expect(page.button('Add a product')).toBeUndefined();
      expect(page.button('Take out')).toBeDefined();
    });
  });

  describe('the proposal', () => {
    it('stops the work while it is open, and can be withdrawn', () => {
      answer({ proposal: proposal() });
      expect(find('ion-input')).toBeNull();
      expect(page.button('Packed')).toBeUndefined();
      expect(page.text()).toContain('Wheat bread');
      expect(page.text()).toContain('In place of Milk');

      press('Withdraw');
      take(sent('DELETE', '/proposals/q1'));
      answer({ proposal: proposal({ state: 'withdrawn' }) });
      expect(page.text()).toContain('was withdrawn');
      expect(find('ion-input')).not.toBeNull();
    });

    it('shows the answer by itself, off the timer', () => {
      answer({ proposal: proposal() });
      tick();
      answer({ proposal: proposal({ state: 'declined' }) });

      expect(page.text()).toContain('The customer declined');
      expect(page.button('Packed')).toBeDefined();
    });
  });

  describe('Packed', () => {
    it('asks once more, counting what is not ticked, and goes back to the queue', () => {
      const back = vi.spyOn(TestBed.inject(NavController), 'navigateBack').mockResolvedValue(true);
      answer();
      find('ion-checkbox')?.dispatchEvent(new CustomEvent('ionChange', { detail: {} }));
      press('Packed');
      expect(find('[data-testid="unticked"]')?.textContent).toContain('Lines not ticked: 1');

      press('Yes, it is packed');
      take(sent('POST', '/packed'));
      expect(back).toHaveBeenCalledWith('/tabs/packing');
    });

    it('leaves a packer who has gone elsewhere before the reply where they are', () => {
      const back = vi.spyOn(TestBed.inject(NavController), 'navigateBack').mockResolvedValue(true);
      answer();
      press('Packed');
      press('Yes, it is packed');
      page.fixture.componentInstance.ionViewWillLeave();
      take(sent('POST', '/packed'));

      expect(back).not.toHaveBeenCalled();
    });

    it('is put off by Not yet', () => {
      answer();
      press('Packed');
      press('Not yet');
      expect(find('[data-testid="confirm-packed"]')).toBeNull();
    });

    it('waits for unsent changes, which it would pack over', () => {
      answer();
      press('Packed');
      type(1, '1.26');

      expect(page.button('Yes, it is packed')?.disabled).toBe(true);
    });
  });

  it('shows a failed read, keeping the order it had, and reads again on request', () => {
    answer();
    tick();
    page.controller.expectOne(ORDER).flush(null, { status: 503, statusText: '' });
    page.fixture.detectChanges();
    expect(page.text()).toContain('temporarily unavailable');
    expect(page.text()).toContain('Milk');

    press('Try again');
    answer();
    expect(page.text()).not.toContain('temporarily unavailable');
  });

  it('reads nothing inside the window a refused command opened', () => {
    answer();
    press('Keep it longer');
    const headers = { 'Retry-After': '30' };
    sent('POST', '/claim').flush(null, { status: 429, statusText: '', headers });
    page.fixture.detectChanges();

    page.controller.expectNone(ORDER);
    expect(page.button('Keep it longer')?.disabled).toBe(true);
  });

  it('is read again on coming back to it, and not while it is left', () => {
    answer();
    page.fixture.componentInstance.ionViewWillEnter();
    page.controller.expectNone(ORDER);

    page.fixture.componentInstance.ionViewWillLeave();
    page.fixture.detectChanges();
    tick();
    page.controller.expectNone(ORDER);

    page.fixture.componentInstance.ionViewWillEnter();
    answer();
  });

  it('says an order that left the workspace is not waiting, and stops asking for it', () => {
    page.controller.expectOne(ORDER).flush(null, { status: 404, statusText: '' });
    page.fixture.detectChanges();

    expect(page.text()).toContain('This order is not waiting to be packed');
    tick();
    page.controller.expectNone(ORDER);
  });

  it('sends a refused command once more after a sign-in, for the same packer', async () => {
    answer({ claimedBy: null });
    press('Start packing');
    sent('POST', '/claim').flush(null, { status: 401, statusText: '' });
    await page.settle();

    expect(signIn).toHaveBeenCalledOnce();
    sent('POST', '/claim').flush(null, { status: 401, statusText: '' });
    await page.settle();
    page.controller.expectNone(`${ORDER}/claim`);
  });

  it('sends nothing for the next person to sign in', async () => {
    answer({ claimedBy: null });
    signIn.mockImplementation(async () => page.user.set({ ...packer, subject: 'b' }));
    press('Start packing');
    sent('POST', '/claim').flush(null, { status: 401, statusText: '' });
    await page.settle();

    answer({ claimedBy: null });
    page.controller.expectNone(`${ORDER}/claim`);
  });

  it('forgets the order and the work when the session ends', () => {
    answer();
    type(1, '1.26');
    tick();
    const out = page.controller.expectOne(ORDER);

    page.user.set(null);
    page.fixture.detectChanges();
    out.flush(packingOrder());
    page.fixture.detectChanges();
    expect(page.text()).not.toContain('Milk');

    tick();
    page.controller.expectNone(ORDER);
    page.user.set(packer);
    page.fixture.detectChanges();
    answer();
    expect(find('[data-testid="send"]')).toBeNull();
  });

  it('reads another order for another id, with nothing of the first', () => {
    answer();
    type(1, '1.26');
    page.id.next('o2');
    page.fixture.detectChanges();
    expect(page.text()).not.toContain('Milk');

    page.controller.expectOne(`${PACKING}/orders/o2`).flush(packingOrder({ orderId: 'o2' }));
    page.fixture.detectChanges();
    expect(find('[data-testid="send"]')).toBeNull();
  });
});
