import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { TextPageItem } from '../types';
import { PAGE_SIZES } from '../types';
import { Icon } from './Icon';
import { TextPageSvg } from './PagePreview';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal aria-label={title}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

type SizeName = keyof typeof PAGE_SIZES;

export function TextPageDialog({
  initial,
  onSave,
  onClose,
}: {
  initial: TextPageItem;
  onSave: (item: TextPageItem) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial.text);
  const [fontSize, setFontSize] = useState(initial.fontSize);
  const sizeName = (Object.keys(PAGE_SIZES) as SizeName[]).find(
    (k) => Math.abs(PAGE_SIZES[k].width - initial.width) < 1 && Math.abs(PAGE_SIZES[k].height - initial.height) < 1,
  );
  const [size, setSize] = useState<SizeName>(sizeName ?? 'A4');
  const item: TextPageItem = { ...initial, text, fontSize, ...PAGE_SIZES[size] };

  return (
    <Modal title={initial.text ? 'Edit text page' : 'New text page'} onClose={onClose} wide>
      <div className="text-page-dialog">
        <div className="form">
          <textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type the text for this page…"
            rows={16}
          />
          <div className="row">
            <label>
              Font size
              <input type="number" min={6} max={72} value={fontSize} onChange={(e) => setFontSize(Math.max(6, Math.min(72, +e.target.value || 12)))} />
            </label>
            <label>
              Page size
              <select value={size} onChange={(e) => setSize(e.target.value as SizeName)}>
                {Object.keys(PAGE_SIZES).map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted">Long text continues onto extra pages automatically when you save.</p>
          <div className="modal-actions">
            <button className="btn ghost" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={!text.trim()} onClick={() => onSave(item)}>
              {initial.text ? 'Update page' : 'Add page'}
            </button>
          </div>
        </div>
        <div className="text-page-preview page-preview" style={{ aspectRatio: item.width / item.height }}>
          <TextPageSvg item={item} />
        </div>
      </div>
    </Modal>
  );
}

export function CompressDialog({ names, onClose }: { names: string[]; onClose: () => void }) {
  return (
    <Modal title="Compress PDF" onClose={onClose}>
      <div className="compress">
        <div className="soon">Coming soon</div>
        <p>
          Compression for <strong>{names.join(' and ')}</strong> isn’t available yet. It will reduce file size by
          re-compressing images and removing unused data.
        </p>
        <fieldset disabled>
          <legend>Quality</legend>
          <label><input type="radio" name="q" defaultChecked /> Balanced: good quality, smaller file</label>
          <label><input type="radio" name="q" /> Strong: smallest file, lower image quality</label>
          <label><input type="radio" name="q" /> Light: best quality, small savings</label>
        </fieldset>
        <div className="modal-actions">
          <button className="btn primary" onClick={onClose}>OK</button>
        </div>
      </div>
    </Modal>
  );
}
