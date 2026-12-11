import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ImageEdit, PageEdit, PdfPageItem, PageView, Rect, TextEdit } from '../types';
import { isImageEdit, isTextEdit, uid } from '../types';
import { getPage, renderToCanvas } from '../pdf/pdfjs';
import { applyMatrix, imageFromViewBox, pageRotation, rectToView, rotatedBox, textBox, userPoint, viewDeltaToUser, viewScale } from '../pdf/geometry';
import { findGuides, snapOffset, snapTargets, translate, unionRect, xLines, yLines } from '../pdf/guides';
import type { Guide } from '../pdf/guides';
import { StorageFullError, useSavedMarks } from '../signatures/store';
import type { MarkKind } from '../signatures/store';
import type { MarkImage } from '../signatures/raster';
import { EditShape } from './PagePreview';
import { SignMenu } from './SignMenu';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import undoIcon from '../assets/editor/arrow-u-up-left.svg';
import redoIcon from '../assets/editor/arrow-u-up-right.svg';
import helpIcon from '../assets/editor/question-mark.svg';

// The Create signature dialog and its handwriting fonts load only when first needed.
// If that file can't be fetched (offline, or the app was redeployed since this tab
// opened), a small dialog says so instead of the error taking down the workspace.
const loadSignatureDialog = () => import('./SignatureDialog');
const SignatureDialog = lazy(() => loadSignatureDialog().catch(() => ({ default: SignatureLoadFailed })));

function SignatureLoadFailed({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Sign" onClose={onClose}>
      <div className="compress">
        <p>The signature tools couldn’t be loaded. Check your connection, save your work, then reload the page.</p>
        <div className="modal-actions">
          <button className="btn primary" onClick={onClose} autoFocus>
            OK
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Editing a PDF page: text and signatures. PDFs don't store editable paragraphs,
 * so a text "edit" hides the original text under a rectangle filled with the
 * background colour and writes the new text on top. New text boxes and
 * signatures (images) can be placed anywhere.
 *
 * Interaction works like Figma: click selects, Shift+click adds/removes from the
 * selection, drag anywhere on a box moves the whole selection with smart-guide
 * snapping, and holding Shift while dragging locks the move to one axis. A single
 * selected signature has corner handles that resize it (aspect ratio kept).
 * Selection, guides and hit areas are drawn in view space (screen orientation);
 * the edits themselves are drawn in PDF user space.
 */

interface TextRun {
  key: string;
  str: string;
  x: number;
  y: number;
  fontSize: number;
  rotate: number;
  box: Rect;
}

type Mode = 'select' | 'add' | 'sign';

interface MoveGesture {
  type: 'move';
  id: string;
  start: [number, number];
  origEdits: PageEdit[];
  ids: string[];
  moved: boolean;
  /** What a plain click (no drag) does on pointer-up. */
  onClick: 'remove' | 'only' | null;
}

/** Corner being dragged: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right (view space). */
type Corner = 0 | 1 | 2 | 3;

interface ResizeGesture {
  type: 'resize';
  id: string;
  start: [number, number];
  corner: Corner;
  origEdits: PageEdit[];
  /** View-space box of the image when the drag started. */
  origBox: Rect;
  moved: boolean;
}

type Gesture = MoveGesture | ResizeGesture;

/** A signature chosen in the Sign menu, waiting for a click on the page. */
interface PendingMark extends MarkImage {
  kind: MarkKind;
}

const DRAG_THRESHOLD_PX = 3;
const SNAP_PX = 6;
const GUIDE_COLOR = '#f24822';
/** Default placed width and the smallest a signature can be resized to, in printed points (view units). */
const MARK_WIDTH: Record<MarkKind, number> = { signature: 160, initials: 60 };
const MIN_MARK_WIDTH = 12;
/** Corner handle hit area, in CSS pixels. */
const HANDLE_HIT_PX = 16;

function toHex(r: number, g: number, b: number) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

const isTyping = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable]');
/** Arrow keys move the selection, except while a control that uses them (fields, radio groups, tabs) has focus. */
const usesArrows = (t: EventTarget | null) =>
  t instanceof Element && !!t.closest('input, textarea, select, [role="radio"], [role="tab"], [role="slider"], [contenteditable]');

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function PageEditor({
  item,
  view,
  defaultName,
  initialTool,
  onSave,
  onClose,
}: {
  item: PdfPageItem;
  view: PageView;
  /** "Page N", shown when the page has no name of its own. */
  defaultName: string;
  /** Open with the Sign menu showing (from a page card's Sign action). */
  initialTool?: 'sign';
  onSave: (edits: PageEdit[], name: string | undefined) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(item.name ?? defaultName);
  /** An empty name or the default one means "no custom name", so the number keeps following the page. */
  const savedName = (() => {
    const n = name.trim();
    return n && n !== defaultName ? n : undefined;
  })();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const scaleRef = useRef(1);
  const [runs, setRuns] = useState<TextRun[]>([]);
  const [edits, setEdits] = useState<PageEdit[]>(item.edits);
  // Undo history of this editing session. Consecutive changes with the same key
  // (typing in one box, dragging a colour picker) collapse into one step.
  const [hist, setHist] = useState<{ past: PageEdit[][]; future: PageEdit[][] }>({ past: [], future: [] });
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const lastKey = useRef<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('select');
  // Signatures: the saved list, the Sign menu, the Create dialog and the mark waiting to be placed.
  const saved = useSavedMarks();
  const [menuOpen, setMenuOpen] = useState(initialTool === 'sign');
  const [creating, setCreating] = useState<MarkKind | null>(null);
  const [pending, setPending] = useState<PendingMark | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const signButton = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState(false);
  const [stageWidth, setStageWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  // Pointer capture retargets the click after a drag to the <svg>; that click must not clear the selection.
  const suppressClick = useRef(false);
  const rotation = pageRotation(view);
  /** View units per CSS pixel, to keep handles and labels a constant on-screen size. */
  const k = stageWidth ? view.width / stageWidth : 1;
  /** View units (physical points) per user-space unit: 1 unless the page has a /UserUnit. */
  const unit = viewScale(view);

  // Fit page into the available width (and height for landscape-ish pages).
  useLayoutEffect(() => {
    const el = stageRef.current?.parentElement;
    if (!el) return;
    const fit = () => {
      const maxW = el.clientWidth - 32;
      const maxH = el.clientHeight - 32;
      const w = Math.min(maxW, (maxH * view.width) / view.height, 1100);
      setStageWidth(Math.max(240, Math.floor(w)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view.width, view.height]);

  useEffect(() => {
    if (!stageWidth) return;
    let alive = true;
    const abort = new AbortController();
    (async () => {
      const page = await getPage(item.docId, item.pageIndex);
      if (!alive || !canvasRef.current) return;
      try {
        scaleRef.current = await renderToCanvas(page, canvasRef.current, stageWidth, abort.signal);
      } catch {
        return; // cancelled by a newer render
      }
      if (!alive) return;
      setReady(true);
      const content = await page.getTextContent();
      const found: TextRun[] = [];
      content.items.forEach((it) => {
        if (!('str' in it) || !it.str.trim()) return;
        const [a, b, c, d, e, f] = it.transform as number[];
        const angle = (Math.atan2(b, a) * 180) / Math.PI;
        const rot = Math.round(angle / 90) * 90;
        if (Math.abs(angle - rot) > 1) return; // skip slanted text
        const fontSize = Math.hypot(c, d) || it.height;
        const r = (rot + 360) % 360;
        found.push({ key: `${e.toFixed(2)},${f.toFixed(2)}`, str: it.str, x: e, y: f, fontSize, rotate: r, box: textBox(e, f, it.width, fontSize, r) });
      });
      if (alive) setRuns(found);
    })();
    return () => {
      alive = false;
      abort.abort();
    };
  }, [item.docId, item.pageIndex, stageWidth]);

  /* ---------- Geometry in view space ---------- */

  const boxOf = (e: PageEdit): Rect =>
    isImageEdit(e)
      ? rectToView(view.transform, rotatedBox(e.x, e.y, e.w, e.h, e.rotate))
      : rectToView(view.transform, textBox(e.x, e.y, measure(e), e.fontSize, e.rotate, e.text.split('\n').length));
  const runBoxes = useMemo(() => runs.map((r) => ({ key: r.key, box: rectToView(view.transform, r.box) })), [runs, view.transform]);
  const page = { width: view.width, height: view.height };

  /** Everything a selection can align to: other boxes and the original text (except the text it replaces). */
  const alignTargets = (list: PageEdit[], ids: string[]): Rect[] => {
    const sources = new Set(list.filter((e) => ids.includes(e.id) && isTextEdit(e)).map((e) => (e as TextEdit).source));
    return [
      ...list.filter((e) => !ids.includes(e.id)).map(boxOf),
      ...runBoxes.filter((r) => !sources.has(r.key)).map((r) => r.box),
    ];
  };

  const selEdits = edits.filter((e) => selected.includes(e.id));
  const selBoxes = selEdits.map(boxOf);
  const selUnion = selBoxes.length ? unionRect(selBoxes) : null;
  const guides: Guide[] = selUnion ? findGuides(selUnion, alignTargets(edits, selected), page, 0.25) : [];

  /* ---------- Colour sampling ---------- */

  /** Read rendered pixels to guess background and text colour of a text run. */
  const sampleColors = (box: Rect): { bg: string; fg: string } => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return { bg: '#ffffff', fg: '#000000' };
    const s = scaleRef.current;
    const p1 = applyMatrix(view.transform, box.x, box.y);
    const p2 = applyMatrix(view.transform, box.x + box.w, box.y + box.h);
    const x0 = Math.max(0, Math.floor(Math.min(p1[0], p2[0]) * s));
    const y0 = Math.max(0, Math.floor(Math.min(p1[1], p2[1]) * s));
    const x1 = Math.min(canvas.width, Math.ceil(Math.max(p1[0], p2[0]) * s));
    const y1 = Math.min(canvas.height, Math.ceil(Math.max(p1[1], p2[1]) * s));
    if (x1 - x0 < 1 || y1 - y0 < 1) return { bg: '#ffffff', fg: '#000000' };
    const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    // Background = average of the most common (quantised) colour; text = pixel furthest from it.
    const buckets = new Map<number, [number, number, number, number]>();
    for (let i = 0; i < data.length; i += 4) {
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      const b = buckets.get(key) ?? [0, 0, 0, 0];
      b[0]++, (b[1] += data[i]), (b[2] += data[i + 1]), (b[3] += data[i + 2]);
      buckets.set(key, b);
    }
    let top: [number, number, number, number] = [1, 255, 255, 255];
    buckets.forEach((b) => b[0] > top[0] && (top = b));
    const bg = [top[1], top[2], top[3]].map((v) => Math.round(v / top[0]));
    let fg = [0, 0, 0];
    let far = -1;
    for (let i = 0; i < data.length; i += 4) {
      const dist = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
      if (dist > far) ((far = dist), (fg = [data[i], data[i + 1], data[i + 2]]));
    }
    return { bg: toHex(bg[0], bg[1], bg[2]), fg: toHex(fg[0], fg[1], fg[2]) };
  };

  /* ---------- Actions ---------- */

  /** Client (mouse) position → view space (page points, screen orientation). */
  const toView = (clientX: number, clientY: number): [number, number] => {
    const pt = new DOMPoint(clientX, clientY).matrixTransform(svgRef.current!.getScreenCTM()!.inverse());
    return [pt.x, pt.y];
  };

  /** Records an undo step (unless it continues the previous change with the same key) and applies `next`. */
  const commit = (fn: (list: PageEdit[]) => PageEdit[], key: string | null = null) => {
    const prev = editsRef.current;
    const next = fn(prev);
    if (next === prev) return;
    const merge = key !== null && key === lastKey.current;
    lastKey.current = key;
    setHist((h) => ({ past: merge ? h.past : [...h.past, prev].slice(-100), future: [] }));
    editsRef.current = next;
    setEdits(next);
  };

  const keepExisting = (list: PageEdit[]) => setSelected((s) => s.filter((id) => list.some((e) => e.id === id)));

  const undo = () => {
    if (!hist.past.length) return;
    const prev = hist.past[hist.past.length - 1];
    setHist({ past: hist.past.slice(0, -1), future: [editsRef.current, ...hist.future] });
    lastKey.current = null;
    setEdits(prev);
    keepExisting(prev);
  };

  const redo = () => {
    if (!hist.future.length) return;
    const next = hist.future[0];
    setHist({ past: [...hist.past, editsRef.current], future: hist.future.slice(1) });
    lastKey.current = null;
    setEdits(next);
    keepExisting(next);
  };

  /** Changes text boxes only (signatures in `ids` are left alone). */
  const updateText = (ids: string[], patch: Partial<Omit<TextEdit, 'id'>>) =>
    commit(
      (list) => list.map((e) => (ids.includes(e.id) && isTextEdit(e) ? { ...e, ...patch } : e)),
      `text:${Object.keys(patch).join(',')}:${ids.join(',')}`,
    );

  /** Changes one signature. */
  const updateImage = (id: string, patch: Partial<Omit<ImageEdit, 'id' | 'kind'>>, key: string | null) =>
    commit((list) => list.map((e) => (e.id === id && isImageEdit(e) ? { ...e, ...patch } : e)), key);

  /** Moves the selection by (dx, dy) view units; repeated presses of the same key form one undo step. */
  const nudge = (dx: number, dy: number) => {
    const [ux, uy] = viewDeltaToUser(view.transform, dx, dy);
    commit((list) => list.map((e) => (selected.includes(e.id) ? { ...e, x: e.x + ux, y: e.y + uy } : e)), `nudge:${selected.join(',')}`);
  };

  /**
   * Puts a signature on the page centred on (cx, cy) in view space, at its default
   * width (smaller if the page is small), kept inside the page, and selects it.
   */
  const placeMark = (mark: PendingMark, cx: number, cy: number) => {
    const aspect = mark.height / mark.width;
    let w = MARK_WIDTH[mark.kind];
    w = Math.min(w, view.width * 0.4, (view.height * 0.4) / aspect);
    const h = w * aspect;
    const x = Math.min(Math.max(cx - w / 2, 0), Math.max(0, view.width - w));
    const y = Math.min(Math.max(cy - h / 2, 0), Math.max(0, view.height - h));
    const edit: ImageEdit = { id: uid(), kind: 'image', src: mark.src, ...imageFromViewBox(view, { x, y, w, h }) };
    commit((l) => [...l, edit]);
    setSelected([edit.id]);
    setPending(null);
    setMode('select');
  };

  /** A mark chosen from the menu or just created: click to place it, or (keyboard) place it in the middle at once. */
  const chooseMark = (mark: PendingMark, immediately: boolean) => {
    setMenuOpen(false);
    if (immediately) {
      placeMark(mark, view.width / 2, view.height / 2);
      signButton.current?.focus();
      return;
    }
    setPending(mark);
    setSelected([]);
    setMode('sign');
  };

  const onCreated = (image: MarkImage, byKeyboard: boolean) => {
    const kind = creating ?? 'signature';
    setCreating(null);
    try {
      saved.add({ kind, ...image });
      setNotice(null);
    } catch (err) {
      // Still usable on this page, just not remembered.
      setNotice(err instanceof StorageFullError ? `${err.message} Forget an old one to make room.` : null);
    }
    chooseMark({ kind, ...image }, byKeyboard);
  };

  const closeMenu = () => {
    setMenuOpen(false);
    signButton.current?.focus();
  };

  const removeSelected = () => {
    commit((l) => l.filter((x) => !selected.includes(x.id)));
    setSelected([]);
  };

  const selectFromList = (id: string, shift: boolean) =>
    setSelected((s) => (shift ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]));

  const editRun = (run: TextRun, shift: boolean) => {
    const existing = edits.find((e) => isTextEdit(e) && e.source === run.key);
    if (existing) return selectFromList(existing.id, shift);
    const pad = run.fontSize * 0.08;
    const { bg, fg } = sampleColors(run.box);
    const edit: TextEdit = {
      id: uid(),
      source: run.key,
      x: run.x,
      y: run.y,
      fontSize: Math.round(run.fontSize * 10) / 10,
      text: run.str,
      color: fg,
      rotate: run.rotate,
      cover: { x: run.box.x - pad, y: run.box.y - pad, w: run.box.w + pad * 2, h: run.box.h + pad * 2, color: bg },
    };
    commit((l) => [...l, edit]);
    setSelected((s) => (shift ? [...s, edit.id] : [edit.id]));
  };

  const onStageClick = (e: React.MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (mode === 'select') {
      if (!e.shiftKey) setSelected([]);
      return;
    }
    const [vx, vy] = toView(e.clientX, e.clientY);
    if (mode === 'sign') {
      if (pending) placeMark(pending, vx, vy);
      return;
    }
    // Add mode: click position becomes the top-left of the new text (baseline sits one line lower).
    const fontSize = 12;
    const [ux, uy] = userPoint(view, vx, vy + fontSize * 0.95 * unit);
    const edit: TextEdit = { id: uid(), x: ux, y: uy, fontSize, text: 'New text', color: '#000000', rotate: rotation };
    commit((l) => [...l, edit]);
    setSelected([edit.id]);
    setMode('select');
  };

  /* ---------- Dragging ---------- */

  const onBoxPointerDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault(); // no browser text selection while dragging
    suppressClick.current = true;
    try {
      svgRef.current!.setPointerCapture(e.pointerId);
    } catch {
      // pointer already gone; dragging still works while the pointer stays over the page
    }
    let ids = selected;
    let onClick: MoveGesture['onClick'] = null;
    if (e.shiftKey) {
      if (ids.includes(id)) onClick = 'remove';
      else ids = [...ids, id];
    } else if (!ids.includes(id)) ids = [id];
    else if (ids.length > 1) onClick = 'only';
    setSelected(ids);
    gesture.current = { type: 'move', id, start: toView(e.clientX, e.clientY), origEdits: edits, ids, moved: false, onClick };
  };

  const onHandlePointerDown = (e: React.PointerEvent, img: ImageEdit, corner: Corner) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    suppressClick.current = true;
    try {
      svgRef.current!.setPointerCapture(e.pointerId);
    } catch {
      // see onBoxPointerDown
    }
    gesture.current = { type: 'resize', id: img.id, start: toView(e.clientX, e.clientY), corner, origEdits: edits, origBox: boxOf(img), moved: false };
  };

  /** Resizes from the dragged corner with the opposite corner fixed and the aspect ratio kept. */
  const resizeTo = (g: ResizeGesture, px: number, py: number) => {
    const b = g.origBox;
    const left = g.corner === 0 || g.corner === 2;
    const top = g.corner === 0 || g.corner === 1;
    const ax = left ? b.x + b.w : b.x;
    const ay = top ? b.y + b.h : b.y;
    const ratio = b.h / b.w;
    const w = Math.max(MIN_MARK_WIDTH, Math.abs(px - ax), Math.abs(py - ay) / ratio);
    const h = w * ratio;
    const box = { x: left ? ax - w : ax, y: top ? ay - h : ay, w, h };
    setEdits(g.origEdits.map((ed) => (ed.id === g.id && isImageEdit(ed) ? { ...ed, ...imageFromViewBox(view, box) } : ed)));
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const [x, y] = toView(e.clientX, e.clientY);
    if (g.type === 'resize') {
      if (!g.moved) {
        if (Math.hypot(x - g.start[0], y - g.start[1]) < DRAG_THRESHOLD_PX * k) return;
        g.moved = true;
        setDragging(true);
      }
      resizeTo(g, x, y);
      return;
    }
    let dx = x - g.start[0];
    let dy = y - g.start[1];
    if (!g.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX * k) return;
      g.moved = true;
      setDragging(true);
    }
    // Shift locks the move to the dominant axis.
    const lock = e.shiftKey ? (Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y') : null;
    if (lock === 'x') dy = 0;
    if (lock === 'y') dx = 0;

    const moving = g.origEdits.filter((ed) => g.ids.includes(ed.id));
    const base = translate(unionRect(moving.map(boxOf)), dx, dy);
    const targets = snapTargets(alignTargets(g.origEdits, g.ids), page);
    if (lock !== 'y') dx += snapOffset(xLines(base), targets.x, SNAP_PX * k);
    if (lock !== 'x') dy += snapOffset(yLines(base), targets.y, SNAP_PX * k);

    const [ux, uy] = viewDeltaToUser(view.transform, dx, dy);
    setEdits(g.origEdits.map((ed) => (g.ids.includes(ed.id) ? { ...ed, x: ed.x + ux, y: ed.y + uy } : ed)));
  };

  const onPointerUp = () => {
    const g = gesture.current;
    gesture.current = null;
    setDragging(false);
    if (!g) return;
    if (g.moved) {
      // The whole drag (move or resize) is one undo step.
      lastKey.current = null;
      setHist((h) => ({ past: [...h.past, g.origEdits].slice(-100), future: [] }));
      return;
    }
    if (g.type === 'resize') return;
    if (g.onClick === 'remove') setSelected(g.ids.filter((x) => x !== g.id));
    if (g.onClick === 'only') setSelected([g.id]);
  };

  // Ctrl+Z / Ctrl+Y undo and redo, Delete removes the selection, arrows nudge it, Escape
  // closes the Sign menu, then cancels placing, then clears the selection. Never while
  // typing in a field (the browser's own text undo applies) or while the Create
  // signature dialog is open (it handles its own keys).
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (creating || e.isComposing) return;
    if (e.key === 'Escape') {
      if (menuOpen) closeMenu();
      else if (pending) (setPending(null), setMode('select'));
      else if (!isTyping(e.target)) setSelected([]);
      return;
    }
    // Nothing else while a drag is in progress: the drag rebuilds the edits from its start state.
    if (gesture.current || menuOpen || isTyping(e.target)) return;
    // Keyboard alternative to clicking: Enter places a waiting signature in the middle of the page.
    if (e.key === 'Enter' && pending && !(e.target instanceof Element && e.target.closest('button, a, [role="radio"]'))) {
      e.preventDefault();
      placeMark(pending, view.width / 2, view.height / 2);
      return;
    }
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey) (e.preventDefault(), undo());
    else if ((e.ctrlKey || e.metaKey) && (key === 'y' || (key === 'z' && e.shiftKey))) (e.preventDefault(), redo());
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) (e.preventDefault(), removeSelected());
    else if (NUDGE[e.key] && selected.length && !usesArrows(e.target)) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      nudge(NUDGE[e.key][0] * step, NUDGE[e.key][1] * step);
    }
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  /* ---------- Render ---------- */

  const single = selEdits.length === 1 ? selEdits[0] : null;
  const singleText = single && isTextEdit(single) ? single : null;
  const singleImage = single && isImageEdit(single) ? single : null;
  const selTexts = selEdits.filter(isTextEdit);
  const sameSize = selTexts.every((e) => e.fontSize === selTexts[0]?.fontSize);
  const sameColor = selTexts.every((e) => e.color === selTexts[0]?.color);
  const selLabel =
    selTexts.length === selEdits.length
      ? `${selEdits.length} text boxes selected`
      : selTexts.length === 0
        ? `${selEdits.length} signatures selected`
        : `${selEdits.length} items selected`;

  /** Sets a signature's printed width in points, keeping its top-left corner (on screen) and aspect ratio. */
  const setImageWidth = (img: ImageEdit, widthPt: number) => {
    const box = boxOf(img);
    // View units are physical points, so the width in points is the view-box width.
    const w = Math.min(Math.max(MIN_MARK_WIDTH, widthPt), view.width);
    const h = (w * img.h) / img.w;
    updateImage(img.id, imageFromViewBox(view, { x: box.x, y: box.y, w, h }), `width:${img.id}`);
  };

  const dirty = edits !== item.edits || savedName !== item.name;
  const chooseTool = (m: Mode) => {
    setPending(null);
    setMode(m);
  };

  return (
    <div
      className="modal-backdrop editor-backdrop"
      onMouseDown={(e) => {
        // Clicking the empty space around the editor closes it, like Cancel.
        if (e.target !== e.currentTarget) return;
        if (dirty && !window.confirm('Discard the changes on this page?')) return;
        onClose();
      }}
    >
      <div className="editor" role="dialog" aria-modal aria-label={`Edit ${name.trim() || defaultName}`}>
        <header className="editor-head">
          <input
            className="editor-name"
            value={name}
            placeholder={defaultName}
            maxLength={120}
            aria-label="Page name"
            title="Page name"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => !name.trim() && setName(defaultName)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          <div className="editor-group">
            <div className="editor-group" role="radiogroup" aria-label="Tool">
              <button
                role="radio"
                aria-checked={mode === 'select'}
                className={`btn lg pill${mode === 'select' ? ' active' : ''}`}
                onClick={() => chooseTool('select')}
                title="Select and move text and signatures, or click existing text to change it"
              >
                Edit text
              </button>
              <button
                role="radio"
                aria-checked={mode === 'add'}
                className={`btn lg pill${mode === 'add' ? ' active' : ''}`}
                onClick={() => chooseTool('add')}
                title="Click on the page to place a new text box"
              >
                Add text
              </button>
            </div>
            <div className="sign-anchor">
              <button
                ref={signButton}
                data-sign-toggle
                className={`btn lg pill${mode === 'sign' || menuOpen ? ' active' : ''}`}
                aria-haspopup="dialog"
                aria-expanded={menuOpen}
                onPointerEnter={() => void loadSignatureDialog().catch(() => {})}
                onFocus={() => void loadSignatureDialog().catch(() => {})}
                onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
                title="Add your signature or initials"
              >
                <Icon name="sign" size={20} /> Sign
              </button>
              {menuOpen && (
                <SignMenu
                  marks={saved.marks}
                  onPick={(m, byKeyboard) => {
                    setNotice(null);
                    chooseMark({ kind: m.kind, src: m.src, width: m.width, height: m.height }, byKeyboard);
                  }}
                  onRemove={(m) => {
                    saved.remove(m.id);
                    setNotice(null);
                  }}
                  onCreate={(kind) => {
                    setMenuOpen(false);
                    setCreating(kind);
                  }}
                  onClose={() => setMenuOpen(false)}
                />
              )}
            </div>
          </div>
          <div className="editor-divider" aria-hidden />
          <div className="editor-group">
            <button className="btn lg pill icon-only" onClick={undo} disabled={!hist.past.length} title="Undo (Ctrl+Z)" aria-label="Undo">
              <img src={undoIcon} width={24} height={24} alt="" />
            </button>
            <button className="btn lg pill icon-only" onClick={redo} disabled={!hist.future.length} title="Redo (Ctrl+Y)" aria-label="Redo">
              <img src={redoIcon} width={24} height={24} alt="" />
            </button>
          </div>
          <div className="editor-divider" aria-hidden />
          <div className="editor-group">
            <div className="help-tip">
              <button className="btn lg icon-only" aria-label="How to edit" aria-describedby="editor-help">
                <img src={helpIcon} width={24} height={24} alt="" />
              </button>
              <div className="tooltip" role="tooltip" id="editor-help">
                <h3>How to edit</h3>
                <p><strong>Change text:</strong> with <em>Edit text</em> on, click a highlighted piece of text on the page.</p>
                <p><strong>Add text:</strong> choose <em>Add text</em>, then click where the new text should go.</p>
                <p><strong>Sign:</strong> choose <em>Sign</em>, create or pick a signature or initials, then click where it should go. Drag a corner to resize it.</p>
                <p><strong>Select:</strong> click a box. Hold Shift and click to select several.</p>
                <p><strong>Move:</strong> drag a box from anywhere inside it. Hold Shift while dragging to move only horizontally or vertically. Red guides show when boxes line up. A signature, or several selected boxes, can also be moved with the arrow keys (Shift for bigger steps).</p>
                <p><strong>Remove:</strong> select a box and press Delete.</p>
                <p><strong>Rename the page:</strong> type a new name in the field on the left.</p>
              </div>
            </div>
            <button className="btn lg" onClick={onClose}>Cancel</button>
            <button className="btn lg primary" onClick={() => onSave(edits, savedName)}>
              Apply changes
            </button>
          </div>
        </header>

        <div className="editor-viewport">
          <div className={`editor-canvas-wrap mode-${mode}${dragging ? ' is-moving' : ''}`}>
            <div ref={stageRef} className="stage" style={{ width: stageWidth, aspectRatio: `${view.width} / ${view.height}` }}>
              <canvas ref={canvasRef} />
              {!ready && <div className="thumb-loading" />}
              <svg
                ref={svgRef}
                className="stage-svg"
                viewBox={`0 0 ${view.width} ${view.height}`}
                onClick={onStageClick}
                onPointerDown={() => (suppressClick.current = false)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              >
                {/* PDF user space: original text hit areas and the edits themselves. */}
                <g transform={`matrix(${view.transform.join(' ')})`}>
                  {mode === 'select' &&
                    !dragging &&
                    runs.map((r) => (
                      <rect
                        key={r.key}
                        className="run"
                        x={r.box.x}
                        y={r.box.y}
                        width={r.box.w}
                        height={r.box.h}
                        onClick={(e) => {
                          e.stopPropagation();
                          editRun(r, e.shiftKey);
                        }}
                      >
                        <title>Click to edit: {r.str}</title>
                      </rect>
                    ))}
                  <g pointerEvents="none">
                    {edits.map((ed) => (
                      <EditShape key={ed.id} edit={ed} />
                    ))}
                  </g>
                </g>

                {/* View space: grab areas, selection frame and smart guides. */}
                {edits.map((ed) => {
                  const b = boxOf(ed);
                  return (
                    <rect
                      key={ed.id}
                      className="edit-hit"
                      x={b.x}
                      y={b.y}
                      width={b.w}
                      height={b.h}
                      onPointerDown={(e) => onBoxPointerDown(e, ed.id)}
                      onClick={(e) => {
                        e.stopPropagation();
                        suppressClick.current = false;
                      }}
                    />
                  );
                })}

                <g pointerEvents="none">
                  {guides.map((g, i) => (
                    <GuideLine key={i} guide={g} k={k} />
                  ))}
                  {selBoxes.length > 1 &&
                    selBoxes.map((b, i) => (
                      <rect key={i} className="sel-outline" x={b.x} y={b.y} width={b.w} height={b.h} />
                    ))}
                  {selUnion && <SelectionFrame box={selUnion} k={k} />}
                </g>

                {/* Resize handles of a single selected signature, above everything else. */}
                {singleImage && <ResizeHandles box={boxOf(singleImage)} k={k} onPointerDown={(e, c) => onHandlePointerDown(e, singleImage, c)} />}
              </svg>
            </div>
          </div>

          {pending || notice ? (
            <div className="editor-note">
              {pending && (
                <p role="status">
                  Click where the {pending.kind === 'initials' ? 'initials' : 'signature'} should go, or press Enter to put it in the middle. Esc cancels.
                </p>
              )}
              {notice && (
                <p role="alert" className="sig-error">
                  {notice}
                </p>
              )}
            </div>
          ) : (
            ready &&
            !runs.length &&
            !selEdits.length && <p className="editor-note">This page has no selectable text (it may be a scan). You can still add text and signatures.</p>
          )}

          {/* Properties of the selection, floating over the page area. */}
          {singleText ? (
            <aside key={singleText.id} className="editor-props form" aria-label="Selected text">
              <h3>{singleText.cover ? 'Replace text' : 'Text box'}</h3>
              <textarea autoFocus rows={4} value={singleText.text} onChange={(e) => updateText([singleText.id], { text: e.target.value })} />
              <div className="row">
                <label>
                  Size
                  <NumberField min={4} max={144} step={0.5} value={singleText.fontSize} onCommit={(n) => updateText([singleText.id], { fontSize: n })} />
                </label>
                <label>
                  Colour
                  <input type="color" value={singleText.color} onChange={(e) => updateText([singleText.id], { color: e.target.value })} />
                </label>
              </div>
              {singleText.cover && (
                <div className="row">
                  <label className="check">
                    <input type="checkbox" checked onChange={() => updateText([singleText.id], { cover: undefined })} />
                    Hide original text
                  </label>
                  <label>
                    Cover
                    <input type="color" value={singleText.cover.color} onChange={(e) => updateText([singleText.id], { cover: { ...singleText.cover!, color: e.target.value } })} />
                  </label>
                </div>
              )}
              <button className="btn" onClick={removeSelected}>
                <Icon name="trash" /> Remove this change
              </button>
            </aside>
          ) : singleImage ? (
            <aside key={singleImage.id} className="editor-props form" aria-label="Selected signature">
              <h3>Signature</h3>
              <div className="sig-props-preview">
                <img src={singleImage.src} alt="" />
              </div>
              <label>
                Width (pt)
                <NumberField
                  min={MIN_MARK_WIDTH}
                  max={Math.floor(view.width)}
                  step={1}
                  value={Math.round(singleImage.w * unit * 10) / 10}
                  onCommit={(n) => setImageWidth(singleImage, n)}
                />
              </label>
              <p className="muted">Drag it to move, drag a corner to resize. Arrow keys move it too.</p>
              <button className="btn" onClick={removeSelected}>
                <Icon name="trash" /> Remove signature
              </button>
            </aside>
          ) : selEdits.length > 1 ? (
            <aside key={selected.join(',')} className="editor-props form" aria-label="Selection">
              <h3>{selLabel}</h3>
              {selTexts.length > 0 && (
                <div className="row">
                  <label>
                    {selTexts.length < selEdits.length ? 'Text size' : 'Size'}
                    <NumberField
                      min={4}
                      max={144}
                      step={0.5}
                      placeholder="Mixed"
                      value={sameSize ? selTexts[0].fontSize : null}
                      onCommit={(n) => updateText(selected, { fontSize: n })}
                    />
                  </label>
                  <label>
                    {selTexts.length < selEdits.length ? 'Text colour' : 'Colour'}
                    <input type="color" value={sameColor ? selTexts[0].color : '#000000'} onChange={(e) => updateText(selected, { color: e.target.value })} />
                  </label>
                </div>
              )}
              <button className="btn" onClick={removeSelected}>
                <Icon name="trash" /> Remove {selEdits.length} changes
              </button>
            </aside>
          ) : null}
        </div>
      </div>

      {creating && (
        <Suspense fallback={<div className="modal-backdrop" aria-busy />}>
          <SignatureDialog
            kind={creating}
            onDone={onCreated}
            onClose={() => {
              setCreating(null);
              signButton.current?.focus();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

/**
 * Number input that applies a value as soon as it is valid, but lets the user type
 * through out-of-range intermediate values ("1" on the way to "150") and only clamps
 * them when the field is left or Enter is pressed. An empty field restores the value.
 */
function NumberField({
  value,
  min,
  max,
  step,
  placeholder,
  onCommit,
}: {
  value: number | null;
  min: number;
  max: number;
  step: number;
  placeholder?: string;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // A change from elsewhere (dragging a corner, Undo) replaces a half-typed value.
  // Live commits of the draft itself leave it alone.
  const lastValue = useRef(value);
  if (value !== lastValue.current) {
    lastValue.current = value;
    if (draft !== null && parseFloat(draft) !== value) setDraft(null);
  }
  const finish = () => {
    if (draft === null) return;
    const n = parseFloat(draft);
    if (Number.isFinite(n)) onCommit(Math.min(max, Math.max(min, n)));
    setDraft(null);
  };
  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={draft ?? (value === null ? '' : value)}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = parseFloat(e.target.value);
        if (Number.isFinite(n) && n >= min && n <= max) onCommit(n);
      }}
      onBlur={finish}
      onKeyDown={(e) => e.key === 'Enter' && finish()}
    />
  );
}

/** Invisible, generously sized grab areas on the four corners of a box (the visible handles are drawn by SelectionFrame). */
function ResizeHandles({ box, k, onPointerDown }: { box: Rect; k: number; onPointerDown: (e: React.PointerEvent, corner: Corner) => void }) {
  const s = HANDLE_HIT_PX * k;
  const corners: Array<[number, number, string]> = [
    [box.x, box.y, 'nwse-resize'],
    [box.x + box.w, box.y, 'nesw-resize'],
    [box.x, box.y + box.h, 'nesw-resize'],
    [box.x + box.w, box.y + box.h, 'nwse-resize'],
  ];
  return (
    <g>
      {corners.map(([x, y, cursor], i) => (
        <rect
          key={i}
          className="resize-hit"
          x={x - s / 2}
          y={y - s / 2}
          width={s}
          height={s}
          style={{ cursor }}
          onPointerDown={(e) => onPointerDown(e, i as Corner)}
          onClick={(e) => e.stopPropagation()}
        />
      ))}
    </g>
  );
}

/** Selection rectangle with corner handles and a W × H size label, Figma style. */
function SelectionFrame({ box, k }: { box: Rect; k: number }) {
  const hs = 6 * k;
  const label = `${Math.round(box.w)} × ${Math.round(box.h)}`;
  const fs = 11 * k;
  const lw = (label.length * 6.4 + 12) * k;
  const lh = 18 * k;
  const corners: Array<[number, number]> = [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x, box.y + box.h],
    [box.x + box.w, box.y + box.h],
  ];
  return (
    <g className="sel-frame">
      <rect className="sel-box" x={box.x} y={box.y} width={box.w} height={box.h} />
      {corners.map(([x, y], i) => (
        <rect key={i} className="sel-handle" x={x - hs / 2} y={y - hs / 2} width={hs} height={hs} />
      ))}
      <rect className="sel-label" x={box.x + box.w / 2 - lw / 2} y={box.y + box.h + 6 * k} width={lw} height={lh} rx={3 * k} />
      <text className="sel-label-text" x={box.x + box.w / 2} y={box.y + box.h + 6 * k + lh / 2} fontSize={fs} textAnchor="middle" dominantBaseline="central">
        {label}
      </text>
    </g>
  );
}

function GuideLine({ guide, k }: { guide: Guide; k: number }) {
  const s = 3 * k;
  const pt = (along: number): [number, number] => (guide.axis === 'x' ? [guide.pos, along] : [along, guide.pos]);
  const [x1, y1] = pt(guide.from);
  const [x2, y2] = pt(guide.to);
  return (
    <g stroke={GUIDE_COLOR} strokeWidth={1} vectorEffect="non-scaling-stroke">
      <line x1={x1} y1={y1} x2={x2} y2={y2} vectorEffect="non-scaling-stroke" />
      {guide.marks.map((m, i) => {
        const [cx, cy] = pt(m);
        return (
          <g key={i}>
            <line x1={cx - s} y1={cy - s} x2={cx + s} y2={cy + s} vectorEffect="non-scaling-stroke" />
            <line x1={cx - s} y1={cy + s} x2={cx + s} y2={cy - s} vectorEffect="non-scaling-stroke" />
          </g>
        );
      })}
    </g>
  );
}

let measureCtx: CanvasRenderingContext2D | null = null;
/** Approximate width of the longest line (Helvetica metrics ≈ Arial). */
function measure(e: TextEdit) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return e.text.length * e.fontSize * 0.5;
  measureCtx.font = `${e.fontSize}px Helvetica, Arial, sans-serif`;
  return Math.max(...e.text.split('\n').map((l) => measureCtx!.measureText(l).width), e.fontSize);
}
