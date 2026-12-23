import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { AmountBreakdown, AmountBreakdownComponent } from './amount-breakdown.component';

/** No figure is the sum of others, so a row the client added up would show. */
const amounts = (overrides: Partial<AmountBreakdown> = {}): AmountBreakdown => ({
  currency: 'EUR',
  pricesIncludeTax: false,
  subtotal: 20,
  discount: 3,
  chargesTotal: 71,
  tax: 4,
  charges: [{ kind: 'delivery', amount: 5 }],
  ...overrides,
});

function rows(value: AmountBreakdown): string[] {
  const fixture = TestBed.createComponent(AmountBreakdownComponent);
  fixture.componentRef.setInput('amounts', value);
  fixture.detectChanges();
  return [...fixture.nativeElement.querySelectorAll('ion-item')].map((row: HTMLElement) =>
    (row.textContent ?? '').replace(/\s+/g, ' ').trim(),
  );
}

describe('AmountBreakdownComponent', () => {
  it('shows each figure as sent, the discount as money off', () => {
    expect(rows(amounts())).toEqual(['Items€20.00', 'Delivery€5.00', 'Discount−€3.00', 'Tax€4.00']);
  });

  it('says that the tax is in the prices where it is', () => {
    expect(rows(amounts({ pricesIncludeTax: true }))).toContain('Tax, included in the prices€4.00');
  });

  it('leaves out a discount and a tax of zero, and says a charge that is free', () => {
    const free = amounts({ discount: 0, tax: 0, charges: [{ kind: 'delivery', amount: 0 }] });

    expect(rows(free)).toEqual(['Items€20.00', 'Delivery€0.00']);
  });

  it('shows a kind it has no words for as sent, and what several charges come to', () => {
    const charges = [
      { kind: 'tip', amount: 1 },
      { kind: 'cold_box', amount: 2 },
    ];

    expect(rows(amounts({ charges })).slice(1, 4)).toEqual([
      'Tip€1.00',
      'cold_box €2.00',
      'Charges in all€71.00',
    ]);
  });
});
