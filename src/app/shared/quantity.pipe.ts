import { LOCALE_ID, Pipe, PipeTransform, inject } from '@angular/core';
import { PIECE_UNIT } from '@core/api/types';

/** The platform's unit codes (Common.Domain/UnitsOfMeasure.cs) by the name `Intl` knows each by. */
const MEASURES: Readonly<Record<string, string>> = {
  KGM: 'kilogram',
  GRM: 'gram',
  LTR: 'liter',
  MTR: 'meter',
};

/**
 * A quantity as text: a piece is the number alone and a measure carries its unit. A
 * code `Intl` has no name for is shown as sent. Nothing is rounded, as in `MoneyPipe`.
 */
export function formatQuantity(quantity: number, unit: string | null, locale: string): string {
  const measure = measureOf(unit);
  const text = new Intl.NumberFormat(locale, {
    ...(measure === null ? {} : { style: 'unit', unit: measure }),
    maximumFractionDigits: 20,
  }).format(quantity);

  return measure === null && !isPiece(unit) ? `${text} ${unit}` : text;
}

/** A unit's own symbol, as `kg`, or its code where `Intl` has no name for it; null for a piece. */
export function unitSymbol(unit: string | null, locale: string): string | null {
  if (isPiece(unit)) return null;

  const measure = measureOf(unit);
  if (measure === null) return unit;
  return (
    new Intl.NumberFormat(locale, { style: 'unit', unit: measure })
      .formatToParts(1)
      .find((part) => part.type === 'unit')?.value ?? unit
  );
}

/** What a unit price is the price of one of, as ` / kg`; nothing for a piece. */
export function formatPerUnit(unit: string | null, locale: string): string {
  const symbol = unitSymbol(unit, locale);
  return symbol === null ? '' : ` / ${symbol}`;
}

/** No unit is a row older than the member, and is written as the number alone too. */
function isPiece(unit: string | null): boolean {
  return unit === null || unit === PIECE_UNIT;
}

function measureOf(unit: string | null): string | null {
  return unit !== null && Object.hasOwn(MEASURES, unit) ? MEASURES[unit] : null;
}

/** `{{ line.quantity | quantity: line.unit }}`. */
@Pipe({ name: 'quantity', standalone: true })
export class QuantityPipe implements PipeTransform {
  private readonly locale = inject(LOCALE_ID);

  transform(quantity: number, unit: string | null): string {
    return formatQuantity(quantity, unit, this.locale);
  }
}

/** `{{ p.amount | money: p.currency }}{{ p.unit | perUnit }}`. */
@Pipe({ name: 'perUnit', standalone: true })
export class PerUnitPipe implements PipeTransform {
  private readonly locale = inject(LOCALE_ID);

  transform(unit: string | null): string {
    return formatPerUnit(unit, this.locale);
  }
}
