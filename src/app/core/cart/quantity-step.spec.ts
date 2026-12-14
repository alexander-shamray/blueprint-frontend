import { describe, expect, it } from 'vitest';
import { stepQuantity } from './quantity-step';

describe('stepQuantity', () => {
  it('counts pieces by whole numbers', () => {
    expect(stepQuantity(1, 1, 1)).toBe(2);
    expect(stepQuantity(3, 1, -1)).toBe(2);
  });

  it('lands on the exact decimal where binary addition does not', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(stepQuantity(0.2, 0.1, 1)).toBe(0.3);
    expect(stepQuantity(1.1, 0.1, 1)).toBe(1.2);
  });

  it('stays exact over every step of a long walk, at each precision a unit has', () => {
    for (const [step, places] of [
      [0.1, 1],
      [0.25, 2],
      [0.005, 3],
    ] as const) {
      let quantity: number = step;
      for (let n = 2; n <= 400; n++) {
        quantity = stepQuantity(quantity, step, 1);
        expect(String(quantity)).toBe(String(Number((n * step).toFixed(places))));
      }
    }
  });

  it('puts a quantity off the grid onto it', () => {
    expect(stepQuantity(0.1 + 0.2, 0.1, 0)).toBe(0.3);
    expect(stepQuantity(1, 0.3, 0)).toBe(0.9);
  });

  it('reaches zero from one step, which is how a floor is told', () => {
    expect(stepQuantity(0.1, 0.1, -1)).toBe(0);
  });
});
