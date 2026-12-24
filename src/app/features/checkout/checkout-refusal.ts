import { computed, signal } from '@angular/core';
import { FormControl, FormGroup } from '@angular/forms';
import { DisplayError } from '@core/errors/error-mapper';
import { ADDRESS_FIELDS, AddressField, splitAddressErrors } from '@shared/address/address-errors';

/** The refusal the checkout page is showing, parted between its banner and its address controls. */
export class CheckoutRefusal {
  private readonly fieldsState = signal<Partial<Record<AddressField, readonly string[]>>>({});

  readonly error = signal<DisplayError | null>(null);
  /** A 400's messages for the controls on the address form, by control. */
  readonly fields = this.fieldsState.asReadonly();

  /**
   * The error less the field messages a control already shows. A validation
   * error whose every key landed on a control keeps its title, so the banner
   * still says that the order was refused.
   */
  readonly banner = computed<DisplayError | null>(() => {
    const error = this.error();
    if (error?.kind !== 'validation') return error;

    const { rest } = splitAddressErrors(error.fields);
    return { ...error, fields: Object.keys(rest).length > 0 ? rest : undefined };
  });

  /** A control's messages go when it is edited, since they were about the value that was sent. */
  constructor(form: FormGroup<Record<AddressField, FormControl<string>>>) {
    for (const field of ADDRESS_FIELDS) {
      form.controls[field].valueChanges.subscribe(() => {
        if (this.fieldsState()[field] === undefined) return;
        this.fieldsState.update((errors) => {
          const remaining = { ...errors };
          delete remaining[field];
          return remaining;
        });
      });
    }
  }

  /**
   * Replaced, not merged: each response is the whole of what the platform says about
   * what was just sent.
   */
  show(displayed: DisplayError | null): void {
    this.error.set(displayed);
    this.fieldsState.set(displayed?.kind === 'validation' ? splitAddressErrors(displayed.fields).byField : {});
  }
}
