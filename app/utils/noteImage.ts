/**
 * Images pasted, dropped or picked into the analysis note. They are stored
 * inside the note's HTML, so they are shrunk first: a retina screenshot as PNG
 * is several MB, the same image as WebP at 1600px a few hundred KB.
 */

/** Longest side kept, in pixels: still sharp in the note, far smaller than a screenshot */
const MAX_SIDE = 1600;
const QUALITY = 0.85;

const readAsDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** The image scaled down to MAX_SIDE, as WebP (JPEG where the browser cannot encode WebP) */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const webp = canvas.toDataURL('image/webp', QUALITY);
  if (webp.startsWith('data:image/webp')) return webp;
  // JPEG has no transparency: white behind the image instead of black
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', QUALITY);
}

/** Data URL to insert for an image file: shrunk, unless that does not make it smaller */
export async function noteImageSource(file: File): Promise<string> {
  const original = await readAsDataUrl(file);
  // Redrawing would drop the animation
  if (file.type === 'image/gif') return original;
  try {
    const shrunk = await shrink(file);
    return shrunk.length < original.length ? shrunk : original;
  } catch {
    // A format the browser cannot decode into a canvas
    return original;
  }
}

/** The image files among pasted, dropped or picked files */
export const imageFiles = (files: FileList | null | undefined): File[] =>
  Array.from(files ?? []).filter(file => file.type.startsWith('image/'));
