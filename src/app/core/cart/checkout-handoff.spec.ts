import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { CheckoutHandoff } from './checkout-handoff';

describe('CheckoutHandoff', () => {
  it('holds no currency until one is chosen, and none once it is cleared', () => {
    const handoff = TestBed.inject(CheckoutHandoff);
    expect(handoff.currency()).toBeNull();

    handoff.set('GBP');
    expect(handoff.currency()).toBe('GBP');

    handoff.clear();
    expect(handoff.currency()).toBeNull();
  });
});
