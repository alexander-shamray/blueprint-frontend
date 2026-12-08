import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject } from '@angular/core';
import { Camera, CameraErrorCode, MediaResult, MediaTypeSelection } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import { ActionSheetController } from '@ionic/angular';

/**
 * Where Publish gets an image from. A file input would answer on Android too. The
 * native source serves it so that both shells take a photo the same way, and a
 * refused permission is a sentence rather than a chooser that does nothing.
 */
@Injectable({
  providedIn: 'root',
  useFactory: () =>
    Capacitor.isNativePlatform() ? inject(NativeImageSource) : inject(WebImageSource),
})
export abstract class ImageSource {
  /**
   * The chosen file, or null for a dismissed chooser. Rejects with an
   * `ImagePickError` when the device refuses or fails to give an image. Any other
   * rejection is a defect in the source, which the page lets through unshown.
   */
  abstract pick(): Promise<File | null>;
}

/**
 * The device refused or failed to give an image (a denied permission, no
 * camera, a photo that could not be read), said in a sentence the page shows
 * as it is.
 */
export class ImagePickError extends Error {
  override readonly name = 'ImagePickError';
}

/**
 * A file input that is never rendered. A browser with no `cancel` event leaves a
 * dismissed chooser's promise pending and its input in the document. That does no
 * harm, because the page shows no state for a choice in progress.
 */
@Injectable({ providedIn: 'root' })
export class WebImageSource extends ImageSource {
  private readonly document = inject(DOCUMENT);

  pick(): Promise<File | null> {
    const input = this.document.createElement('input');
    input.type = 'file';
    // Not the BFF's closed list, of which a copy here would drift. The BFF answers
    // a type outside it with a 400, which the form shows under the image.
    input.accept = 'image/*';
    input.hidden = true;
    // A WebView may not open a chooser for an input outside the document.
    this.document.body.append(input);

    return new Promise<File | null>((resolve) => {
      const settle = (file: File | null) => {
        input.remove();
        resolve(file);
      };
      input.addEventListener('change', () => settle(input.files?.item(0) ?? null), { once: true });
      input.addEventListener('cancel', () => settle(null), { once: true });
      input.click();
    });
  }
}

/** The two members of `@capacitor/camera` the native strategy drives. */
export type CameraPlugin = Pick<typeof Camera, 'takePhoto' | 'chooseFromGallery'>;

/**
 * A plain object and not the plugin itself, which is a proxy that answers every
 * property name with a method. The injector would find an `ngOnDestroy` on it, and
 * the call at teardown is refused as `UNIMPLEMENTED`.
 */
export const CAMERA = new InjectionToken<CameraPlugin>('CAMERA', {
  factory: (): CameraPlugin => ({
    takePhoto: (options) => Camera.takePhoto(options),
    chooseFromGallery: (options) => Camera.chooseFromGallery(options),
  }),
});

/**
 * How the image's bytes are read back from the path the plugin answers with.
 * `fetch` resolves on a 404 or a 500 too, and its body would be taken for the
 * photo, so a non-2xx answer rejects and `pick` reads it as unreadable.
 */
export const READ_PHOTO = new InjectionToken<(webPath: string) => Promise<Blob>>('READ_PHOTO', {
  factory: () => async (webPath) => {
    const response = await fetch(webPath);
    if (!response.ok) throw new Error(`The photo could not be read: ${response.status}`);
    return response.blob();
  },
});

/** The refusals the seller can act on. Any other code is shown as `unreadable()`. */
const REFUSALS: Partial<Record<string, string>> = {
  [CameraErrorCode.CameraPermissionDenied]:
    $localize`:@@image.cameraDenied:Blueprint may not use the camera. Allow it in Settings, or choose from the library.`,
  [CameraErrorCode.GalleryPermissionDenied]:
    $localize`:@@image.galleryDenied:Blueprint may not open your photos. Allow it in Settings, or take a photo.`,
  [CameraErrorCode.NoCameraAvailable]:
    $localize`:@@image.noCamera:This device has no camera. Choose from the library.`,
};

const unreadable = () => $localize`:@@image.unreadable:The image could not be read. Try again.`;

/** The seller backing out, which is a dismissal and not a refusal. */
const CANCELLED: readonly string[] = [
  CameraErrorCode.TakePhotoCancelled,
  CameraErrorCode.ChooseMediaCancelled,
];

/**
 * The sheet asks camera or library because the plugin's own prompt, `getPhoto`, is
 * deprecated. Passing `saveToGallery` would need storage permissions on Android and
 * `NSPhotoLibraryAddUsageDescription` on iOS, and neither shell declares them.
 */
@Injectable({ providedIn: 'root' })
export class NativeImageSource extends ImageSource {
  private readonly sheets = inject(ActionSheetController);
  private readonly camera = inject(CAMERA);
  private readonly readPhoto = inject(READ_PHOTO);

  async pick(): Promise<File | null> {
    const sheet = await this.sheets.create({
      header: $localize`:@@image.sheetHeader:Add an image`,
      buttons: [
        { text: $localize`:@@image.takePhoto:Take a photo`, data: 'camera' },
        { text: $localize`:@@image.chooseLibrary:Choose from library`, data: 'library' },
        { text: $localize`:@@own.cancel:Cancel`, role: 'cancel' },
      ],
    });
    await sheet.present();
    const { data: from } = await sheet.onDidDismiss<'camera' | 'library'>();
    if (from !== 'camera' && from !== 'library') return null;

    let photo: MediaResult | undefined;
    try {
      photo =
        from === 'camera'
          ? await this.camera.takePhoto({ quality: 90 })
          : (
              await this.camera.chooseFromGallery({
                mediaType: MediaTypeSelection.Photo,
                quality: 90,
              })
            ).results[0];
    } catch (error) {
      const code = errorCode(error);
      if (code !== null && CANCELLED.includes(code)) return null;
      throw new ImagePickError(
        (code !== null && REFUSALS[code]) || unreadable(),
      );
    }
    if (photo?.webPath === undefined) return null;

    // The plugin answers with a path the WebView serves and not with bytes. The
    // type is the one the WebView serves it as, and the BFF judges it.
    let bytes: Blob;
    try {
      bytes = await this.readPhoto(photo.webPath);
    } catch {
      throw new ImagePickError(unreadable());
    }
    const name = photo.webPath.split('/').pop() || 'photo';
    return new File([bytes], name, { type: bytes.type });
  }
}

/** The plugin rejects with a `CapacitorException`, whose `code` names the refusal. */
function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}
