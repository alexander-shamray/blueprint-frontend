import { ChangeDetectorRef, DestroyRef, Signal, effect, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup } from '@angular/forms';
import { SavedAddressApi } from '@core/api/saved-address.api';
import { Address } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { RateLimitView } from '@core/errors/rate-limit';
import { AddressField } from '@shared/address/address-errors';

/** What the checkout page lends its saved address. */
export interface SavedAddressPage {
  readonly savedAddressApi: SavedAddressApi;
  readonly auth: AuthService;
  readonly rateLimit: RateLimitView;
  readonly form: FormGroup<Record<AddressField, FormControl<string>>>;
  /** Whether the buyer asked for the address to be kept. */
  readonly save: FormControl<boolean>;
  readonly destroyRef: DestroyRef;
  readonly changeDetector: ChangeDetectorRef;
  /** The address changed with no event, so whatever was priced for the old one is stale. */
  readonly filled: () => void;
}

/** The buyer's saved address on the checkout page: offered to the form, and kept when asked. */
export class CheckoutSavedAddress {
  /** The subject whose saved-address read waits for an open rate-limit window to close. */
  private readonly held = signal<string | null>(null);

  /**
   * The form was filled from the saved address. An edit does not clear it:
   * `form.dirty` says whether the buyer has touched the address since.
   */
  private prefilled = false;

  constructor(private readonly page: SavedAddressPage) {}

  /** Creates effects, so it is called in the page's injection context. */
  watch(subject: Signal<string | null>): void {
    effect(() => {
      const current = subject();
      untracked(() => {
        if (current === null) {
          this.held.set(null);
          this.drop();
        } else this.prefill(current);
      });
    });

    // A read held back by an open window is sent once the window closes.
    effect(() => {
      const held = this.held();
      if (held === null || this.page.rateLimit.blocked()) return;
      untracked(() => this.prefill(held));
    });
  }

  /** For a form started again, which holds nothing this filled. */
  forget(): void {
    this.prefilled = false;
  }

  /**
   * Only after a 200: on `command.already_committed` and `command.id_reused` the
   * address on screen may not be the one the order has. A refusal is not shown,
   * since the order is placed and only the convenience is lost.
   */
  keepIfAsked(address: Address): void {
    if (!this.page.save.value) return;
    this.page.save.reset();
    this.page.savedAddressApi.save(address).subscribe({ error: () => undefined });
  }

  /**
   * On native the page outlives a sign-out, and a saved address the buyer never
   * touched must not be kept after it: their return asks for it again. One they
   * typed or edited stays, since nothing else holds it.
   */
  private drop(): void {
    if (!this.prefilled) return;
    this.prefilled = false;
    if (!this.page.form.dirty) {
      this.page.form.reset();
      this.page.changeDetector.markForCheck();
    }
  }

  /**
   * A convenience and never a gate: a buyer with none saved, a failed read and a
   * slow one all leave the form usable, with nothing shown. What the buyer is
   * typing is never replaced, and only the buyer who asked gets the address.
   */
  private prefill(subject: string): void {
    // A read sent inside the window is one the client already expects to be
    // refused, and a refusal restarts the window for every screen on the bucket.
    if (this.page.rateLimit.blocked()) {
      this.held.set(subject);
      return;
    }
    this.held.set(null);
    this.page.savedAddressApi
      .read()
      .pipe(takeUntilDestroyed(this.page.destroyRef))
      .subscribe({
        next: (saved) => {
          if (saved === null || this.page.form.dirty) return;
          if ((this.page.auth.user()()?.subject ?? null) !== subject) return;
          this.prefilled = true;
          // Without an event, because `identity.onEdit()` would take the prefill
          // for the buyer's own edit, and after a validation refusal mint a new id.
          this.page.form.patchValue(
            {
              line1: saved.line1,
              line2: saved.line2 ?? '',
              city: saved.city,
              postalCode: saved.postalCode,
              country: saved.country,
            },
            { emitEvent: false },
          );
          this.page.filled();
          // With no event nothing else tells the OnPush view the form changed.
          this.page.changeDetector.markForCheck();
        },
        error: () => undefined,
      });
  }
}
