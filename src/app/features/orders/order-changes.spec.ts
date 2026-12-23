import { describe, expect, it } from 'vitest';
import { OrderDetail, OrderLineDetail } from '@core/api/types';
import { canBeAmended, changeOf, upperBound } from './order-changes';

const eur = (amount: number) => ({ amount, currency: 'EUR' });

const order = (overrides: Partial<OrderDetail> = {}): OrderDetail => ({
  orderId: 'o1',
  status: 'confirmed',
  timeline: { placed: 't1', confirmed: 't2', dispatched: null, delivered: null, cancelled: null },
  refunded: false,
  refundedAt: null,
  cancellable: true,
  total: eur(10),
  lines: [],
  asOf: 't2',
  payment: null,
  shipment: null,
  authorisationAmount: eur(11),
  packedAt: null,
  proposal: null,
  breakdown: null,
  receiptIssuedAt: null,
  ...overrides,
});

const line = (orderedQuantity: number | null, quantity: number): OrderLineDetail => ({
  productId: 'p1',
  productName: 'Apples',
  lineTotal: eur(1),
  quantity,
  unitPrice: eur(1),
  unit: 'KGM',
  orderedQuantity,
  discount: null,
  tax: null,
});

describe('canBeAmended', () => {
  it('is true until the order is packed or has ended', () => {
    expect(canBeAmended(order({ status: 'placed' }))).toBe(true);
    expect(canBeAmended(order())).toBe(true);
    expect(canBeAmended(order({ packedAt: 't3' }))).toBe(false);
    for (const status of ['dispatched', 'delivered', 'cancelled', 'out_of_stock', 'declined']) {
      expect(canBeAmended(order({ status })), status).toBe(false);
    }
  });
});

describe('upperBound', () => {
  it('is the amount the order fixed, while the order can still come to more', () => {
    expect(upperBound(order())).toEqual(eur(11));
  });

  it('is nothing where it says no more than the total, or no longer binds', () => {
    expect(upperBound(order({ authorisationAmount: eur(10) }))).toBeNull();
    expect(upperBound(order({ packedAt: 't3' }))).toBeNull();
    expect(upperBound(order({ authorisationAmount: null }))).toBeNull();
    expect(upperBound(order({ total: null }))).toBeNull();
  });
});

describe('changeOf', () => {
  it('tells a line packed otherwise, taken out and added apart', () => {
    expect(changeOf(line(1.2, 1.26))).toBe('changed');
    expect(changeOf(line(1.2, 0))).toBe('removed');
    expect(changeOf(line(0, 1))).toBe('added');
  });

  it('says nothing of a line packed as ordered, or one whose row cannot say', () => {
    expect(changeOf(line(1.2, 1.2))).toBeNull();
    expect(changeOf(line(null, 1.2))).toBeNull();
  });
});
