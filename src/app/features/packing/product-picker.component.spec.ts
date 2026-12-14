import { Component, signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackingLine, PackingOrder, PackingProduct } from '@core/api/types';
import { hydrated } from '@shared/testing/hydrated';
import { PackingDraft } from './packing-draft';
import { ProductPickerComponent } from './product-picker.component';
import { Bench, PACKING, apples, bench, packingOrder } from './testing/packing-bench';

const flour: PackingProduct = {
  productId: 'p7',
  name: 'Flour',
  unit: 'KGM',
  quantityStep: 0.5,
  prices: [{ amount: 2, currency: 'EUR' }],
};

@Component({
  selector: 'app-picker-host',
  imports: [ProductPickerComponent],
  template: `<app-product-picker
    [order]="order()"
    [draft]="draft"
    [replacing]="replacing()"
    (picked)="picked($event)"
    (cancelled)="cancelled()"
  />`,
})
class HostComponent {
  readonly order = signal<PackingOrder>(packingOrder());
  readonly draft = new PackingDraft(this.order);
  readonly replacing = signal<PackingLine | null>(apples);
  readonly picked = vi.fn();
  readonly cancelled = vi.fn();
}

describe('ProductPickerComponent', () => {
  let host: Bench<HostComponent>;

  const search = (query: string) =>
    host.controller.expectOne(
      (r) => r.url === `${PACKING}/products` && r.params.get('query') === query,
    );
  const land = (items: readonly PackingProduct[], query = '') => {
    search(query).flush({ items, nextCursor: null });
    host.fixture.detectChanges();
  };
  const press = (label: string) => {
    host.button(label)?.click();
    host.fixture.detectChanges();
  };
  const input = (selector: string, value: string | null) => {
    host.fixture.nativeElement
      .querySelector(selector)
      .dispatchEvent(new CustomEvent('ionInput', { detail: { value } }));
    host.fixture.detectChanges();
  };

  beforeEach(() => {
    host = bench(HostComponent);
  });

  afterEach(async () => {
    await hydrated(host.fixture.nativeElement);
    host.controller.verify();
  });

  it('starts at the replaced line’s quantity, put on the product’s own step', () => {
    land([flour]);
    press('Choose');
    expect(host.text()).toContain('Sold in steps of 0.5 kg');
    press('Use this product');

    expect(host.fixture.componentInstance.picked).toHaveBeenCalledWith({
      productId: 'p7',
      name: 'Flour',
      unit: 'KGM',
      quantity: 1,
      replacesLineId: 'l2',
    });
  });

  it('starts at one step where the two are sold in different units', () => {
    land([{ ...flour, unit: 'C62', quantityStep: 6 }]);
    press('Choose');
    press('Use this product');

    expect(host.fixture.componentInstance.picked.mock.calls[0][0]).toMatchObject({ quantity: 6 });
  });

  it('takes no product in no quantity', () => {
    land([flour]);
    press('Choose');
    for (const amount of ['0', '', null]) {
      input('ion-input', amount);
      expect(host.button('Use this product')?.disabled).toBe(true);
    }
  });

  it('searches for what was typed, once, and says when nothing holds it', () => {
    land([flour]);
    input('ion-searchbar', ' rye ');
    land([], 'rye');
    input('ion-searchbar', 'rye');

    expect(host.text()).toContain('No product');
  });

  it('goes back to the list, and out of it', () => {
    land([flour]);
    press('Choose');
    press('Choose another');
    expect(host.button('Choose')).toBeDefined();

    press('Cancel');
    expect(host.fixture.componentInstance.cancelled).toHaveBeenCalledOnce();
  });

  it('keeps the search in its box while a product is being chosen', () => {
    land([flour]);
    input('ion-searchbar', 'flo');
    land([flour], 'flo');
    press('Choose');
    press('Choose another');

    expect(host.fixture.nativeElement.querySelector('ion-searchbar').value).toBe('flo');
  });

  it('shows a failed search, and asks again on request', () => {
    search('').flush(null, { status: 503, statusText: '' });
    host.fixture.detectChanges();
    press('Try again');
    land([flour]);

    expect(host.text()).toContain('Flour');
  });
});
