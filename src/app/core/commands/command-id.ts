import { Signal, signal } from '@angular/core';
import { DisplayError } from '../errors/error-mapper';

/**
 * The order id the placed page is given after `command.already_committed`: the
 * order exists and no id came back to read it by. It is in core because two
 * features need it and a feature never imports another (spec §3).
 */
export const ALREADY_COMMITTED = 'already-committed';

/**
 * Spec §5.3's command-id lifecycle. The platform keys idempotency on the id, so
 * one is minted per form and not per click, which is the difference between a
 * replay and a second order (`client-architecture.md` §4; §5 for the 409s).
 */
export class CommandIdentity {
  private readonly id = signal(crypto.randomUUID());
  private readonly spent = signal(false);
  private failedValidationOnly = false;
  private mayHaveCommitted = false;
  private outstanding = 0;

  readonly current: Signal<string> = this.id.asReadonly();

  /**
   * True once the platform has said this id committed, so it must not be sent
   * again. It is a record and refuses nothing: `begin()` still hands the id out,
   * and it is the page that has to stop the send.
   */
  readonly isSpent: Signal<boolean> = this.spent.asReadonly();

  /**
   * Every send takes its id here, because a button stays live while one is out
   * (`client-architecture.md` §4) and only this count says that a validation 400
   * landed beside another attempt. `command-sends.spec.ts` refuses `current()`.
   */
  begin(): string {
    this.outstanding++;
    // This request claims the id the last failure freed, so an edit must not
    // mint: the request would be left running under an id nothing holds.
    this.failedValidationOnly = false;
    return this.id();
  }

  /**
   * The reply under `commandId` landed and the page will not read it. It may have
   * said the command committed, so the id is held as after a 5xx. One under an id
   * since replaced is not in the count, which holds the current id's requests.
   */
  onDropped(commandId: string): void {
    if (commandId !== this.id()) return;
    this.settle();
    this.mayHaveCommitted = true;
    this.failedValidationOnly = false;
  }

  onFailure(error: DisplayError): void {
    this.settle();

    // Validation runs before the platform looks the id up, so a 400 proves only
    // that its own attempt did not commit. An earlier failure of another kind, or
    // an attempt still out, may have, and releasing the id would then place a
    // second order. The record stays until mint() (`client-architecture.md` §12,
    // the two entries that open *A validation refusal*).
    if (error.kind !== 'validation' || this.outstanding > 0) this.mayHaveCommitted = true;
    this.failedValidationOnly = error.kind === 'validation' && !this.mayHaveCommitted;

    // A reused id is spent too: its first command completed, so under this id the
    // form meets the same refusal for as long as the platform keeps the result,
    // and under a fresh one an edited request becomes a second order. After
    // either kind, whether a new entry may start is the page's call, made by
    // calling onSuccess().
    if (error.kind === 'alreadyCommitted' || error.kind === 'idReused') this.spent.set(true);
  }

  /**
   * An edit releases the id only when every failure under it was a validation one,
   * with nothing else out when it landed and nothing sent since. Otherwise the
   * changed form under a fresh id may be a second order.
   */
  onEdit(): void {
    // No edit releases a spent id, since the platform has said it committed. Only
    // a new form entry does, which the page starts with onSuccess().
    if (this.spent()) return;

    if (!this.failedValidationOnly) return;

    this.mint();
  }

  onSuccess(): void {
    this.mint();
  }

  private settle(): void {
    if (this.outstanding > 0) this.outstanding--;
  }

  private mint(): void {
    this.id.set(crypto.randomUUID());
    this.spent.set(false);
    this.failedValidationOnly = false;
    this.mayHaveCommitted = false;
    // What is still out went under the old id, so it says nothing about this
    // one. A page drops those replies rather than reporting them against it.
    this.outstanding = 0;
  }
}
