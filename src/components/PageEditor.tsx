import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PdfPageItem, PageView, Rect, TextEdit } from '../types';
import { uid } from '../types';
import { getPage, renderToCanvas } from '../pdf/pdfjs';
import { applyMatrix, pageRotation, textBox } from '../pdf/geometry';
import { EditShape } from './PagePreview';
import { Icon } from './Icon';

/**
 * Text editing on a PDF page. PDFs don't store editable paragraphs, so an
 * "edit" hides the original text under a rectangle filled with the background
 * colour and writes the new text on top. New text boxes can be placed anywhere.
 */

interface TextRun {
  key: string;
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  rotate: number;
  box: Rect;
}

type Mode = 'select' | 'add';

function toHex(r: number, g: number, b: number) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function PageEditor({
  item,
  view,
  title,
  onSave,
  onClose,
}: {
  item: PdfPageItem;
  view: PageView;
  title: string;
  onSave: (edits: TextEdit[]) => void;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<SVGGElement>(null);
  const scaleRef = useRef(1);
  const [runs, setRuns] = useState<TextRun[]>([]);
  const [edits, setEdits] = useState<TextEdit[]>(item.edits);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('select');
  const [ready, setReady] = useState(false);
  const [stageWidth, setStageWidth] = useState(0);
  const drag = useRef<{ id: string; start: [number, number]; orig: TextEdit } | null>(null);
  // Pointer capture during a drag retargets the following click to the <svg>; ignore that click.
  const suppressClick = useRef(false);
  const rotation = pageRotation(view);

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
      content.items.forEach((it, i) => {
        if (!('str' in it) || !it.str.trim()) return;
        const [a, b, c, d, e, f] = it.transform as number[];
        const angle = (Math.atan2(b, a) * 180) / Math.PI;
        const rot = Math.round(angle / 90) * 90;
        if (Math.abs(angle - rot) > 1) return; // skip slanted text
        const fontSize = Math.hypot(c, d) || it.height;
        const r = (rot + 360) % 360;
        found.push({ key: `r${i}`, str: it.str, x: e, y: f, width: it.width, fontSize, rotate: r, box: textBox(e, f, it.width, fontSize, r) });
      });
      if (alive) setRuns(found);
    })();
    return () => {
      alive = false;
      abort.abort();
    };
  }, [item.docId, item.pageIndex, stageWidth]);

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
      const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      const b = buckets.get(k) ?? [0, 0, 0, 0];
      b[0]++, (b[1] += data[i]), (b[2] += data[i + 1]), (b[3] += data[i + 2]);
      buckets.set(k, b);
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

  /** Client (mouse) position → PDF user space. */
  const toUser = (clientX: number, clientY: number): [number, number] => {
    const g = groupRef.current!;
    const pt = new DOMPoint(clientX, clientY).matrixTransform(g.getScreenCTM()!.inverse());
    return [pt.x, pt.y];
  };

  const update = (id: string, patch: Partial<TextEdit>) => setEdits((list) => list.map((e) => (e.id === id ? { ...e, ...patch } : e)));

  const editRun = (run: TextRun) => {
    const existing = edits.find((e) => e.cover && e.x === run.x && e.y === run.y);
    if (existing) return setSelected(existing.id);
    const pad = run.fontSize * 0.08;
    const { bg, fg } = sampleColors(run.box);
    const edit: TextEdit = {
      id: uid(),
      x: run.x,
      y: run.y,
      fontSize: Math.round(run.fontSize * 10) / 10,
      text: run.str,
      color: fg,
      rotate: run.rotate,
      cover: { x: run.box.x - pad, y: run.box.y - pad, w: run.box.w + pad * 2, h: run.box.h + pad * 2, color: bg },
    };
    setEdits((l) => [...l, edit]);
    setSelected(edit.id);
  };

  const onStageClick = (e: React.MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (mode !== 'add') return setSelected(null);
    const [x, y] = toUser(e.clientX, e.clientY);
    const edit: TextEdit = { id: uid(), x, y, fontSize: 12, text: 'New text', color: '#000000', rotate: rotation };
    setEdits((l) => [...l, edit]);
    setSelected(edit.id);
    setMode('select');
  };

  const sel = edits.find((e) => e.id === selected) ?? null;
  const selBox = sel ? textBox(sel.x, sel.y, measure(sel), sel.fontSize, sel.rotate, sel.text.split('\n').length) : null;

  return (
    <div className="modal-backdrop editor-backdrop">
      <div className="editor" role="dialog" aria-modal aria-label={`Edit ${title}`}>
        <header className="editor-head">
          <h2>{title}</h2>
          <div className="seg" role="radiogroup" aria-label="Tool">
            <button className={mode === 'select' ? 'on' : ''} onClick={() => setMode('select')} title="Click existing text to change it">
              <Icon name="cursor" /> Edit text
            </button>
            <button className={mode === 'add' ? 'on' : ''} onClick={() => setMode('add')} title="Click on the page to place a new text box">
              <Icon name="textAdd" /> Add text box
            </button>
          </div>
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={() => onSave(edits)}>Apply changes</button>
        </header>

        <div className="editor-body">
          <div className={`editor-canvas-wrap mode-${mode}`}>
            <div ref={stageRef} className="stage" style={{ width: stageWidth, aspectRatio: `${view.width} / ${view.height}` }}>
              <canvas ref={canvasRef} />
              {!ready && <div className="thumb-loading" />}
              <svg
                className="stage-svg"
                viewBox={`0 0 ${view.width} ${view.height}`}
                onClick={onStageClick}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (!d) return;
                  const [x, y] = toUser(e.clientX, e.clientY);
                  update(d.id, { x: d.orig.x + x - d.start[0], y: d.orig.y + y - d.start[1] });
                }}
                onPointerUp={() => (drag.current = null)}
              >
                <g ref={groupRef} transform={`matrix(${view.transform.join(' ')})`}>
                  {mode === 'select' &&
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
                          editRun(r);
                        }}
                      >
                        <title>Click to edit: {r.str}</title>
                      </rect>
                    ))}
                  {edits.map((ed) => (
                    <EditShape
                      key={ed.id}
                      edit={ed}
                      className="edit-text"
                      onClick={(e) => {
                        e.stopPropagation();
                        suppressClick.current = false;
                        setSelected(ed.id);
                      }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        suppressClick.current = true;
                        (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
                        setSelected(ed.id);
                        drag.current = { id: ed.id, start: toUser(e.clientX, e.clientY), orig: ed };
                      }}
                    />
                  ))}
                  {selBox && <rect className="sel-box" x={selBox.x - 2} y={selBox.y - 2} width={selBox.w + 4} height={selBox.h + 4} />}
                </g>
              </svg>
            </div>
          </div>

          <aside className="editor-side">
            {sel ? (
              <div className="form">
                <h3>{sel.cover ? 'Replace text' : 'Text box'}</h3>
                <textarea autoFocus rows={4} value={sel.text} onChange={(e) => update(sel.id, { text: e.target.value })} />
                <div className="row">
                  <label>
                    Size
                    <input type="number" min={4} max={144} step={0.5} value={sel.fontSize} onChange={(e) => update(sel.id, { fontSize: Math.max(4, +e.target.value || 12) })} />
                  </label>
                  <label>
                    Colour
                    <input type="color" value={sel.color} onChange={(e) => update(sel.id, { color: e.target.value })} />
                  </label>
                </div>
                {sel.cover && (
                  <div className="row">
                    <label className="check">
                      <input type="checkbox" checked onChange={() => update(sel.id, { cover: undefined })} />
                      Hide original text
                    </label>
                    <label>
                      Cover
                      <input type="color" value={sel.cover.color} onChange={(e) => update(sel.id, { cover: { ...sel.cover!, color: e.target.value } })} />
                    </label>
                  </div>
                )}
                <p className="muted">Drag the text on the page to move it.</p>
                <button className="btn danger" onClick={() => (setEdits((l) => l.filter((x) => x.id !== sel.id)), setSelected(null))}>
                  <Icon name="trash" /> Remove this change
                </button>
              </div>
            ) : (
              <div className="help">
                <h3>How to edit</h3>
                <p><strong>Edit text:</strong> hover the page and click a highlighted piece of text to replace it.</p>
                <p><strong>Add text box:</strong> choose the tool, then click where the new text should go.</p>
                {ready && !runs.length && (
                  <p className="note">This page has no selectable text (it may be a scan). You can still add text boxes.</p>
                )}
              </div>
            )}
            {edits.length > 0 && (
              <div className="edit-list">
                <h3>Changes on this page ({edits.length})</h3>
                <ul>
                  {edits.map((e) => (
                    <li key={e.id}>
                      <button className={e.id === selected ? 'on' : ''} onClick={() => setSelected(e.id)}>
                        {e.text.trim() || '(empty)'}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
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
