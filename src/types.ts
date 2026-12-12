/**
 * Data model.
 *
 * Source PDFs are loaded once and never modified. A "pane" is a working document:
 * an ordered list of page items that point at pages of any loaded source
 * (so merging = adding another source's pages to the list). Edits are stored
 * as overlays and only applied when the pane is exported with pdf-lib.
 *
 * All coordinates are PDF user space (points, origin bottom-left, y up),
 * the same space pdf-lib draws in.
 */

/** Affine matrix [a, b, c, d, e, f] mapping PDF user space to viewport pixels at scale 1. */
export type Matrix = [number, number, number, number, number, number];

export interface PageView {
  /** Displayed size at scale 1 (rotation applied). */
  width: number;
  height: number;
  transform: Matrix;
}

export interface SourceDoc {
  id: string;
  name: string;
  bytes: Uint8Array;
  pages: PageView[];
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextEdit {
  id: string;
  /** Left end of the first line's baseline. */
  x: number;
  y: number;
  fontSize: number;
  text: string;
  color: string;
  /** Key of the original text run this edit replaces (editor only, so a run is never edited twice). */
  source?: string;
  /** Text direction in degrees, counter-clockwise in user space (0, 90, 180, 270). */
  rotate: number;
  /** Opaque rectangle painted under the new text to hide original content. */
  cover?: Rect & { color: string };
}

/**
 * An image placed on a page: a signature or initials. Like text, it is an
 * overlay that is only drawn into the PDF on export.
 */
export interface ImageEdit {
  id: string;
  kind: 'image';
  /** Bottom-left corner of the image in its own (upright) frame. */
  x: number;
  y: number;
  /** Size in points, in the image's own frame. */
  w: number;
  h: number;
  /** Degrees counter-clockwise in user space, same convention as TextEdit.rotate (the page's display rotation, so it looks upright). */
  rotate: number;
  /** Trimmed transparent PNG as a data URL. */
  src: string;
}

/** Text edits predate image edits and carry no `kind`. */
export type PageEdit = TextEdit | ImageEdit;

export const isImageEdit = (e: PageEdit): e is ImageEdit => (e as ImageEdit).kind === 'image';
export const isTextEdit = (e: PageEdit): e is TextEdit => !isImageEdit(e);

export interface PdfPageItem {
  id: string;
  kind: 'pdf';
  docId: string;
  pageIndex: number;
  edits: PageEdit[];
  /** Name the user gave the page in the editor. Unset means the default "Page N". */
  name?: string;
}

export interface TextPageItem {
  id: string;
  kind: 'text';
  text: string;
  fontSize: number;
  width: number;
  height: number;
}

export type PageItem = PdfPageItem | TextPageItem;

export type PaneId = 'left' | 'right';

export interface Pane {
  id: PaneId;
  name: string;
  pages: PageItem[];
}

export interface Workspace {
  docs: Record<string, SourceDoc>;
  panes: Record<PaneId, Pane>;
}

export const PAGE_SIZES = {
  A4: { width: 595.28, height: 841.89 },
  Letter: { width: 612, height: 792 },
} as const;

export const uid = () => crypto.randomUUID();
