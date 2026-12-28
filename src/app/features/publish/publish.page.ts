import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonInput,
  IonItem,
  IonLabel,
  IonNote,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { CatalogApi } from '@core/api/catalog.api';
import { ProductImagesApi } from '@core/api/product-images.api';
import { AuthService } from '@core/auth/auth.service';
import { CatalogRefresh } from '@core/catalog/catalog-refresh';
import { PERMISSIONS, PublishProductCommand } from '@core/api/types';
import { ALREADY_COMMITTED, CommandIdentity } from '@core/commands/command-id';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitWindows } from '@core/errors/rate-limit';
import { FormSends } from '@core/flows/form-sends';
import { ReplayOnce } from '@core/flows/replay-once';
import { ErrorBannerComponent } from '@shared/error-banner.component';
import { notSentError } from '@shared/not-sent-error';
import { REENCODE_IMAGE } from './image-reencoder';
import { ImageSource } from './image-source';
import { ImageStatus, ImageUpload } from './image-upload';
import { OwnProductsComponent } from './own-products.component';

/**
 * Spec §5.5. Ionic never destroys this tab root and it never navigates away, so a
 * spent command id would leave Publish disabled for the session. Both 409s that
 * spend one start a new entry here (`client-architecture.md` §5, §12).
 */
@Component({
  selector: 'app-publish',
  standalone: true,
  imports: [
    IonButton,
    IonContent,
    IonHeader,
    IonInput,
    IonItem,
    IonLabel,
    IonNote,
    IonTitle,
    IonToolbar,
    ReactiveFormsModule,
    ErrorBannerComponent,
    OwnProductsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-header
      ><ion-toolbar><ion-title i18n="@@publish.title">Publish</ion-title></ion-toolbar></ion-header
    >

    <ion-content>
      @if (signedOut()) {
        <!-- This tab root survives a native sign-out, so the draft is not
             rendered for whoever comes next. The form and its command id are
             held, for the owner's return. -->
        <ion-item data-testid="signed-out">
          <ion-note i18n="@@publish.signedOut">Sign in to publish a product.</ion-note>
        </ion-item>
      } @else {
        <app-error-banner
          [error]="error() ?? imageError() ?? rateLimit.refusal()"
          [retryInSeconds]="rateLimit.remaining()"
        />

        <form [formGroup]="form" (ngSubmit)="publish()">
          <ion-item
            ><ion-input label="Name" i18n-label="@@publish.name" formControlName="name" required></ion-input
          ></ion-item>
          <ion-item>
            <ion-input
              label="Amount"
              i18n-label="@@publish.amount"
              type="number"
              formControlName="amount"
              required
            ></ion-input>
          </ion-item>
          <ion-item
            ><ion-input label="Currency" i18n-label="@@cart.currency" formControlName="currency" required></ion-input
          ></ion-item>

          <ion-item>
            <ion-label>
              <ng-container i18n="@@publish.image">Image</ng-container>
              @if (image(); as chosen) {
                <p data-testid="image-status">{{ chosen.name }}: {{ statusText(chosen.status) }}</p>
              } @else {
                <p i18n="@@publish.optional">Optional.</p>
              }
            </ion-label>
            @if (image()?.status === 'failed') {
              <ion-button
                slot="end"
                fill="clear"
                data-testid="retry-upload"
                [disabled]="rateLimit.blocked()"
                (click)="retryUpload()"
                i18n="@@action.tryAgain"
                >Try again</ion-button
              >
            }
            <ion-button
              slot="end"
              fill="clear"
              data-testid="choose-image"
              [disabled]="rateLimit.blocked()"
              (click)="chooseImage()"
            >
              {{ chooseLabel() }}
            </ion-button>
            @if (image()) {
              <ion-button
                slot="end"
                fill="clear"
                data-testid="remove-image"
                (click)="removeImage()"
                i18n="@@cart.remove"
                >Remove</ion-button
              >
            }
          </ion-item>

          <!-- The BFF's 400 for the upload request, keyed ContentType or
               SizeBytes. The limits are the server's, and this is where it
               says them. -->
          @for (message of imageFieldErrors(); track $index) {
            <ion-note class="field-error" color="danger" data-field="image">{{ message }}</ion-note>
          }
          <!--
            Why the device gave no image (a refused permission, or a photo
            it could not read) is this client's sentence, so it is a note on
            the image and never banner text, which is the backend's (spec §6).
          -->
          @if (imagePickRefusal(); as refusal) {
            <ion-note class="field-error" color="danger" data-testid="image-refusal">
              {{ refusal }}
            </ion-note>
          }

          <!-- rateLimit.blocked(): the banner above is counting down the wait
               the gateway asked for (spec §6). imageBusy(): the image chosen is
               not yet in the store, and publishing now would leave it off. -->
          <ion-button
            expand="block"
            type="submit"
            [disabled]="form.invalid || identity.isSpent() || rateLimit.blocked() || imageBusy()"
            i18n="@@publish.submit"
          >
            Publish
          </ion-button>
        </form>

        @if (publishedId(); as id) {
          @if (id === alreadyCommitted) {
            <ion-item>
              <ion-note i18n="@@publish.alreadyCommitted">
                The platform reported that this command id had already been applied, and it no longer holds the result.
                The product was published; its id is not recoverable from here.
              </ion-note>
            </ion-item>
            @if (draftKept()) {
              <ion-item>
                <ion-note i18n="@@publish.whichUnknown">
                  It may have been published without your latest changes, so the form keeps them. Check Products before
                  publishing again: publishing now creates a second product.
                </ion-note>
              </ion-item>
            }
          } @else {
            <ion-item
              ><ion-note i18n="@@publish.published"
                >Published as <code>{{ id }}</code
                >.</ion-note
              ></ion-item
            >
          }
        }

        @if (error()?.kind === 'idReused' || (draftKept() && publishedId() !== alreadyCommitted)) {
          <ion-item>
            <ion-note i18n="@@publish.idReused">
              An earlier publish from this form already went through, so any changes you made since were not applied.
              Check Products before publishing again: publishing now creates a second product.
            </ion-note>
          </ion-item>
        }

        <app-own-products />
      }
    </ion-content>
  `,
  styles: `
    .field-error {
      display: block;
      padding: 0.25rem 1rem;
    }
  `,
})
export class PublishPage {
  private readonly catalog = inject(CatalogApi);
  private readonly catalogRefresh = inject(CatalogRefresh);
  private readonly auth = inject(AuthService);

  /** The draft is hidden and not dropped while nobody is signed in, for its owner's return. */
  protected readonly signedOut = computed(() => this.auth.user()() === null);

  readonly identity = new CommandIdentity();

  /** Read by the template to tell "committed, id unknown" apart from a real id. */
  protected readonly alreadyCommitted = ALREADY_COMMITTED;

  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: Validators.required }),
    amount: new FormControl<number | null>(null, { validators: Validators.required }),
    currency: new FormControl('', { nonNullable: true, validators: Validators.required }),
  });

  private readonly errorState = signal<DisplayError | null>(null);
  private readonly publishedIdState = signal<string | null>(null);
  private readonly draftKeptState = signal(false);

  readonly error = this.errorState.asReadonly();
  readonly publishedId = this.publishedIdState.asReadonly();
  /** The last publish went through without what the form holds now, so the form was not emptied. */
  readonly draftKept = this.draftKeptState.asReadonly();

  /**
   * Spec §6's 429 row. Get quote, Place order and Cancel order draw on the same
   * bucket, so a 429 to any of them disables Publish too, which the gateway would
   * refuse as well (`client-architecture.md` §10).
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  /** The publish's one replay after a sign-in; the upload has its own. */
  private readonly replay = new ReplayOnce(this.auth, this.rateLimit);

  // A new key is reported to the identity as an edit of the draft, as
  // `valueChanges` does for the form.
  private readonly upload = new ImageUpload({
    images: inject(ProductImagesApi),
    imageSource: inject(ImageSource),
    reencode: inject(REENCODE_IMAGE),
    auth: this.auth,
    rateLimit: this.rateLimit,
    keyChanged: () => this.identity.onEdit(),
  });
  readonly image = this.upload.chosen;
  readonly imageKey = this.upload.key;
  readonly imageError = this.upload.error;
  readonly imageFieldErrors = this.upload.fieldErrors;
  readonly imagePickRefusal = this.upload.pickRefusal;
  readonly imageBusy = this.upload.busy;

  /** Publishes out and unanswered, since the button stays live. */
  private readonly sends = new FormSends(this.auth, this.identity);

  /** What went out since the last entry began, since an edited draft goes out under the same id. */
  private sentCommands: PublishProductCommand[] = [];

  constructor() {
    this.form.valueChanges.subscribe(() => this.identity.onEdit());

    // This tab root survives a native sign-out, so without this the next seller
    // would find the last one's draft under a live Publish, with their note and
    // banner beside it. Only a different seller signing in starts the form again:
    // the owner coming back needs the draft's held id, because the publish sent
    // under it may have committed (spec §5.3, §5.5).
    const user = this.auth.user();
    let owner = untracked(() => user()?.subject ?? null);
    effect(() => {
      const subject = user()?.subject ?? null;
      if (subject === null || subject === owner) return;
      const previous = owner;
      owner = subject;
      if (previous === null) return;
      untracked(() => {
        this.sends.startAgain();
        this.form.reset({ name: '', amount: null, currency: '' });
        this.errorState.set(null);
        this.publishedIdState.set(null);
        this.draftKeptState.set(false);
        this.sentCommands = [];
        this.replay.rearm();
        // The key is under the last seller's prefix, so the next seller's
        // publish would be refused for carrying it.
        this.upload.clear();
        this.identity.onSuccess();
      });
    });
  }

  protected chooseLabel(): string {
    return this.image()
      ? $localize`:@@publish.chooseAnother:Choose another`
      : $localize`:@@publish.chooseImage:Choose image`;
  }

  statusText(status: ImageStatus): string {
    switch (status) {
      case 'uploading':
        return $localize`:@@publish.uploading:uploading`;
      case 'uploaded':
        return $localize`:@@publish.ready:ready`;
      case 'failed':
        return $localize`:@@publish.failed:did not upload. Try again, or remove it to publish without one.`;
      case 'refused':
        return $localize`:@@publish.refused:not accepted. Choose another, or remove it.`;
    }
  }

  chooseImage(): Promise<void> {
    return this.upload.choose();
  }

  retryUpload(): void {
    this.upload.retry();
  }

  removeImage(): void {
    this.upload.clear();
  }

  /** Returns whether a request went out, since only a send spends the one replay. */
  publish(): boolean {
    // The button's `[disabled]` is not enough: the replay after a sign-in calls
    // this directly, and the form may have been edited or an image chosen while
    // the sign-in was pending. `value.amount!` below relies on this line too.
    if (this.form.invalid || this.imageBusy() || this.rateLimit.blocked()) return false;

    // Cleared when the attempt starts and not only when its reply lands, or the
    // note from an earlier success would stand under this attempt's error and say
    // that what failed had been published.
    this.publishedIdState.set(null);
    this.draftKeptState.set(false);

    const value = this.form.getRawValue();
    const imageKey = this.imageKey();

    const command: PublishProductCommand = {
      commandId: this.identity.begin(),
      name: value.name,
      // Omitted rather than null for a product with no image, so the body
      // holds only what the seller chose.
      ...(imageKey !== null ? { imageKey } : {}),
      // `Validators.required` refuses null and accepts 0, which is a legal price
      // (`client-architecture.md` §12), so a valid form has a number here.
      amount: value.amount!,
      currency: value.currency,
    };

    this.sentCommands.push(command);
    const landed = this.sends.sent(command.commandId);
    this.catalog.publish(command).subscribe({
      next: (productId) => {
        if (!landed()) return;
        this.replay.rearm();
        this.errorState.set(null);
        this.publishedIdState.set(productId);
        this.published(this.changedSince(command));
      },
      error: (failure: unknown) => {
        if (!landed()) return;
        const displayed = mapError(failure, { permission: PERMISSIONS.catalogWrite });
        this.identity.onFailure(displayed);

        if (displayed.kind === 'alreadyCommitted') {
          // The publish committed and the platform has no id left to return, so
          // this is a success without one. `onFailure()` spent the command id and
          // only `onSuccess()` replaces it: no navigation rebuilds this page, as
          // one rebuilds checkout (`client-architecture.md` §12).
          this.errorState.set(null);
          this.publishedIdState.set(ALREADY_COMMITTED);
          // Which of the drafts sent under the id was published, it does not say.
          this.published(
            this.sentCommands.some((sent) => sent.commandId === command.commandId && this.changedSince(sent)),
          );
          return;
        }

        if (displayed.kind === 'idReused') {
          // The earlier publish under this id committed and this edited one did
          // not run, so the form keeps the values that were not applied. With the
          // fresh id the next press is a second product, which the note under the
          // form warns of (`client-architecture.md` §5).
          this.errorState.set(displayed);
          this.sentCommands = [];
          this.identity.onSuccess();
          this.catalogRefresh.request();
          return;
        }

        this.errorState.set(displayed);

        // Spec §6's 401 row. `onFailure()` holds the id for a 401, through an edit
        // too, so the replay goes out under the id of the publish that was refused.
        if (displayed.kind === 'signIn') this.signInAndReplay();
      },
    });
    return true;
  }

  /** Whether the form holds anything but what `sent` carried, an image still uploading included. */
  private changedSince(sent: PublishProductCommand): boolean {
    const { name, amount, currency } = this.form.getRawValue();
    return (
      name !== sent.name ||
      amount !== sent.amount ||
      currency !== sent.currency ||
      this.imageBusy() ||
      this.imageKey() !== (sent.imageKey ?? null)
    );
  }

  /**
   * Starts the next entry. The published values under the fresh id would be a
   * second product, so the form is emptied in this same callback, before anything
   * renders. A draft changed since is kept, because nothing else holds the change.
   */
  private published(keepDraft: boolean): void {
    this.sentCommands = [];
    this.draftKeptState.set(keepDraft);
    this.identity.onSuccess();
    if (!keepDraft) {
      this.form.reset({ name: '', amount: null, currency: '' });
      this.upload.clear();
    }

    // Navigating to the products tab would not reload it, because Ionic hands
    // back the cached page (`client-architecture.md` §12). Staying here also
    // keeps the returned id in front of the seller.
    this.catalogRefresh.request();
  }

  /**
   * A form started again holds another publish than the one refused, and a kept
   * draft would be a second product, so neither is replayed. With nothing sent the
   * page says so, unless a publish is out whose reply will (`client-architecture.md` §12).
   */
  private signInAndReplay(): void {
    const sameEntry = this.sends.entry();
    const refusedId = this.identity.current();
    this.replay.signInAndReplay({
      error: this.errorState,
      still: () => sameEntry() && this.identity.current() === refusedId,
      send: () => this.publish(),
      unsent: () => (this.sends.awaited() ? null : notSentError()),
    });
  }
}
