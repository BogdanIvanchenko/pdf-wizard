/**
 * Create a signature or initials by typing, drawing or uploading an image.
 * Loaded on demand (React.lazy) together with its handwriting fonts, which are
 * bundled with the app so nothing is fetched from a third party.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import '@fontsource/dancing-script/400.css';
import '@fontsource/great-vibes/400.css';
import '@fontsource/caveat/400.css';
import '@fontsource/homemade-apple/400.css';
import { Modal } from './Dialogs';
import type { MarkKind } from '../signatures/store';
import type { MarkImage } from '../signatures/raster';
import type { BackgroundSkip } from '../signatures/raster';
import { UploadTooLargeError, fileToCanvas, removeBackground, renderTyped, trimToPng } from '../signatures/raster';

type Tab = 'type' | 'draw' | 'upload';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'type', label: 'Type' },
  { id: 'draw', label: 'Draw' },
  { id: 'upload', label: 'Upload' },
];

const INKS = [
  { name: 'Black', value: '#000000' },
  { name: 'Blue', value: '#1f3d99' },
];

// Character ranges each bundled font covers (from the @fontsource subsets).
const LATIN = '\\u0000-\\u024F\\u1E00-\\u1EFF\\u2000-\\u206F\\u20AC';
const CYRILLIC = '\\u0400-\\u052F';
const covers = (ranges: string) => new RegExp(`^[${ranges}]*$`);
const FONTS = [
  { family: 'Dancing Script', supports: covers(LATIN) },
  { family: 'Great Vibes', supports: covers(LATIN + CYRILLIC) },
  { family: 'Caveat', supports: covers('\\u0000-\\u024F\\u2000-\\u206F\\u20AC' + CYRILLIC) },
  { family: 'Homemade Apple', supports: covers('\\u0000-\\u00FF\\u0152\\u0153\\u2000-\\u206F\\u20AC') },
];

export default function SignatureDialog({
  kind,
  onDone,
  onClose,
}: {
  kind: MarkKind;
  /** `byKeyboard`: submitted with Enter/Space, so the editor places it without waiting for a click. */
  onDone: (image: MarkImage, byKeyboard: boolean) => void;
  onClose: () => void;
}) {
  const noun = kind === 'initials' ? 'initials' : 'signature';
  const [tab, setTab] = useState<Tab>('type');
  const [ink, setInk] = useState(INKS[0].value);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  // Type
  const [name, setName] = useState('');
  const fonts = FONTS.filter((f) => f.supports.test(name.trim()));
  const [family, setFamily] = useState(FONTS[0].family);
  const font = fonts.find((f) => f.family === family) ?? fonts[0];

  // Draw
  const pad = useRef<DrawPadHandle>(null);
  const [drawn, setDrawn] = useState(false);

  // Upload
  const [upload, setUpload] = useState<{ original: HTMLCanvasElement; name: string } | null>(null);
  const [removeBg, setRemoveBg] = useState(true);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [bgSkipped, setBgSkipped] = useState<BackgroundSkip | null>(null);
  const processed = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setBgSkipped(null);
    if (!upload) return void setUploadPreview(null);
    let c = upload.original;
    if (removeBg) {
      const r = removeBackground(upload.original);
      c = r.canvas;
      setBgSkipped(r.skipped ?? null);
    }
    processed.current = c;
    setUploadPreview(c.toDataURL('image/png'));
  }, [upload, removeBg]);

  const ready = tab === 'type' ? !!name.trim() && !!font : tab === 'draw' ? drawn : !!upload;
  // Anything the user would lose by closing the dialog.
  const dirty = !!name.trim() || drawn || !!upload;

  const save = async (byKeyboard: boolean) => {
    setError(null);
    setWorking(true);
    try {
      let canvas: HTMLCanvasElement | null = null;
      if (tab === 'type' && font) {
        const text = name.trim();
        await document.fonts.load(`140px "${font.family}"`, text);
        canvas = renderTyped(text, font.family, ink);
      } else if (tab === 'draw') {
        canvas = pad.current?.canvas() ?? null;
      } else {
        canvas = processed.current;
      }
      const image = canvas && trimToPng(canvas);
      if (!image) {
        setError(
          tab !== 'upload'
            ? `Add your ${noun} first.`
            : removeBg && !bgSkipped
              ? 'No signature was found in this image. Try turning off “Remove background”.'
              : 'This image looks empty.',
        );
        return;
      }
      onDone(image, byKeyboard);
    } catch (err) {
      console.error(err);
      setError(`Couldn't create the ${noun}. Please try again.`);
    } finally {
      setWorking(false);
    }
  };

  const onTabKey = (e: ReactKeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length];
    setTab(t.id);
    document.getElementById(`sig-tab-${t.id}`)?.focus();
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setUpload({ original: await fileToCanvas(file), name: file.name });
    } catch (err) {
      setUpload(null);
      setError(
        err instanceof UploadTooLargeError
          ? err.message
          : 'This image can’t be opened. Use a PNG or JPEG file (iPhone HEIC photos aren’t supported).',
      );
    }
  };

  return (
    <Modal
      title={kind === 'initials' ? 'Create initials' : 'Create signature'}
      onClose={onClose}
      confirmClose={dirty ? `Discard this ${noun}?` : undefined}
    >
      <div className="sig-dialog form">
        <div className="sig-tabs" role="tablist" aria-label={`How to create your ${noun}`} onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`sig-tab-${t.id}`}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`sig-panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              className={`sig-tab${tab === t.id ? ' active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* All panels stay mounted (hidden when not shown) so a drawing survives switching tabs. */}
        <div role="tabpanel" id="sig-panel-type" aria-labelledby="sig-tab-type" className="sig-panel" hidden={tab !== 'type'}>
          {tab === 'type' && (
            <>
              <label>
                {kind === 'initials' ? 'Your initials' : 'Your name'}
                <input
                  className="sig-name"
                  type="text"
                  autoFocus
                  value={name}
                  maxLength={kind === 'initials' ? 6 : 60}
                  placeholder={kind === 'initials' ? 'e.g. JS' : 'e.g. Jane Smith'}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    // Consume Enter: saving moves focus to the editor's Sign button, which the
                    // key's follow-up keypress would otherwise "click", reopening the menu.
                    e.preventDefault();
                    if (ready && !working) save(true);
                  }}
                />
              </label>
              {fonts.length ? (
                <div className="sig-fonts" role="radiogroup" aria-label="Handwriting style">
                  {fonts.map((f) => (
                    <label key={f.family} className={`sig-font${font?.family === f.family ? ' active' : ''}`}>
                      <input type="radio" name="sig-font" aria-label={f.family} checked={font?.family === f.family} onChange={() => setFamily(f.family)} />
                      <span style={{ fontFamily: `"${f.family}", cursive`, color: ink }} aria-hidden>
                        {name.trim() || (kind === 'initials' ? 'JS' : 'Your name')}
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="sig-error">These handwriting styles don’t include some letters you typed. Draw or upload your {noun} instead.</p>
              )}
            </>
          )}
        </div>

        <div role="tabpanel" id="sig-panel-draw" aria-labelledby="sig-tab-draw" className="sig-panel" hidden={tab !== 'draw'}>
          <DrawPad ref={pad} ink={ink} label={`Draw your ${noun} here`} onChange={setDrawn} />
          <div className="sig-row">
            <p className="muted">Draw with a mouse, trackpad, pen or finger. Prefer the keyboard? Use Type.</p>
            <button className="btn" disabled={!drawn} onClick={() => pad.current?.clear()}>
              Clear
            </button>
          </div>
        </div>

        <div role="tabpanel" id="sig-panel-upload" aria-labelledby="sig-tab-upload" className="sig-panel" hidden={tab !== 'upload'}>
          <label className="sig-drop">
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => pickFile(e.target.files?.[0])} />
            <span>{upload ? `${upload.name} · choose another` : `Choose a photo or scan of your ${noun} (PNG or JPEG)`}</span>
          </label>
          {uploadPreview && (
            <div className="sig-preview">
              <img src={uploadPreview} alt={`Uploaded ${noun}`} />
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={removeBg} onChange={(e) => setRemoveBg(e.target.checked)} />
            Remove background
          </label>
          {bgSkipped === 'transparent' && <p className="muted">This image already has a transparent background, so it’s used as it is.</p>}
          {bgSkipped === 'dark' && <p className="sig-error">The background is too dark to remove. Photograph the signature on white paper.</p>}
          <p className="muted">Sign in dark ink on plain white paper and photograph it in even light, without shadows.</p>
        </div>

        {tab !== 'upload' && (
          <div className="sig-inks" role="radiogroup" aria-label="Ink colour">
            <span className="muted">Ink</span>
            {INKS.map((c) => (
              <label key={c.value} className={`sig-ink${ink === c.value ? ' active' : ''}`} title={c.name}>
                <input type="radio" name="sig-ink" checked={ink === c.value} onChange={() => setInk(c.value)} aria-label={c.name} />
                <span style={{ background: c.value }} />
              </label>
            ))}
          </div>
        )}

        {error && (
          <p className="sig-error" role="alert">
            {error}
          </p>
        )}
        <p className="muted">It’s kept in this browser so you can reuse it. It is never uploaded.</p>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          {/* A click from the keyboard (Enter/Space) has detail 0. */}
          <button className="btn primary" disabled={!ready || working} onClick={(e) => save(e.detail === 0)}>
            Use {noun}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- Drawing pad ---------- */

interface DrawPadHandle {
  canvas: () => HTMLCanvasElement | null;
  clear: () => void;
}

type Stroke = Array<[number, number]>;

function DrawPad({
  ref,
  ink,
  label,
  onChange,
}: {
  ref: React.Ref<DrawPadHandle>;
  ink: string;
  label: string;
  onChange: (hasInk: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  // redraw() also runs from the resize observer set up once on mount, so it reads the ink from a ref.
  const inkRef = useRef(ink);
  inkRef.current = ink;

  const ctx = () => canvasRef.current?.getContext('2d') ?? null;

  /** Smooth curve through the points: quadratic segments between midpoints. */
  const paint = (c: CanvasRenderingContext2D, s: Stroke) => {
    if (!s.length) return;
    c.beginPath();
    c.moveTo(s[0][0], s[0][1]);
    if (s.length === 1) c.lineTo(s[0][0] + 0.1, s[0][1]);
    for (let i = 1; i < s.length - 1; i++) {
      const mx = (s[i][0] + s[i + 1][0]) / 2;
      const my = (s[i][1] + s[i + 1][1]) / 2;
      c.quadraticCurveTo(s[i][0], s[i][1], mx, my);
    }
    if (s.length > 1) c.lineTo(s[s.length - 1][0], s[s.length - 1][1]);
    c.stroke();
  };

  const redraw = () => {
    const canvas = canvasRef.current;
    const c = ctx();
    if (!canvas || !c) return;
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.strokeStyle = inkRef.current;
    c.lineWidth = 3 * (window.devicePixelRatio || 1);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    strokes.current.forEach((s) => paint(c, s));
    if (drawing.current) paint(c, drawing.current);
  };

  // Size the bitmap to the element (sharp on high-DPI screens). Strokes are kept in
  // bitmap pixels, so they are scaled (keeping proportions) when the pad's size changes.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      if (!w || !h || (w === canvas.width && h === canvas.height)) return;
      // Uniform scale, so a drawing keeps its proportions when only the pad's width changes.
      const k = Math.min(w / canvas.width, h / canvas.height);
      strokes.current = strokes.current.map((s) => s.map(([x, y]) => [x * k, y * k]));
      canvas.width = w;
      canvas.height = h;
      redraw();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  useEffect(redraw, [ink]);

  useImperativeHandle(ref, () => ({
    canvas: () => canvasRef.current,
    clear: () => {
      strokes.current = [];
      drawing.current = null;
      redraw();
      onChange(false);
    },
  }));

  const point = (e: { clientX: number; clientY: number }): [number, number] => {
    const canvas = canvasRef.current!;
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * canvas.width) / r.width, ((e.clientY - r.top) * canvas.height) / r.height];
  };

  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = [point(e)];
    redraw();
  };

  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) drawing.current.push(point(ev));
    redraw();
  };

  const onUp = () => {
    if (!drawing.current) return;
    strokes.current.push(drawing.current);
    drawing.current = null;
    redraw();
    onChange(true);
  };

  return (
    <div className="sig-pad">
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      />
      <div className="sig-pad-line" aria-hidden />
    </div>
  );
}
