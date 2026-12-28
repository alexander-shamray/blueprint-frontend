import { HttpErrorResponse } from '@angular/common/http';
import { computed, signal } from '@angular/core';
import { map, switchMap } from 'rxjs';
import { ProductImagesApi } from '@core/api/product-images.api';
import { PERMISSIONS } from '@core/api/types';
import { AuthService } from '@core/auth/auth.service';
import { DisplayError, mapError } from '@core/errors/error-mapper';
import { RateLimitView } from '@core/errors/rate-limit';
import { ReplayOnce } from '@core/flows/replay-once';
import { ReencodeImage } from './image-reencoder';
import { ImagePickError, ImageSource } from './image-source';

/**
 * Where the chosen image is. `uploading` covers the re-encoding and both hops, the BFF's issue and the store's PUT;
 * `failed` is one that may succeed if tried again, and `refused` one the BFF answered with a 400 or the browser could
 * not draw, which the same file never will.
 */
export type ImageStatus = 'uploading' | 'uploaded' | 'failed' | 'refused';

export interface ChosenImage {
  readonly name: string;
  readonly status: ImageStatus;
}

/** What the publish page lends its image. */
export interface ImagePage {
  readonly images: ProductImagesApi;
  readonly imageSource: ImageSource;
  readonly reencode: ReencodeImage;
  readonly auth: AuthService;
  readonly rateLimit: RateLimitView;
  /** The key is part of the command, so each change of it is an edit of the draft. */
  readonly keyChanged: () => void;
}

/**
 * The publish form's image and its upload. It is not a form control, because no
 * input renders it.
 */
export class ImageUpload {
  private readonly chosenState = signal<ChosenImage | null>(null);
  private readonly keyState = signal<string | null>(null);
  private readonly errorState = signal<DisplayError | null>(null);
  private readonly fieldErrorsState = signal<readonly string[]>([]);
  private readonly pickRefusalState = signal<string | null>(null);
  /** The file behind `chosen`, re-encoded, kept so Try again sends the same bytes. */
  private file: File | null = null;
  /** Bumped by every new upload and every removal, so a superseded reply lands on nothing. */
  private uploads = 0;

  /** The chosen image and where its upload is, or null for a product with none. */
  readonly chosen = this.chosenState.asReadonly();
  /**
   * The upload's key once its bytes are in the store, which the command carries.
   * The store keeps an upload for a day (backend ADR-106), so a publish that fails
   * is retried with the same key.
   */
  readonly key = this.keyState.asReadonly();
  /** The BFF's refusal of the upload request, other than a 400's field messages. */
  readonly error = this.errorState.asReadonly();
  /**
   * A 400's messages for the image, or the client's own for one it could not draw, under
   * the control as a field's are.
   */
  readonly fieldErrors = this.fieldErrorsState.asReadonly();
  /** The device's refusal of the last pick, shown under the image; null after a dismissal. */
  readonly pickRefusal = this.pickRefusalState.asReadonly();
  /** An image is chosen and is not in the store, so Publish would leave it off. */
  readonly busy = computed(() => {
    const chosen = this.chosenState();
    return chosen !== null && chosen.status !== 'uploaded';
  });

  /** The upload's one replay after a sign-in, apart from the publish's. */
  private readonly replay: ReplayOnce;

  constructor(private readonly page: ImagePage) {
    this.replay = new ReplayOnce(page.auth, page.rateLimit);
  }

  /**
   * The file is uploaded when it is chosen and not when Publish is pressed, so a
   * failed upload never publishes a product without its image (spec §5.5).
   */
  async choose(): Promise<void> {
    let file: File | null;
    try {
      file = await this.page.imageSource.pick();
    } catch (error) {
      if (!(error instanceof ImagePickError)) throw error;
      // The image already chosen, if any, stays as it was.
      this.pickRefusalState.set(error.message);
      return;
    }
    this.pickRefusalState.set(null);
    if (file === null) return;
    // A file the seller chose is a new entry, with its own one replay after a
    // sign-in; the replay itself goes through `upload()`, so it cannot loop.
    this.replay.rearm();
    await this.prepare(file);
  }

  /**
   * Uploads the image re-encoded, and never the file as it was picked. It counts as
   * uploading from here on, so that Publish waits for it.
   */
  private async prepare(picked: File): Promise<void> {
    const upload = this.begin(picked.name);
    this.file = null;
    let clean: File;
    try {
      clean = await this.page.reencode(picked);
    } catch {
      if (upload !== this.uploads) return;
      this.chosenState.set({ name: picked.name, status: 'refused' });
      this.fieldErrorsState.set([$localize`:@@image.undrawable:This file could not be read as an image.`]);
      return;
    }
    if (upload === this.uploads) this.upload(clean);
  }

  /** A new entry under the image, which supersedes whatever was out. Answers its number. */
  private begin(name: string): number {
    this.chosenState.set({ name, status: 'uploading' });
    this.errorState.set(null);
    this.fieldErrorsState.set([]);
    this.setKey(null);
    return ++this.uploads;
  }

  /** The image's own Try again: the same file, under a new key, since a key is single use. */
  retry(): void {
    if (this.file !== null && this.chosenState()?.status === 'failed') this.upload(this.file);
  }

  clear(): void {
    this.uploads++;
    // What is chosen next is a new entry, with its own one replay after a sign-in.
    this.replay.rearm();
    this.file = null;
    this.chosenState.set(null);
    this.errorState.set(null);
    this.fieldErrorsState.set([]);
    this.pickRefusalState.set(null);
    this.setKey(null);
  }

  private setKey(key: string | null): void {
    if (this.keyState() === key) return;
    this.keyState.set(key);
    this.page.keyChanged();
  }

  /**
   * A reply that lands while nobody is signed in is still read, because the draft
   * waits for its owner: dropped, it would leave the image at `uploading`, with
   * Publish held and no Try again. A different seller's sign-in bumps `uploads`.
   */
  private upload(file: File): void {
    const upload = this.begin(file.name);
    const current = () => upload === this.uploads;
    this.file = file;

    let issued = false;
    this.page.images
      .issue({ contentType: file.type, sizeBytes: file.size })
      .pipe(
        switchMap((granted) => {
          issued = true;
          return this.page.images.upload(granted, file).pipe(map(() => granted.key));
        }),
      )
      .subscribe({
        next: (key) => {
          if (!current()) return;
          this.replay.rearm();
          this.chosenState.set({ name: file.name, status: 'uploaded' });
          this.setKey(key);
        },
        error: (failure: unknown) => {
          if (!current()) return;

          // The store's refusal is not the platform's: it answers in S3's XML,
          // not a problem body, and a 403 there is an expired or mismatched
          // signature rather than a missing permission. So it is not mapped.
          // A new issue is the remedy for every way it fails, and the line
          // under the image says to try again.
          if (issued) {
            this.chosenState.set({ name: file.name, status: 'failed' });
            return;
          }

          // Every 400 is the BFF refusing this file's type or size, keyed or
          // not, and the same file sent again is refused again: so not
          // `failed`, whose Try again would only ask the same question.
          const displayed = mapError(failure, { permission: PERMISSIONS.catalogWrite });
          if (failure instanceof HttpErrorResponse && failure.status === 400) {
            this.chosenState.set({ name: file.name, status: 'refused' });
            this.fieldErrorsState.set(Object.values(displayed.fields ?? {}).flat());
            // Keyed fields all landed under the image; a 400 with none says
            // what it says in the banner, as any other 400 would.
            if (!displayed.fields) this.errorState.set(displayed);
            return;
          }

          this.chosenState.set({ name: file.name, status: 'failed' });
          this.errorState.set(displayed);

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
    this.replay.signInAndReplay({
      error: this.errorState,
      still: () => upload === this.uploads,
      send: () => {
        this.upload(file);
        return true;
      },
      unsent: () => null,
    });
  }
}
