/**
 * Builds the output PDF of a pane with pdf-lib, entirely in the browser.
 */
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib';
import type { ImageEdit, Pane, PageEdit, SourceDoc, TextEdit, TextPageItem } from '../types';
import { isImageEdit } from '../types';
import { LINE_HEIGHT, TEXT_PAGE_MARGIN, textAxes } from './geometry';

export class ExportError extends Error {}

function hexToRgb(hex: string) {
  const n = parseInt(hex.replace('#', ''), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Helvetica only covers Latin-1; anything else (Cyrillic, Greek, …) needs an embedded font. */
class Fonts {
  private helvetica?: PDFFont;
  private unicode?: PDFFont;
  constructor(private out: PDFDocument) {}

  async forText(text: string): Promise<PDFFont> {
    this.helvetica ??= await this.out.embedFont(StandardFonts.Helvetica);
    try {
      this.helvetica.encodeText(text.replace(/\n/g, ''));
      return this.helvetica;
    } catch {
      if (!this.unicode) {
        const [{ default: fontkit }, { default: fontUrl }] = await Promise.all([
          import('@pdf-lib/fontkit'),
          import('dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url'),
        ]);
        this.out.registerFontkit(fontkit);
        const bytes = await fetch(fontUrl).then((r) => r.arrayBuffer());
        this.unicode = await this.out.embedFont(bytes, { subset: true });
      }
      return this.unicode;
    }
  }
}

/** Each embedPng call adds a new image object, so a signature used on many pages is embedded once and reused. */
class Images {
  private cache = new Map<string, Promise<PDFImage>>();
  constructor(private out: PDFDocument) {}

  get(src: string): Promise<PDFImage> {
    let img = this.cache.get(src);
    if (!img) {
      img = this.out.embedPng(src).catch(() => {
        throw new ExportError('A signature image could not be added to the PDF.');
      });
      this.cache.set(src, img);
    }
    return img;
  }
}

async function drawImageEdit(page: PDFPage, edit: ImageEdit, images: Images) {
  // pdf-lib rotates about (x, y), the image's bottom-left corner, like the SVG preview.
  page.drawImage(await images.get(edit.src), { x: edit.x, y: edit.y, width: edit.w, height: edit.h, rotate: degrees(edit.rotate) });
}

async function drawEdit(page: PDFPage, edit: PageEdit, fonts: Fonts, images: Images) {
  if (isImageEdit(edit)) return drawImageEdit(page, edit, images);
  return drawTextEdit(page, edit, fonts);
}

async function drawTextEdit(page: PDFPage, edit: TextEdit, fonts: Fonts) {
  if (edit.cover) {
    const c = edit.cover;
    page.drawRectangle({ x: c.x, y: c.y, width: c.w, height: c.h, color: hexToRgb(c.color) });
  }
  if (!edit.text.trim()) return;
  const font = await fonts.forText(edit.text);
  const { down } = textAxes(edit.rotate);
  edit.text.split('\n').forEach((line, i) => {
    const off = i * edit.fontSize * LINE_HEIGHT;
    page.drawText(line, {
      x: edit.x + down[0] * off,
      y: edit.y + down[1] * off,
      size: edit.fontSize,
      font,
      color: hexToRgb(edit.color),
      rotate: degrees(edit.rotate),
    });
  });
}

export function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/(\s+)/)) {
      const candidate = line + word;
      if (line && font.widthOfTextAtSize(candidate.trimEnd(), size) > maxWidth) {
        lines.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line = candidate;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Text pages flow onto extra pages if the text is longer than one page. */
async function addTextPage(out: PDFDocument, item: TextPageItem, fonts: Fonts) {
  const font = await fonts.forText(item.text);
  const lineH = item.fontSize * LINE_HEIGHT;
  const maxW = item.width - TEXT_PAGE_MARGIN * 2;
  const perPage = Math.max(1, Math.floor((item.height - TEXT_PAGE_MARGIN * 2) / lineH));
  const lines = wrapText(item.text, font, item.fontSize, maxW);
  for (let start = 0; start < lines.length; start += perPage) {
    const page = out.addPage([item.width, item.height]);
    lines.slice(start, start + perPage).forEach((line, i) => {
      page.drawText(line, {
        x: TEXT_PAGE_MARGIN,
        y: item.height - TEXT_PAGE_MARGIN - item.fontSize - i * lineH,
        size: item.fontSize,
        font,
        color: rgb(0.1, 0.1, 0.12),
      });
    });
  }
}

export async function exportPane(pane: Pane, docs: Record<string, SourceDoc>): Promise<Uint8Array> {
  if (!pane.pages.length) throw new ExportError('There are no pages to save.');
  const out = await PDFDocument.create();
  const fonts = new Fonts(out);
  const images = new Images(out);

  // Copy all pages needed from each source in ONE copyPages call, so shared
  // resources (fonts, images) are copied once instead of once per page.
  const copied = new Map<string, PDFPage[]>();
  const bySource = new Map<string, number[]>();
  for (const item of pane.pages) {
    if (item.kind === 'pdf') {
      const list = bySource.get(item.docId) ?? [];
      list.push(item.pageIndex);
      bySource.set(item.docId, list);
    }
  }
  for (const [docId, indices] of bySource) {
    const doc = docs[docId];
    const src = await PDFDocument.load(doc.bytes, { ignoreEncryption: true });
    if (src.isEncrypted) {
      throw new ExportError(`"${doc.name}" is encrypted, so its pages can't be re-saved yet.`);
    }
    copied.set(docId, await out.copyPages(src, indices));
  }

  const cursor = new Map<string, number>();
  for (const item of pane.pages) {
    if (item.kind === 'text') {
      await addTextPage(out, item, fonts);
      continue;
    }
    const n = cursor.get(item.docId) ?? 0;
    cursor.set(item.docId, n + 1);
    const page = out.addPage(copied.get(item.docId)![n]);
    for (const edit of item.edits) await drawEdit(page, edit, fonts, images);
  }

  out.setProducer('PDF Wizard');
  out.setTitle(pane.name);
  return out.save({ useObjectStreams: true });
}

export function downloadPdf(bytes: Uint8Array, filename: string) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
