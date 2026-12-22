/** Pictures and codes from the camera. */
import { LocalError } from './engine/types.js';

const LONGEST_SIDE = 1920;

/**
 * Smaller, upright and drawn again as a new JPEG. That leaves out everything the camera wrote
 * into the file, including where the picture was taken (PO-07: no location is collected).
 */
export async function preparePhoto(file: Blob): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new LocalError('PHOTO_UNREADABLE');
  }
  const scale = Math.min(1, LONGEST_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return { bytes: await canvasBytes(canvas, 'image/jpeg', 0.82), mimeType: 'image/jpeg' };
}

export async function canvasBytes(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<ArrayBuffer> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new LocalError('PHOTO_UNREADABLE');
  return blob.arrayBuffer();
}

interface Detector {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>>;
}

/**
 * The browser's own reader knows bar codes and QR codes. Where there is none, a small library
 * reads QR codes only.
 */
export async function codeReader(): Promise<(video: HTMLVideoElement) => Promise<string | null>> {
  const Native = (globalThis as { BarcodeDetector?: (new () => Detector) & { getSupportedFormats: () => Promise<string[]> } }).BarcodeDetector;
  if (Native && (await Native.getSupportedFormats().catch(() => [])).length) {
    const detector = new Native();
    return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (video) => {
    const scale = Math.min(1, 640 / (video.videoWidth || 640));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    if (!canvas.width || !canvas.height) return null;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(data, width, height)?.data ?? null;
  };
}
