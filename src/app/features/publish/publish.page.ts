import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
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
import { map, switchMap } from 'rxjs';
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
import { ImagePickError, ImageSource } from './image-source';
import { OwnProductsComponent } from './own-products.component';

/**
 * Where the chosen image is. `uploading` covers both hops, the BFF's issue and
 * the store's PUT; `failed` is one that may succeed if tried again, and
 * `refused` one the BFF answered with a 400, which the same file never will.
 */
type ImageStatus = 'uploading' | 'uploaded' | 'failed' | 'refused';

interface ChosenImage {
  readonly name: string;
  readonly status: ImageStatus;
}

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
          } @else {
            <ion-item
              ><ion-note i18n="@@publish.published"
                >Published as <code>{{ id }}</code
                >.</ion-note
              ></ion-item
            >
          }
        }

        @if (error()?.kind === 'idReused') {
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
  private readonly images = inject(ProductImagesApi);
  private readonly imageSource = inject(ImageSource);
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

  readonly error = this.errorState.asReadonly();
  readonly publishedId = this.publishedIdState.asReadonly();

  // The image is not a form control, because no input renders it. Its key is
  // still part of the command, so `setImageKey` reports each change of it to the
  // identity as an edit, as `valueChanges` does for the form.
  private readonly imageState = signal<ChosenImage | null>(null);
  private readonly imageKeyState = signal<string | null>(null);
  private readonly imageErrorState = signal<DisplayError | null>(null);
  private readonly imageFieldErrorsState = signal<readonly string[]>([]);
  private readonly imagePickRefusalState = signal<string | null>(null);
  /** The file behind `image()`, kept so Try again sends the same bytes. */
  private imageFile: File | null = null;
  /** Bumped by every new upload and every removal, so a superseded reply lands on nothing. */
  private uploads = 0;

  /** The chosen image and where its upload is, or null for a product with none. */
  readonly image = this.imageState.asReadonly();
  /**
   * The upload's key once its bytes are in the store, which the command carries.
   * The store keeps an upload for a day (backend ADR-106), so a publish that fails
   * is retried with the same key.
   */
  readonly imageKey = this.imageKeyState.asReadonly();
  /** The BFF's refusal of the upload request, other than a 400's field messages. */
  readonly imageError = this.imageErrorState.asReadonly();
  /** A 400's messages for the image, under the control as a field's are. */
  readonly imageFieldErrors = this.imageFieldErrorsState.asReadonly();
  /** The device's refusal of the last pick, shown under the image; null after a dismissal. */
  readonly imagePickRefusal = this.imagePickRefusalState.asReadonly();
  /** An image is chosen and is not in the store, so Publish would leave it off. */
  readonly imageBusy = computed(() => {
    const image = this.imageState();
    return image !== null && image.status !== 'uploaded';
  });

  /**
   * Spec §6's 429 row. Get quote, Place order and Cancel order draw on the same
   * bucket, so a 429 to any of them disables Publish too, which the gateway would
   * refuse as well (`client-architecture.md` §10).
   */
  readonly rateLimit = inject(RateLimitWindows).authenticated;

  /** The publish's one replay after a sign-in, and the upload's own. */
  private readonly replay = new ReplayOnce(this.auth, this.rateLimit);
  private readonly uploadReplay = new ReplayOnce(this.auth, this.rateLimit);

  /** Publishes out and unanswered, since the button stays live. */
  private readonly sends = new FormSends(this.auth, this.identity);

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
        this.replay.rearm();
        // The key is under the last seller's prefix, so the next seller's
        // publish would be refused for carrying it.
        this.clearImage();
        this.identity.onSuccess();
      });
    });
  }

  protected chooseLabel(): string {
    return this.imageState()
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

  /**
   * The file is uploaded when it is chosen and not when Publish is pressed, so a
   * failed upload never publishes a product without its image (spec §5.5).
   */
  async chooseImage(): Promise<void> {
    let file: File | null;
    try {
      file = await this.imageSource.pick();
    } catch (error) {
      if (!(error instanceof ImagePickError)) throw error;
      // The image already chosen, if any, stays as it was.
      this.imagePickRefusalState.set(error.message);
      return;
    }
    this.imagePickRefusalState.set(null);
    if (file === null) return;
    // A file the seller chose is a new entry, with its own one replay after a
    // sign-in; the replay itself goes through `upload()`, so it cannot loop.
    this.uploadReplay.rearm();
    this.upload(file);
  }

  /** The image's own Try again: the same file, under a new key, since a key is single use. */
  retryUpload(): void {
    if (this.imageFile !== null && this.imageState()?.status === 'failed') this.upload(this.imageFile);
  }

  removeImage(): void {
    this.clearImage();
  }

  private clearImage(): void {
    this.uploads++;
    // What is chosen next is a new entry, with its own one replay after a sign-in.
    this.uploadReplay.rearm();
    this.imageFile = null;
    this.imageState.set(null);
    this.imageErrorState.set(null);
    this.imageFieldErrorsState.set([]);
    this.imagePickRefusalState.set(null);
    this.setImageKey(null);
  }

  private setImageKey(key: string | null): void {
    if (this.imageKeyState() === key) return;
    this.imageKeyState.set(key);
    this.identity.onEdit();
  }

  /**
   * A reply that lands while nobody is signed in is still read, because the draft
   * waits for its owner: dropped, it would leave the image at `uploading`, with
   * Publish held and no Try again. A different seller's sign-in bumps `uploads`.
   */
  private upload(file: File): void {
    const upload = ++this.uploads;
    const current = () => upload === this.uploads;

    this.imageFile = file;
    this.imageState.set({ name: file.name, status: 'uploading' });
    this.imageErrorState.set(null);
    this.imageFieldErrorsState.set([]);
    this.setImageKey(null);

    let issued = false;
    this.images
      .issue({ contentType: file.type, sizeBytes: file.size })
      .pipe(
        switchMap((granted) => {
          issued = true;
          return this.images.upload(granted, file).pipe(map(() => granted.key));
        }),
      )
      .subscribe({
        next: (key) => {
          if (!current()) return;
          this.uploadReplay.rearm();
          this.imageState.set({ name: file.name, status: 'uploaded' });
          this.setImageKey(key);
        },
        error: (failure: unknown) => {
          if (!current()) return;

          // The store's refusal is not the platform's: it answers in S3's XML,
          // not a problem body, and a 403 there is an expired or mismatched
          // signature rather than a missing permission. So it is not mapped.
          // A new issue is the remedy for every way it fails, and the line
          // under the image says to try again.
          if (issued) {
            this.imageState.set({ name: file.name, status: 'failed' });
            return;
          }

          // Every 400 is the BFF refusing this file's type or size, keyed or
          // not, and the same file sent again is refused again: so not
          // `failed`, whose Try again would only ask the same question.
          const displayed = mapError(failure, { permission: PERMISSIONS.catalogWrite });
          if (failure instanceof HttpErrorResponse && failure.status === 400) {
            this.imageState.set({ name: file.name, status: 'refused' });
            this.imageFieldErrorsState.set(Object.values(displayed.fields ?? {}).flat());
            // Keyed fields all landed under the image; a 400 with none says
            // what it says in the banner, as any other 400 would.
            if (!displayed.fields) this.imageErrorState.set(displayed);
            return;
          }

          this.imageState.set({ name: file.name, status: 'failed' });
          this.imageErrorState.set(displayed);

          // Spec §6's 401 row, as for a publish: the issue was refused at the
          // edge and wrote nothing, so the same file is asked about again once
          // the seller has signed in.
          if (displayed.kind === 'signIn') this.signInAndReupload(upload, file);
        },
      });
  }

  /**
   * `signInAndReplay()`, for the upload, while it is still the one the page is
   * waiting on. With nothing sent, the image line already says it did not upload.
   */
  private signInAndReupload(upload: number, file: File): void {
    this.uploadReplay.signInAndReplay({
      error: this.imageErrorState,
      still: () => upload === this.uploads,
      send: () => {
        this.upload(file);
        return true;
      },
      unsent: () => null,
    });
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

    const value = this.form.getRawValue();
    const imageKey = this.imageKeyState();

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

    const landed = this.sends.sent(command.commandId);
    this.catalog.publish(command).subscribe({
      next: (productId) => {
        if (!landed()) return;
        this.replay.rearm();
        this.errorState.set(null);
        this.publishedIdState.set(productId);
        // The same values under the fresh id would be a second product, so the
        // form is emptied in this same callback: nothing renders in between, and
        // an empty form disables the button.
        this.identity.onSuccess();
        this.form.reset({ name: '', amount: null, currency: '' });
        this.clearImage();

        // Navigating to the products tab would not reload it, because Ionic hands
        // back the cached page (`client-architecture.md` §12). Staying here also
        // keeps the returned id in front of the seller.
        this.catalogRefresh.request();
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
          this.identity.onSuccess();
          this.form.reset({ name: '', amount: null, currency: '' });
          this.clearImage();
          this.catalogRefresh.request();
          return;
        }

        if (displayed.kind === 'idReused') {
          // The earlier publish under this id committed and this edited one did
          // not run, so the form keeps the values that were not applied. With the
          // fresh id the next press is a second product, which the note under the
          // form warns of (`client-architecture.md` §5).
          this.errorState.set(displayed);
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

  /**
   * A form started again holds another publish than the one refused, so nothing is
   * replayed even for that seller coming back. With nothing sent the page says so,
   * unless a publish is out whose reply will (`client-architecture.md` §12).
   */
  private signInAndReplay(): void {
    this.replay.signInAndReplay({
      error: this.errorState,
      still: this.sends.entry(),
      send: () => this.publish(),
      unsent: () => (this.sends.awaited() ? null : notSentError()),
    });
  }
}
