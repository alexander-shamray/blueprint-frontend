import { LOCALE_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { PerUnitPipe, QuantityPipe } from './quantity.pipe';

describe('QuantityPipe and PerUnitPipe', () => {
  let quantity: QuantityPipe;
  let perUnit: PerUnitPipe;

  const inLocale = (locale: string): void => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [QuantityPipe, PerUnitPipe, { provide: LOCALE_ID, useValue: locale }],
    });
    quantity = TestBed.inject(QuantityPipe);
    perUnit = TestBed.inject(PerUnitPipe);
  };

  beforeEach(() => inLocale('en-US'));

  it('writes a piece as the number alone, and its price as the price of one', () => {
    expect(quantity.transform(2, 'C62')).toBe('2');
    expect(perUnit.transform('C62')).toBe('');
  });

  it.each([
    ['KGM', '1.25 kg', ' / kg'],
    ['GRM', '1.25 g', ' / g'],
    ['LTR', '1.25 L', ' / L'],
    ['MTR', '1.25 m', ' / m'],
  ])('writes %s with its unit', (code, text, per) => {
    expect(quantity.transform(1.25, code)).toBe(text);
    expect(perUnit.transform(code)).toBe(per);
  });

  it('writes the number as the locale does', () => {
    inLocale('de-DE');

    expect(quantity.transform(1.25, 'KGM')).toBe('1,25 kg');
  });

  it('rounds nothing', () => {
    expect(quantity.transform(1.2345, 'KGM')).toBe('1.2345 kg');
  });

  it('shows a code it has no name for as sent, an inherited key included', () => {
    expect(quantity.transform(3, 'XBX')).toBe('3 XBX');
    expect(perUnit.transform('XBX')).toBe(' / XBX');
    expect(quantity.transform(3, 'constructor')).toBe('3 constructor');
  });

  it('writes a row that names no unit as the number alone', () => {
    expect(quantity.transform(3, null)).toBe('3');
    expect(perUnit.transform(null)).toBe('');
  });
});
