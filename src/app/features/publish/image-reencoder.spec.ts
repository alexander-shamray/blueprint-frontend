import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reencodeImage } from './image-reencoder';

describe('reencodeImage', () => {
  const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
  const close = vi.fn();
  let canvas: HTMLCanvasElement;
  let written: string | null;

  beforeEach(() => {
    vi.clearAllMocks();
    written = null;
    canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue(context as never);
    vi.spyOn(canvas, 'toBlob').mockImplementation((done, type) =>
      done(new Blob(['pixels'], { type: written ?? type })),
    );
    vi.spyOn(document, 'createElement').mockReturnValue(canvas);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const drawnAs = (width: number, height: number) =>
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width, height, close })),
    );
  const photo = (type = 'image/jpeg') => new File(['EXIF: 59.93 N, 30.33 E'], 'mug.jpg', { type });

  it('sends the pixels alone, under the name that was picked', async () => {
    drawnAs(800, 600);
    const clean = await reencodeImage(photo());

    expect(await clean.text()).toBe('pixels');
    expect([clean.name, clean.type]).toEqual(['mug.jpg', 'image/jpeg']);
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    expect(close).toHaveBeenCalled();
  });

  it('scales a photo down to what an iPhone draws, keeping its shape', async () => {
    drawnAs(6000, 8000);
    await reencodeImage(photo());

    expect([canvas.width, canvas.height]).toEqual([3072, 4096]);
  });

  it('keeps a PNG a PNG with its transparency, and lays anything else on white', async () => {
    drawnAs(10, 10);
    expect((await reencodeImage(photo('image/png'))).type).toBe('image/png');
    expect(context.fillRect).not.toHaveBeenCalled();

    expect((await reencodeImage(photo('image/heic'))).type).toBe('image/jpeg');
    expect(context.fillRect).toHaveBeenCalledOnce();
  });

  it('names the type the browser wrote, not the one it was asked for', async () => {
    drawnAs(10, 10);
    written = 'image/png';

    expect((await reencodeImage(photo('image/webp'))).type).toBe('image/png');
  });

  it('rejects when the browser cannot write the image, and lets the bitmap go', async () => {
    drawnAs(10, 10);
    vi.mocked(canvas.toBlob).mockImplementation((done) => done(null));

    await expect(reencodeImage(photo())).rejects.toThrow('could not write');
    expect(close).toHaveBeenCalled();
  });
});
