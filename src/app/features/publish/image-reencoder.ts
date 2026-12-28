import { InjectionToken } from '@angular/core';

/** The longer edge of what is uploaded: iOS refuses a canvas much over 16 megapixels. */
const LONGEST_EDGE = 4096;

/** The types a canvas writes that keep transparency. Any other image goes out as a JPEG. */
const KEPT_TYPES: readonly string[] = ['image/png', 'image/webp'];

/**
 * The image's pixels in a file of their own. What the camera wrote beside them, the
 * place it was taken included, would otherwise be public with the product's photo.
 * Rejects for a file the browser cannot draw.
 */
export type ReencodeImage = (file: File) => Promise<File>;

export const REENCODE_IMAGE = new InjectionToken<ReencodeImage>('REENCODE_IMAGE', {
  factory: () => reencodeImage,
});

export async function reencodeImage(file: File): Promise<File> {
  // Drawn as the photo's orientation says, which is lost with the rest of its metadata.
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, LONGEST_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('The browser gave no canvas to draw the image on.');

    const type = KEPT_TYPES.includes(file.type) ? file.type : 'image/jpeg';
    if (type === 'image/jpeg') {
      // A JPEG has no transparency, and what was transparent would come out black.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
    if (drawn === null) throw new Error('The browser could not write the image.');
    // The blob's own type, since a browser that cannot write the one asked for writes a PNG.
    return new File([drawn], file.name, { type: drawn.type });
  } finally {
    bitmap.close();
  }
}
