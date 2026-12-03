import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PdfPageItem, PageView, Rect, TextEdit } from '../types';
import { uid } from '../types';
import { getPage, renderToCanvas } from '../pdf/pdfjs';
import { applyMatrix, pageRotation, rectToView, textBox, viewDeltaToUser } from '../pdf/geometry';
import { findGuides, snapOffset, snapTargets, translate, unionRect, xLines, yLines } from '../pdf/guides';
import type { Guide } from '../pdf/guides';
import { EditShape } from './PagePreview';
import { Icon } from './Icon';
import undoIcon from '../assets/editor/arrow-u-up-left.svg';
import redoIcon from '../assets/editor/arrow-u-up-right.svg';
import helpIcon from '../assets/editor/question-mark.svg';

/**
 * Text editing on a PDF page. PDFs don't store editable paragraphs, so an
 * "edit" hides the original text under a rectangle filled with the background
 * colour and writes the new text on top. New text boxes can be placed anywhere.
 *
 * Interaction works like Figma: click selects, Shift+click adds/removes from the
 * selection, drag anywhere on a box moves the whole selection with smart-guide
 * snapping, and holding Shift while dragging locks the move to one axis.
 * Selection, guides and hit areas are drawn in view space (screen orientation);
 * the text itself is drawn in PDF user space.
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

type Mode = 'select' | 'add';

interface Gesture {
  id: string;
  start: [number, number];
  origEdits: TextEdit[];
  ids: string[];
  moved: boolean;
  /** What a plain click (no drag) does on pointer-up. */
  onClick: 'remove' | 'only' | null;
}

const DRAG_THRESHOLD_PX = 3;
const SNAP_PX = 6;
const GUIDE_COLOR = '#f24822';

function toHex(r: number, g: number, b: number) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

const isTyping = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable]');

export function PageEditor({
  item,
  view,
  defaultName,
  onSave,
  onClose,
}: {
  item: PdfPageItem;
  view: PageView;
  /** "Page N", shown when the page has no name of its own. */
  defaultName: string;
  onSave: (edits: TextEdit[], name: string | undefined) => void;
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
  const [edits, setEdits] = useState<TextEdit[]>(item.edits);
  // Undo history of this editing session. Consecutive changes with the same key
  // (typing in one box, dragging a colour picker) collapse into one step.
  const [hist, setHist] = useState<{ past: TextEdit[][]; future: TextEdit[][] }>({ past: [], future: [] });
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const lastKey = useRef<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('select');
  const [ready, setReady] = useState(false);
  const [stageWidth, setStageWidth] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  // Pointer capture retargets the click after a drag to the <svg>; that click must not clear the selection.
  const suppressClick = useRef(false);
  const rotation = pageRotation(view);
  /** Page points per CSS pixel, to keep handles and labels a constant on-screen size. */
  const k = stageWidth ? view.width / stageWidth : 1;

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

  const boxOf = (e: TextEdit): Rect =>
    rectToView(view.transform, textBox(e.x, e.y, measure(e), e.fontSize, e.rotate, e.text.split('\n').length));
  const runBoxes = useMemo(() => runs.map((r) => ({ key: r.key, box: rectToView(view.transform, r.box) })), [runs, view.transform]);
  const page = { width: view.width, height: view.height };

  /** Everything a selection can align to: other boxes and the original text (except the text it replaces). */
  const alignTargets = (list: TextEdit[], ids: string[]): Rect[] => {
    const sources = new Set(list.filter((e) => ids.includes(e.id)).map((e) => e.source));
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
  const commit = (fn: (list: TextEdit[]) => TextEdit[], key: string | null = null) => {
    const prev = editsRef.current;
    const next = fn(prev);
    if (next === prev) return;
    const merge = key !== null && key === lastKey.current;
    lastKey.current = key;
    setHist((h) => ({ past: merge ? h.past : [...h.past, prev].slice(-100), future: [] }));
    editsRef.current = next;
    setEdits(next);
  };

  const keepExisting = (list: TextEdit[]) => setSelected((s) => s.filter((id) => list.some((e) => e.id === id)));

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

  const update = (ids: string[], patch: Partial<TextEdit>) =>
    commit(
      (list) => list.map((e) => (ids.includes(e.id) ? { ...e, ...patch } : e)),
      `${Object.keys(patch).join(',')}:${ids.join(',')}`,
    );

  const removeSelected = () => {
    commit((l) => l.filter((x) => !selected.includes(x.id)));
    setSelected([]);
  };

  const selectFromList = (id: string, shift: boolean) =>
    setSelected((s) => (shift ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]));

  const editRun = (run: TextRun, shift: boolean) => {
    const existing = edits.find((e) => e.source === run.key);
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
    // Add mode: click position becomes the top-left of the new text (baseline sits one line lower).
    const [vx, vy] = toView(e.clientX, e.clientY);
    const fontSize = 12;
    const [ux, uy] = userPoint(view, vx, vy + fontSize * 0.95);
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
    let onClick: Gesture['onClick'] = null;
    if (e.shiftKey) {
      if (ids.includes(id)) onClick = 'remove';
      else ids = [...ids, id];
    } else if (!ids.includes(id)) ids = [id];
    else if (ids.length > 1) onClick = 'only';
    setSelected(ids);
    gesture.current = { id, start: toView(e.clientX, e.clientY), origEdits: edits, ids, moved: false, onClick };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const [x, y] = toView(e.clientX, e.clientY);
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
      // The whole drag is one undo step.
      lastKey.current = null;
      setHist((h) => ({ past: [...h.past, g.origEdits].slice(-100), future: [] }));
      return;
    }
    if (g.onClick === 'remove') setSelected(g.ids.filter((x) => x !== g.id));
    if (g.onClick === 'only') setSelected([g.id]);
  };

  // Ctrl+Z / Ctrl+Y undo and redo, Delete removes the selection, Escape clears it.
  // Never while typing in a field, where the browser's own text undo applies.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (isTyping(e.target)) return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey) (e.preventDefault(), undo());
    else if ((e.ctrlKey || e.metaKey) && (key === 'y' || (key === 'z' && e.shiftKey))) (e.preventDefault(), redo());
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) (e.preventDefault(), removeSelected());
    else if (e.key === 'Escape') setSelected([]);
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  /* ---------- Render ---------- */

  const single = selEdits.length === 1 ? selEdits[0] : null;
  const sameSize = selEdits.every((e) => e.fontSize === selEdits[0]?.fontSize);
  const sameColor = selEdits.every((e) => e.color === selEdits[0]?.color);

  const dirty = edits !== item.edits || savedName !== item.name;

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
          <div className="editor-group" role="radiogroup" aria-label="Tool">
            <button
              role="radio"
              aria-checked={mode === 'select'}
              className={`btn lg pill${mode === 'select' ? ' active' : ''}`}
              onClick={() => setMode('select')}
              title="Select and move text, or click existing text to change it"
            >
              Edit text
            </button>
            <button
              role="radio"
              aria-checked={mode === 'add'}
              className={`btn lg pill${mode === 'add' ? ' active' : ''}`}
              onClick={() => setMode('add')}
              title="Click on the page to place a new text box"
            >
              Add text
            </button>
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
                <p><strong>Select:</strong> click a box. Hold Shift and click to select several.</p>
                <p><strong>Move:</strong> drag a box from anywhere inside it. Hold Shift to move only horizontally or vertically. Red guides show when boxes line up.</p>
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
              </svg>
            </div>
          </div>

          {ready && !runs.length && !selEdits.length && (
            <p className="editor-note">This page has no selectable text (it may be a scan). You can still add text.</p>
          )}

          {/* Properties of the selected text, floating over the page area. */}
          {single ? (
            <aside className="editor-props form" aria-label="Selected text">
              <h3>{single.cover ? 'Replace text' : 'Text box'}</h3>
              <textarea autoFocus rows={4} value={single.text} onChange={(e) => update([single.id], { text: e.target.value })} />
              <div className="row">
                <label>
                  Size
                  <input type="number" min={4} max={144} step={0.5} value={single.fontSize} onChange={(e) => update([single.id], { fontSize: Math.max(4, +e.target.value || 12) })} />
                </label>
                <label>
                  Colour
                  <input type="color" value={single.color} onChange={(e) => update([single.id], { color: e.target.value })} />
                </label>
              </div>
              {single.cover && (
                <div className="row">
                  <label className="check">
                    <input type="checkbox" checked onChange={() => update([single.id], { cover: undefined })} />
                    Hide original text
                  </label>
                  <label>
                    Cover
                    <input type="color" value={single.cover.color} onChange={(e) => update([single.id], { cover: { ...single.cover!, color: e.target.value } })} />
                  </label>
                </div>
              )}
              <button className="btn" onClick={removeSelected}>
                <Icon name="trash" /> Remove this change
              </button>
            </aside>
          ) : selEdits.length > 1 ? (
            <aside className="editor-props form" aria-label="Selected text">
              <h3>{selEdits.length} text boxes selected</h3>
              <div className="row">
                <label>
                  Size
                  <input
                    type="number"
                    min={4}
                    max={144}
                    step={0.5}
                    placeholder="Mixed"
                    value={sameSize ? selEdits[0].fontSize : ''}
                    onChange={(e) => +e.target.value && update(selected, { fontSize: Math.max(4, +e.target.value) })}
                  />
                </label>
                <label>
                  Colour
                  <input type="color" value={sameColor ? selEdits[0].color : '#000000'} onChange={(e) => update(selected, { color: e.target.value })} />
                </label>
              </div>
              <button className="btn" onClick={removeSelected}>
                <Icon name="trash" /> Remove {selEdits.length} changes
              </button>
            </aside>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** View-space point → PDF user space. */
function userPoint(view: PageView, vx: number, vy: number): [number, number] {
  const [, , , , e, f] = view.transform;
  return viewDeltaToUser(view.transform, vx - e, vy - f);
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
