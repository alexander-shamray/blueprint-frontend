import { LOCALE_ID, Pipe, PipeTransform, inject } from '@angular/core';

/**
 * The one place an amount becomes text: `{{ line.lineTotal | money: q.currency }}`.
 * It formats the server's number and never computes one
 * (`client-architecture.md` §9).
 */
@Pipe({ name: 'money', standalone: true })
export class MoneyPipe implements PipeTransform {
  private readonly locale = inject(LOCALE_ID);

  transform(amount: number, currency: string): string {
    try {
      return new Intl.NumberFormat(this.locale, {
        style: 'currency',
        currency,
        // The default is the currency's minor unit, which would round a price
        // held at four places. This only pads.
        maximumFractionDigits: 20,
      }).format(amount);
    } catch {
      // `Intl` throws a `RangeError` for a code that is not three letters. That
      // breaks the backend's contract, so it is shown as sent and not hidden,
      // but one such row must not fail the whole template.
      return `${amount} ${currency}`;
    }
  }
}
