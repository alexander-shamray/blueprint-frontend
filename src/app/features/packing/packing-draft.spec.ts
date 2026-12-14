import { signal } from '@angular/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { PackingOrder } from '@core/api/types';
import { PackingDraft, PickedProduct, parseQuantity } from './packing-draft';
import { apples, line, packingOrder } from './testing/packing-bench';

const bread: PickedProduct = {
  productId: 'p9',
  name: 'Wheat bread',
  unit: 'C62',
  quantity: 1,
  replacesLineId: null,
};

describe('parseQuantity', () => {
  it('takes a decimal and nought, and nothing that is not a quantity', () => {
    expect(['1.26', '0', '', ' ', '-1', 'x'].map(parseQuantity)).toEqual([
      1.26,
      0,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe('PackingDraft', () => {
  const order = signal<PackingOrder | null>(packingOrder());
  let draft: PackingDraft;

  beforeEach(() => {
    order.set(packingOrder());
    draft = new PackingDraft(order);
  });

  it('holds nothing to send until a quantity is another than the line has', () => {
    draft.type(apples, '1.20');
    expect(draft.isEmpty()).toBe(true);

    draft.type(apples, '1.26');
    expect(draft.isSendable()).toBe(true);
    expect(draft.amendment()).toMatchObject({
      lines: [{ lineId: 'l2', quantity: 1.26 }],
      added: [],
    });
  });

  it('keeps the text as typed where it equals the line, or 2.05 could not be typed past 2.0', () => {
    draft.type(line(), '2.0');
    expect(draft.textOf(line())).toBe('2.0');
  });

  it('is not sendable while one field holds no quantity', () => {
    draft.type(apples, '1.26');
    draft.type(line(), '');

    expect(draft.isEmpty()).toBe(false);
    expect(draft.isSendable()).toBe(false);
  });

  it('names a replaced line once, by its replacement', () => {
    draft.type(line(), '1');
    draft.pick({ ...bread, replacesLineId: 'l1' });

    expect(draft.amendment()).toMatchObject({
      lines: [],
      added: [{ productId: 'p9', quantity: 1, replacesLineId: 'l1' }],
    });
  });

  it('sends no name, unit or price of an added product', () => {
    draft.pick(bread);
    expect(draft.amendment().added).toEqual([
      { productId: 'p9', quantity: 1, replacesLineId: null },
    ]);
  });

  it('keeps one id for a retry, and takes another at every edit', () => {
    draft.type(apples, '1.26');
    const first = draft.amendment().amendmentId;
    expect(draft.amendment().amendmentId).toBe(first);

    const ids = [first];
    const edits = [
      () => draft.type(apples, '1.3'),
      () => draft.undo(apples),
      () => draft.pick(bread),
      () => draft.unpick(draft.picked()[0]),
      () => draft.reset(),
    ];
    for (const edit of edits) {
      edit();
      ids.push(draft.amendment().amendmentId);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('expects the customer to be asked above a bound, and not up to it', () => {
    draft.type(apples, '1.32');
    expect(draft.asks()).toBe(false);

    draft.type(apples, '1.33');
    expect(draft.asks()).toBe(true);
  });

  it('expects no question for a quantity the line already passed its bound with', () => {
    order.set(packingOrder({ lines: [line({ quantity: 5, upperBound: 2 })] }));
    draft.type(order()!.lines[0], '4');

    expect(draft.asks()).toBe(false);
  });

  it('expects an added product to be asked about under ask alone', () => {
    draft.pick(bread);
    expect(draft.asks()).toBe(true);

    order.set(packingOrder({ substitution: 'allow' }));
    expect(draft.asks()).toBe(false);
  });
});
