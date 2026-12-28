import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  LOCALE_ID,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import {
  IonButton,
  IonChip,
  IonContent,
  IonHeader,
  IonInput,
  IonItem,
  IonLabel,
  IonNote,
  IonSegment,
  IonSegmentButton,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { SavedAddressApi } from '@core/api/saved-address.api';
import { Address, PERMISSIONS } from '@core/api/types';
import { AuthService, RealmSessionNotEnded } from '@core/auth/auth.service';
import { CartOwnership } from '@core/cart/cart-ownership';
import { APPEARANCES, Appearance, AppearanceStore } from '@core/theme/appearance.store';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { ADDRESS_FIELDS, AddressField, splitAddressErrors } from '@shared/address/address-errors';
import { countryOptions } from '@shared/address/countries';
import { ErrorBannerComponent } from '@shared/error-banner.component';

/** The permissions `permissionGuard` can name in a refusal, and the only ones shown. */
const KNOWN_PERMISSIONS: readonly string[] = Object.values(PERMISSIONS);

/** Spec §5.6. */
@Component({
  selector: 'app-account',
  standalone: true,
  imports: [
    IonButton,
    IonChip,
    IonContent,
    IonHeader,
    IonInput,
    IonItem,
    IonLabel,
    IonNote,
    IonSegment,
    IonSegmentButton,
    IonTitle,
    IonToolbar,
    ReactiveFormsModule,
    ErrorBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .field-error {
      display: block;
      padding: 0.25rem 1rem 0;
      font-size: 0.875rem;
    }
    .country {
      flex: 0 0 auto;
      margin-right: 1rem;
    }
    select {
      flex: 1;
      min-height: 2.75rem;
      background: transparent;
      color: inherit;
      border: none;
      font: inherit;
    }
  `,
  template: `
    <ion-header
      ><ion-toolbar><ion-title i18n="@@account.title">Account</ion-title></ion-toolbar></ion-header
    >

    <ion-content>
      <app-error-banner [error]="error() ?? rateLimit.refusal()" [retryInSeconds]="rateLimit.remaining()" />

      @if (stillDenied(); as permission) {
        <ion-item>
          <ion-label>
            <h2 i18n="@@account.refused">Route refused</h2>
            @if (!username()) {
              <ion-note i18n="@@account.permissionNeedsSignIn"
                >That page needs a permission, so it needs you to be signed in.</ion-note
              >
            } @else if (deniedKnown()) {
              <ion-note i18n="@@account.needsPermission"
                >That page needs <code>{{ permission }}</code
                >, which this account does not hold.</ion-note
              >
            } @else {
              <ion-note i18n="@@account.needsUnknownPermission"
                >That page needs a permission this account does not hold.</ion-note
              >
            }
          </ion-label>
        </ion-item>
      }

      @if (signInRequired() && !username()) {
        <ion-item>
          <ion-label>
            <h2 i18n="@@account.refused">Route refused</h2>
            <ion-note i18n="@@account.needsSignIn"
              >That page shows one buyer's own orders, so it needs you to be signed in.</ion-note
            >
          </ion-label>
        </ion-item>
      }

      @if (username(); as name) {
        <ion-item
          ><ion-label
            ><h2>{{ name }}</h2></ion-label
          ></ion-item
        >

        <ion-item>
          <ion-label>
            <h3 i18n="@@account.permissions">Permissions</h3>
            @if (permissions().length === 0) {
              <ion-note i18n="@@account.noPermissions">None. Every write in this application will answer 403.</ion-note>
            }
            @for (permission of permissions(); track permission) {
              <ion-chip>{{ permission }}</ion-chip>
            }
          </ion-label>
        </ion-item>

        @if (editingAddress()) {
          <!-- The order form's five fields, each 400's message under its control
               as there. What is typed is held only while the editor is open,
               and a sign-out closes it. -->
          <form [formGroup]="addressForm" (ngSubmit)="saveAddress()" data-testid="address-form">
            <ion-item>
              <ion-input label="Line 1" i18n-label="@@address.line1" formControlName="line1" required></ion-input>
            </ion-item>
            @for (message of addressMessages().line1 ?? []; track $index) {
              <ion-note class="field-error" color="danger" role="alert" data-field="line1">
                {{ message }}
              </ion-note>
            }
            <ion-item
              ><ion-input label="Line 2" i18n-label="@@address.line2" formControlName="line2"></ion-input
            ></ion-item>
            @for (message of addressMessages().line2 ?? []; track $index) {
              <ion-note class="field-error" color="danger" role="alert" data-field="line2">
                {{ message }}
              </ion-note>
            }
            <ion-item
              ><ion-input label="City" i18n-label="@@address.city" formControlName="city" required></ion-input
            ></ion-item>
            @for (message of addressMessages().city ?? []; track $index) {
              <ion-note class="field-error" color="danger" role="alert" data-field="city">
                {{ message }}
              </ion-note>
            }
            <ion-item>
              <ion-input
                label="Postal code"
                i18n-label="@@address.postalCode"
                formControlName="postalCode"
                required
              ></ion-input>
            </ion-item>
            @for (message of addressMessages().postalCode ?? []; track $index) {
              <ion-note class="field-error" color="danger" role="alert" data-field="postalCode">
                {{ message }}
              </ion-note>
            }
            <ion-item>
              <label class="country" for="account-country" i18n="@@address.country">Country</label>
              <select id="account-country" formControlName="country" required>
                <option value="" disabled i18n="@@address.chooseCountry">Choose a country</option>
                @for (option of countries; track option.code) {
                  <option [value]="option.code">{{ option.name }}</option>
                }
              </select>
            </ion-item>
            @for (message of addressMessages().country ?? []; track $index) {
              <ion-note class="field-error" color="danger" role="alert" data-field="country">
                {{ message }}
              </ion-note>
            }
            <ion-button
              expand="block"
              type="submit"
              data-testid="save-address"
              [disabled]="addressForm.invalid || savingAddress() || rateLimit.blocked()"
            >
              @if (savingAddress()) {
                <ng-container i18n="@@account.saving">Saving…</ng-container>
              } @else {
                <ng-container i18n="@@account.saveAddress">Save address</ng-container>
              }
            </ion-button>
            <ion-button
              expand="block"
              fill="clear"
              type="button"
              data-testid="cancel-address"
              (click)="cancelEditAddress()"
              i18n="@@own.cancel"
              >Cancel</ion-button
            >
          </form>
        } @else {
          @if (savedAddress(); as address) {
            <ion-item data-testid="saved-address">
              <ion-label>
                <h3 i18n="@@account.savedAddress">Saved delivery address</h3>
                <p>{{ address.line1 }}</p>
                @if (address.line2) {
                  <p>{{ address.line2 }}</p>
                }
                <p>{{ address.postalCode }} {{ address.city }}, {{ address.country }}</p>
                <ion-note i18n="@@account.offered"
                  >Offered at checkout, where you can also save a different one.</ion-note
                >
              </ion-label>
            </ion-item>
            <ion-button
              expand="block"
              fill="outline"
              data-testid="edit-address"
              (click)="editAddress()"
              i18n="@@account.change"
            >
              Change this address
            </ion-button>
            <ion-button
              expand="block"
              fill="outline"
              data-testid="forget-address"
              [disabled]="rateLimit.blocked()"
              (click)="forgetAddress()"
              i18n="@@account.forget"
            >
              Forget this address
            </ion-button>
          } @else {
            <ion-button
              expand="block"
              fill="outline"
              data-testid="add-address"
              (click)="editAddress()"
              i18n="@@account.add"
            >
              Add a delivery address
            </ion-button>
          }
        }

        <ion-button expand="block" (click)="signOut()" i18n="@@account.signOut">Sign out</ion-button>
      } @else {
        @if (realmSessionLive()) {
          <ion-item lines="none" data-testid="realm-session-live">
            <ion-note i18n="@@account.realmSessionLive"
              >Signed out on this device. The sign-in server could not be reached, so its session may stay open in this
              device's browser until it times out.</ion-note
            >
          </ion-item>
        }
        <ion-button expand="block" (click)="signIn()" i18n="@@account.signIn">Sign in</ion-button>
        @if (storedSession()) {
          <ion-button
            expand="block"
            fill="outline"
            data-testid="forget-session"
            (click)="signOut()"
            i18n="@@account.forgetSession"
          >
            Forget the session saved on this device
          </ion-button>
        }
      }

      <ion-item lines="none"
        ><ion-label><h3 i18n="@@account.appearance">Appearance</h3></ion-label></ion-item
      >
      <ion-segment
        aria-label="Appearance"
        i18n-aria-label="@@account.appearance"
        data-testid="appearance"
        [value]="appearance()"
        (ionChange)="chooseAppearance($event)"
      >
        <ion-segment-button value="system" data-testid="appearance-system">
          <ion-label i18n="@@account.system">System</ion-label>
        </ion-segment-button>
        <ion-segment-button value="light" data-testid="appearance-light">
          <ion-label i18n="@@account.light">Light</ion-label>
        </ion-segment-button>
        <ion-segment-button value="dark" data-testid="appearance-dark">
          <ion-label i18n="@@account.dark">Dark</ion-label>
        </ion-segment-button>
      </ion-segment>

      <ion-item
        ><ion-note>{{ tokenPosture() }}</ion-note></ion-item
      >
    </ion-content>
  `,
})
export class AccountPage {
  private readonly auth = inject(AuthService);
  private readonly cartOwnership = inject(CartOwnership);
  private readonly route = inject(ActivatedRoute);

  private readonly savedAddressApi = inject(SavedAddressApi);
  /** Spec §6's 429 row: every call here is under `/bff/`, the gateway's authenticated bucket. */
  readonly rateLimit = inject(RateLimitWindows).authenticated;
  /** The saved-address read was asked for inside a blocked window, and is taken once it ends. */
  private readonly readHeld = signal(false);
  private readonly appearanceStore = inject(AppearanceStore);

  /** The sheet the user chose, shown selected; the choice itself is `AppearanceStore`'s. */
  readonly appearance = this.appearanceStore.choice;
  private readonly destroyRef = inject(DestroyRef);

  private readonly currentUser = this.auth.user();

  /**
   * A credential this device would restore unasked once the realm answers, while
   * nobody is signed in: offered to be forgotten, through the same sign-out.
   */
  readonly storedSession = this.auth.storedSession();

  /**
   * The signed-in buyer's saved delivery address, which checkout can replace
   * too. It is personal data, so the subject effect empties it on a sign-out or
   * a change of buyer, before the next read is sent.
   */
  private readonly savedAddressState = signal<Address | null>(null);
  readonly savedAddress = this.savedAddressState.asReadonly();

  /**
   * The same five members and required set as the order's form, since
   * `PlaceOrderValidator` and the saved address's own validator ask for the
   * same things. The server judges the values.
   */
  readonly addressForm = new FormGroup({
    line1: new FormControl('', { nonNullable: true, validators: Validators.required }),
    line2: new FormControl('', { nonNullable: true }),
    city: new FormControl('', { nonNullable: true, validators: Validators.required }),
    postalCode: new FormControl('', { nonNullable: true, validators: Validators.required }),
    country: new FormControl('', { nonNullable: true, validators: Validators.required }),
  });
  private readonly editingState = signal(false);
  private readonly savingState = signal(false);
  private readonly addressMessagesState = signal<Partial<Record<AddressField, readonly string[]>>>({});
  readonly editingAddress = this.editingState.asReadonly();
  readonly savingAddress = this.savingState.asReadonly();
  /** A 400's messages for the editor's controls, by control. */
  readonly addressMessages = this.addressMessagesState.asReadonly();
  protected readonly countries = countryOptions(inject(LOCALE_ID));

  readonly username = computed(() => this.currentUser()?.username ?? null);
  readonly permissions = computed(() => this.currentUser()?.permissions ?? []);
  /**
   * Read reactively and not from `route.snapshot`: Ionic keeps a tab's page, and
   * a change of query params alone reuses it, so `permissionGuard`'s `?denied=`
   * usually reaches a page already built (client-architecture.md §12).
   */
  readonly denied = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('denied'))), {
    initialValue: this.route.snapshot.queryParamMap.get('denied'),
  });

  /**
   * Only a permission this client knows is shown: anybody can send a `?denied=`
   * link, and its text would otherwise sit inside this page's own sentence as
   * if the app had said it.
   */
  readonly deniedKnown = computed(() => {
    const permission = this.denied();
    return KNOWN_PERMISSIONS.some((known) => known === permission);
  });

  /** The query param outlives a sign-in that brings the permission, and the note does not. */
  protected readonly stillDenied = computed(() => {
    const denied = this.denied();
    return denied === null || this.permissions().includes(denied) ? null : denied;
  });

  /**
   * `signedInGuard`'s `?signIn=required`, read reactively for the reason
   * `denied` is. The query param outlives the sign-in it asks for, so the
   * template also checks that nobody is signed in.
   */
  readonly signInRequired = toSignal(
    this.route.queryParamMap.pipe(map((params) => params.get('signIn') === 'required')),
    { initialValue: this.route.snapshot.queryParamMap.get('signIn') === 'required' },
  );

  /**
   * A failed sign-in's banner survives a switch of tabs, because Ionic never
   * destroys a tab root. That is accepted: the Sign in button that clears it is
   * always enabled (client-architecture.md §12).
   */
  private readonly errorState = signal<DisplayError | null>(null);
  /**
   * Set when a sign-out cleared the device but not the realm's session, and
   * shown as a note rather than a banner: nothing failed that a retry would
   * mend. Cleared by the next sign-in or sign-out.
   */
  private readonly realmSessionLiveState = signal(false);
  readonly realmSessionLive = this.realmSessionLiveState.asReadonly();
  /** The banner `signOut()`'s own failure set; the subject effect keeps only it. */
  private signOutFailure: DisplayError | null = null;
  readonly error = this.errorState.asReadonly();

  /**
   * The realm issues `web-app` no refresh token (client-architecture.md §2), and
   * replaces the native client's on every renewal (`revokeRefreshToken`). The
   * strategy `provideAuth` picks decides which sentence is shown.
   */
  readonly tokenPosture = computed(() =>
    this.auth.sessionEndsOnReload
      ? $localize`:@@account.postureWeb:Session ends on reload, no refresh token.`
      : $localize`:@@account.postureNative:Refresh token in secure storage, rotated.`,
  );

  constructor() {
    // Through a computed, so a token renewal that hands over a new user
    // object for the same buyer does not read the address again.
    const subject = computed(() => this.currentUser()?.subject ?? null);
    effect(() => {
      const current = subject();
      untracked(() => {
        // A save or a forget still out is the last session's: its reply is dropped.
        this.sessionEpoch++;
        // Emptied first: a different buyer, or none, must never be left looking
        // at the last one's address while the read is out, or at what they were
        // typing into the editor.
        this.savedAddressState.set(null);
        this.closeEditor();
        // A banner describes a request the next buyer never made, so it goes.
        // The exception is this page's own failed sign-out, which can empty the
        // session before its failure is reported. A refusal of something else
        // that landed while the sign-out was out is not that banner.
        const own = this.signOutFailure;
        this.signOutFailure = null;
        if (current !== null || this.errorState() !== own) this.errorState.set(null);
        if (current !== null) this.realmSessionLiveState.set(false);
        this.readSavedAddress(current);
      });
    });

    effect(() => {
      if (!this.readHeld() || this.rateLimit.blocked()) return;
      untracked(() => this.readSavedAddress(this.currentUser()?.subject ?? null));
    });

    // An edit after a refusal makes the refusal's messages stale: they were
    // about the value that was sent.
    for (const field of ADDRESS_FIELDS) {
      this.addressForm.controls[field].valueChanges.subscribe(() => {
        if (this.addressMessagesState()[field] === undefined) return;
        this.addressMessagesState.update((messages) => {
          const remaining = { ...messages };
          delete remaining[field];
          return remaining;
        });
      });
    }
  }

  /** Opens the editor on the saved address, or empty when there is none. */
  editAddress(): void {
    this.errorState.set(null);
    this.addressMessagesState.set({});
    const saved = this.savedAddressState();
    this.addressForm.reset({
      line1: saved?.line1 ?? '',
      line2: saved?.line2 ?? '',
      city: saved?.city ?? '',
      postalCode: saved?.postalCode ?? '',
      country: saved?.country ?? '',
    });
    this.editingState.set(true);
  }

  /**
   * Drops the reply of a save still out, which would otherwise wipe a reopened
   * editor or put back an address forgotten since. The PUT may still reach the
   * server, and the old address is shown until the next entry's read.
   */
  cancelEditAddress(): void {
    this.saveSequence++;
    this.closeEditor();
  }

  /**
   * The PUT is convergent, so there is no command id and a second press needs no
   * guard. What is shown is the reply, the address as the server normalised it.
   * After a 400 the banner keeps only the keys that no control here owns.
   */
  saveAddress(): void {
    if (this.addressForm.invalid || this.rateLimit.blocked()) return;

    const value = this.addressForm.getRawValue();
    const address: Address = {
      ...value,
      // Empty means absent, as the order's form sends it.
      line2: value.line2.trim() === '' ? null : value.line2,
    };
    const epoch = this.sessionEpoch;
    const save = ++this.saveSequence;
    // Only a change of session, a newer save or a cancel makes this reply stale.
    // A read or a tab re-entry while it is out does not: the PUT's answer is
    // still the newest word on the address.
    const mine = (): boolean => epoch === this.sessionEpoch && save === this.saveSequence;
    this.errorState.set(null);
    this.addressMessagesState.set({});
    this.savingState.set(true);

    this.savedAddressApi
      .save(address)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (saved) => {
          if (!mine()) return;
          // A read that was out when this landed is older than it.
          this.latestRequest++;
          this.savesLanded++;
          this.savedAddressState.set(saved);
          this.closeEditor();
        },
        error: (failure: unknown) => {
          if (!mine()) return;
          this.savingState.set(false);
          const displayed = mapError(failure);
          if (displayed.kind === 'validation') {
            const { byField, rest } = splitAddressErrors(displayed.fields, '');
            this.addressMessagesState.set(byField);
            this.errorState.set({
              ...displayed,
              fields: Object.keys(rest).length > 0 ? rest : undefined,
            });
            return;
          }
          this.errorState.set(displayed);
        },
      });
  }

  /** Closes the editor and drops what was typed: it is personal data. */
  private closeEditor(): void {
    this.editingState.set(false);
    this.savingState.set(false);
    this.addressMessagesState.set({});
    this.addressForm.reset();
  }

  /**
   * Ionic never destroys a tab root, so without a read on every entry an address
   * saved at checkout since would not appear. The old one stays on screen until
   * the new one lands, because the same buyer is looking at it.
   */
  ionViewWillEnter(): void {
    this.readSavedAddress(this.currentUser()?.subject ?? null);
  }

  /**
   * Moved by every read, forget, landed save and change of session, and a read's
   * answer is applied only if it has not moved since. A read landing after a
   * forget would otherwise put back an address the server has deleted.
   */
  private latestRequest = 0;

  /**
   * A save's reply is applied only if neither of these has moved. It is not
   * ordered by `latestRequest`, because a read or a tab re-entry while a save is
   * out must not strand the editor on "Saving…".
   */
  private sessionEpoch = 0;
  private saveSequence = 0;

  /** Counts the saves whose reply was applied, for `forgetAddress` to compare. */
  private savesLanded = 0;

  /**
   * A failed read shows nothing: the address is a convenience, and an empty
   * section is its honest fallback.
   */
  private readSavedAddress(subject: string | null): void {
    const request = ++this.latestRequest;
    this.readHeld.set(false);
    if (subject === null) return;
    // A read sent inside the window is one the client expects to be refused,
    // which restarts the window. It waits, and the banner says why meanwhile.
    if (this.rateLimit.blocked()) {
      this.readHeld.set(true);
      return;
    }

    this.savedAddressApi
      .read()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (saved) => {
          if (request === this.latestRequest) this.savedAddressState.set(saved);
        },
        error: () => undefined,
      });
  }

  forgetAddress(): void {
    if (this.rateLimit.blocked()) return;
    this.errorState.set(null);
    this.latestRequest++;

    // The reply belongs to the session that sent it: another buyer's page must
    // be neither emptied nor given a banner by the last buyer's late answer.
    const epoch = this.sessionEpoch;
    // The DELETE is older than any save whose reply lands before its own: the
    // server holds that newer address, so this reply must not clear it.
    const landed = this.savesLanded;

    this.savedAddressApi
      .remove()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          if (epoch === this.sessionEpoch && landed === this.savesLanded) {
            // A read sent while the DELETE was out may hold the address it deleted.
            this.latestRequest++;
            this.savedAddressState.set(null);
          }
        },
        error: (failure: unknown) => {
          if (epoch === this.sessionEpoch) this.errorState.set(mapError(failure));
        },
      });
  }

  /**
   * The segment's change. Its value is whatever the clicked button carried, so
   * anything that is not one of the three is ignored rather than stored: a
   * value kept here is read back at every launch.
   */
  chooseAppearance(event: Event): void {
    const value = (event as CustomEvent<{ value?: unknown }>).detail?.value;
    if (!APPEARANCES.some((appearance) => appearance === value)) return;
    void this.appearanceStore.choose(value as Appearance);
  }

  signIn(): void {
    this.errorState.set(null);
    this.realmSessionLiveState.set(false);

    // `signIn()` rejects when the identity provider cannot be reached. Swallowed,
    // that leaves a Sign in button that does nothing and says nothing. The
    // failure is `unknown` because angular-oauth2-oidc can reject with a bare
    // string and not an `HttpErrorResponse` (client-architecture.md §12).
    this.auth.signIn().catch((failure: unknown) => {
      this.errorState.set(mapError(failure));
    });
  }

  signOut(): void {
    // The banner belongs to the last thing this page tried, so a new attempt
    // clears the one before it.
    this.errorState.set(null);
    this.signOutFailure = null;
    this.realmSessionLiveState.set(false);

    // The next person on the device must not see or check out the leaving
    // customer's basket (client-architecture.md §12). It is emptied before the
    // web strategy leaves the page for the realm's logout, and not for the
    // stored session's Forget button, which is pressed with nobody signed in.
    const ended = this.currentUser() !== null;
    if (ended) this.cartOwnership.endSession();

    // A swallowed rejection would leave the user believing in a sign-out that
    // did not finish.
    this.auth.signOut().catch((failure: unknown) => {
      if (failure instanceof RealmSessionNotEnded) {
        this.realmSessionLiveState.set(true);
        return;
      }
      // Whoever is still signed in owns the basket again. Only where this
      // sign-out forgot its owner, so never for the stored session's Forget button.
      if (ended) this.cartOwnership.resume();
      const displayed = mapError(failure);
      this.signOutFailure = displayed;
      this.errorState.set(displayed);
    });
  }
}
