/**
 * pdf.js wrapper: loading documents and rendering page images.
 * pdf.js runs its parser in a Web Worker so the UI stays responsive.
 */
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Matrix, PageView, SourceDoc } from '../types';
import { uid } from '../types';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const assetBase = new URL('pdfjs/', document.baseURI).href;

const proxies = new Map<string, PDFDocumentProxy>();

export class PdfLoadError extends Error {}

export async function loadPdf(file: File): Promise<SourceDoc> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let proxy: PDFDocumentProxy;
  try {
    proxy = await pdfjs.getDocument({
      // pdf.js transfers (detaches) the buffer it gets, so give it a copy.
      data: bytes.slice(),
      cMapUrl: assetBase + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: assetBase + 'standard_fonts/',
      wasmUrl: assetBase + 'wasm/',
      iccUrl: assetBase + 'iccs/',
    }).promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'PasswordException') {
      throw new PdfLoadError(`"${file.name}" is password-protected. Remove the password first.`);
    }
    throw new PdfLoadError(`"${file.name}" could not be opened as a PDF.`);
  }

  const pages: PageView[] = [];
  for (let i = 1; i <= proxy.numPages; i++) {
    const page = await proxy.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    pages.push({ width: vp.width, height: vp.height, transform: vp.transform as Matrix });
  }

  const id = uid();
  proxies.set(id, proxy);
  return { id, name: file.name.replace(/\.pdf$/i, ''), bytes, pages };
}

export function getPage(docId: string, pageIndex: number): Promise<PDFPageProxy> {
  const proxy = proxies.get(docId);
  if (!proxy) throw new Error('Document not loaded');
  return proxy.getPage(pageIndex + 1);
}

export async function renderToCanvas(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  cssWidth: number,
  signal?: AbortSignal,
): Promise<number> {
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = (cssWidth / base.width) * dpr;
  const viewport = page.getViewport({ scale });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const task = page.render({ canvas, viewport });
  signal?.addEventListener('abort', () => task.cancel());
  await task.promise;
  return scale;
}

/* ---------- Thumbnail cache + small render queue (keeps weak PCs responsive) ---------- */

const thumbCache = new Map<string, string>();
const queue: Array<() => Promise<void>> = [];
let running = 0;
const MAX_PARALLEL = 2;

function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const job = queue.shift()!;
    running++;
    job().finally(() => {
      running--;
      pump();
    });
  }
}

/** Width buckets avoid re-rendering for every pixel of zoom. */
export function thumbBucket(cssWidth: number) {
  return cssWidth <= 160 ? 160 : cssWidth <= 260 ? 260 : 400;
}

export function getThumbnail(docId: string, pageIndex: number, cssWidth: number): Promise<string> {
  const bucket = thumbBucket(cssWidth);
  const key = `${docId}:${pageIndex}:${bucket}`;
  const cached = thumbCache.get(key);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve, reject) => {
    queue.push(async () => {
      try {
        const hit = thumbCache.get(key);
        if (hit) return resolve(hit);
        const page = await getPage(docId, pageIndex);
        const canvas = document.createElement('canvas');
        await renderToCanvas(page, canvas, bucket);
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
        if (!blob) throw new Error('Thumbnail failed');
        const url = URL.createObjectURL(blob);
        thumbCache.set(key, url);
        resolve(url);
      } catch (e) {
        reject(e);
      }
    });
    pump();
  });
}
