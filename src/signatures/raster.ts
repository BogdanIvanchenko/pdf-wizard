/**
 * Turns a drawn, typed or uploaded signature into a small, tightly cropped,
 * transparent PNG that can be placed on a page and embedded with pdf-lib.
 */

export interface MarkImage {
  src: string;
  width: number;
  height: number;
}

/** Long side of saved images. 160 pt at 300 dpi is about 670 px, so this stays sharp in print and small in storage. */
const MAX_SIDE = 800;
/** Long side an upload is reduced to before processing. */
const UPLOAD_MAX_SIDE = 1600;
/** Pixels fainter than this (alpha 0–255) count as empty: drops noise and keeps the PNG small. */
const ALPHA_FLOOR = 12;

function newCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

/**
 * Crops a canvas to its ink (non-transparent pixels) plus a little padding, scales it
 * down to MAX_SIDE and encodes a PNG. Returns null when there is no ink.
 */
export function trimToPng(source: HTMLCanvasElement): MarkImage | null {
  const { width: w, height: h } = source;
  // Work on a copy so the caller's canvas (e.g. the drawing pad) is left as it is.
  const work = newCanvas(w, h);
  const ctx = ctx2d(work);
  ctx.drawImage(source, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4 + 3;
      if (d[i] < ALPHA_FLOOR) {
        d[i] = 0;
        continue;
      }
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  ctx.putImageData(img, 0, 0);
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.03) + 2;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const scale = Math.min(1, MAX_SIDE / Math.max(cw, ch));
  const out = newCanvas(cw * scale, ch * scale);
  const octx = ctx2d(out);
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(work, x0, y0, cw, ch, 0, 0, out.width, out.height);
  return { src: out.toDataURL('image/png'), width: out.width, height: out.height };
}

/** Uploads above this size are refused before decoding: a huge photo decoded at full resolution can run the tab out of memory. */
const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

export class UploadTooLargeError extends Error {}

/** Decodes an image file (respecting phone-photo orientation) into a canvas no larger than UPLOAD_MAX_SIDE. */
export async function fileToCanvas(file: File): Promise<HTMLCanvasElement> {
  if (file.size > UPLOAD_MAX_BYTES) throw new UploadTooLargeError('This image is too large. Use a photo or scan under 25 MB.');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, UPLOAD_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const c = newCanvas(bitmap.width * scale, bitmap.height * scale);
    const ctx = ctx2d(c);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, c.width, c.height);
    return c;
  } finally {
    bitmap.close();
  }
}

/** Why background removal left an image as it was. */
export type BackgroundSkip = 'transparent' | 'dark';

/** Share of transparent pixels above which an upload is taken to have no background to remove. */
const TRANSPARENT_SHARE = 0.2;
/** Paper darker than this (luminance 0–255) can't be told apart from ink reliably. */
const MIN_PAPER = 128;

/**
 * Makes the paper of a scanned or photographed signature transparent.
 * The paper brightness is estimated from the image itself (most pixels are paper),
 * and pixels fade out smoothly towards it so edges stay soft. Colours are
 * "un-blended" from the paper so the remaining ink keeps its colour, not a grey halo.
 * Images that are already transparent, or whose background is too dark, are returned unchanged.
 */
export function removeBackground(source: HTMLCanvasElement): { canvas: HTMLCanvasElement; skipped?: BackgroundSkip } {
  const { width: w, height: h } = source;
  const out = newCanvas(w, h);
  const ctx = ctx2d(out);
  ctx.drawImage(source, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const lum = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const l = Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
    lum[p] = l;
    if (d[i + 3] > ALPHA_FLOOR) hist[l]++;
  }
  // Paper brightness: the 60th percentile of visible pixels (ink rarely covers more than a third of a signature photo).
  let total = 0;
  for (const n of hist) total += n;
  if (total < w * h * (1 - TRANSPARENT_SHARE)) return { canvas: source, skipped: 'transparent' };
  let paper = 255;
  for (let l = 0, seen = 0; l < 256; l++) {
    seen += hist[l];
    if (seen >= total * 0.6) {
      paper = l;
      break;
    }
  }
  if (paper < MIN_PAPER) return { canvas: source, skipped: 'dark' };
  const hi = paper - 30; // at or above: paper → transparent
  const lo = Math.max(0, hi - 90); // at or below: solid ink
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const a = Math.min(1, Math.max(0, (hi - lum[p]) / (hi - lo)));
    if (a <= 0) {
      d[i + 3] = 0;
      continue;
    }
    // Remove the paper's contribution from partially transparent edge pixels.
    for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, Math.round((d[i + c] - (1 - a) * paper) / a)));
    d[i + 3] = Math.round(a * d[i + 3]);
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: out };
}

/** Renders a typed name in a handwriting font onto a transparent canvas. The font must already be loaded. */
export function renderTyped(text: string, family: string, color: string): HTMLCanvasElement {
  const size = 140;
  const font = `${size}px "${family}"`;
  const measure = ctx2d(newCanvas(1, 1));
  measure.font = font;
  const m = measure.measureText(text);
  // Script fonts overhang their advance width; leave generous room and let trimming crop it.
  const w = Math.ceil(m.width + size * 1.5);
  const h = Math.ceil(size * 2.2);
  const c = newCanvas(w, h);
  const ctx = ctx2d(c);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, size * 0.75, size * 1.4);
  return c;
}
