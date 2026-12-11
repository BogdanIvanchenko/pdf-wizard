import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { CollisionDetection, DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import type { PageItem, PaneId, PdfPageItem, TextPageItem, Workspace } from './types';
import { PAGE_SIZES, uid } from './types';
import { findPage, replacePage, setPages, useWorkspace } from './state';
import { PdfLoadError, loadPdf } from './pdf/pdfjs';
import { PaneView } from './components/PaneView';
import { PagePreview } from './components/PagePreview';
import { PageEditor } from './components/PageEditor';
import { CompressDialog, TextPageDialog } from './components/Dialogs';
import { Icon } from './components/Icon';

type Dialog =
  | { kind: 'edit-pdf'; pageId: string; tool?: 'sign' }
  | { kind: 'text-page'; pane: PaneId; item: TextPageItem; isNew: boolean }
  | { kind: 'compress' }
  | null;

interface Toast {
  id: string;
  text: string;
  error?: boolean;
  /** Snack bar button, e.g. Undo. */
  action?: { label: string; run: () => void };
}

/** Page items take priority over the pane background, so dropping onto a card positions correctly. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const pages = hits.filter((h) => !String(h.id).startsWith('pane:'));
  if (pages.length) return pages;
  if (hits.length) {
    // Over a pane but not over a card: snap to the nearest card in that pane, or the pane itself.
    const paneId = String(hits[0].id).slice(5);
    const inPane = args.droppableContainers.filter((c) => c.data.current?.sortable?.containerId === paneId);
    return inPane.length ? closestCenter({ ...args, droppableContainers: inPane }) : hits;
  }
  return closestCenter(args);
};

function overPane(w: Workspace, overId: string): PaneId | null {
  if (overId.startsWith('pane:')) return overId.slice(5) as PaneId;
  return findPage(w, overId)?.pane ?? null;
}

const formatSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function App() {
  const { ws, update, undo, redo, canUndo, canRedo, beginGesture, endGesture } = useWorkspace();
  const [split, setSplit] = useState(false);
  const [thumbWidth, setThumbWidth] = useState(150);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState<Record<PaneId, string | null>>({ left: null, right: null });
  const [toasts, setToasts] = useState<Toast[]>([]);
  // The document the top-bar actions apply to. In split view it's the side the user last clicked.
  const [activePane, setActivePane] = useState<PaneId>('left');
  const fileInput = useRef<HTMLInputElement>(null);

  const dismissToast = useCallback((id: string) => setToasts((l) => l.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (text: string, opts: { error?: boolean; action?: Toast['action'] } = {}) => {
      const t: Toast = { id: uid(), text, ...opts };
      setToasts((l) => [...l, t]);
      setTimeout(() => dismissToast(t.id), opts.error ? 7000 : opts.action ? 6000 : 4000);
    },
    [dismissToast],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Undo / redo shortcuts (not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (dialog || (t instanceof Element && t.closest('input, textarea, select, [contenteditable]'))) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) (e.preventDefault(), undo());
      else if (k === 'y' || (k === 'z' && e.shiftKey)) (e.preventDefault(), redo());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, dialog]);

  /* ---------- Files ---------- */

  const addFiles = async (pane: PaneId, files: File[]) => {
    for (const file of files) {
      setBusy((b) => ({ ...b, [pane]: `Opening ${file.name}…` }));
      try {
        const doc = await loadPdf(file);
        const items: PdfPageItem[] = doc.pages.map((_, i) => ({ id: uid(), kind: 'pdf', docId: doc.id, pageIndex: i, edits: [] }));
        update((w) => {
          const p = w.panes[pane];
          const isDefaultName = !p.pages.length;
          const next = setPages({ ...w, docs: { ...w.docs, [doc.id]: doc } }, pane, (pages) => [...pages, ...items]);
          return isDefaultName ? { ...next, panes: { ...next.panes, [pane]: { ...next.panes[pane], name: doc.name } } } : next;
        });
      } catch (err) {
        toast(err instanceof PdfLoadError ? err.message : `Couldn't open ${file.name}.`, { error: true });
      }
    }
    setBusy((b) => ({ ...b, [pane]: null }));
  };

  const save = async (pane: PaneId) => {
    const p = ws.panes[pane];
    setBusy((b) => ({ ...b, [pane]: 'Building PDF…' }));
    // pdf-lib is loaded only when saving, which keeps the first page load small.
    const { ExportError, downloadPdf, exportPane } = await import('./pdf/export');
    try {
      const bytes = await exportPane(p, ws.docs);
      downloadPdf(bytes, p.name.trim() || 'document');
      toast(`Saved “${p.name}.pdf” (${formatSize(bytes.length)})`);
    } catch (err) {
      console.error(err);
      toast(err instanceof ExportError ? err.message : 'Something went wrong while building the PDF.', { error: true });
    } finally {
      setBusy((b) => ({ ...b, [pane]: null }));
    }
  };

  /* ---------- Page operations ---------- */

  const copyAcross = (pageId: string) =>
    update((w) => {
      const found = findPage(w, pageId);
      if (!found) return w;
      const target: PaneId = found.pane === 'left' ? 'right' : 'left';
      const copy: PageItem = { ...found.item, id: uid() };
      return setPages(w, target, (pages) => [...pages, copy]);
    });

  /** Removes every page of a document; the snack bar's Undo puts exactly those pages back. */
  const clearPane = (pane: PaneId) => {
    const removed = ws.panes[pane].pages;
    if (!removed.length) return;
    update((w) => setPages(w, pane, () => []));
    toast(`Removed ${removed.length} ${removed.length === 1 ? 'page' : 'pages'}`, {
      action: { label: 'Undo', run: () => update((w) => setPages(w, pane, (pages) => [...removed, ...pages])) },
    });
  };

  const deletePage = (pageId: string) =>
    update((w) => {
      const found = findPage(w, pageId);
      return found ? setPages(w, found.pane, (pages) => pages.filter((p) => p.id !== pageId)) : w;
    });

  const newTextPage = (pane: PaneId) => {
    setDialog({ kind: 'text-page', pane, isNew: true, item: { id: uid(), kind: 'text', text: '', fontSize: 12, ...PAGE_SIZES.A4 } });
  };

  /* ---------- Drag & drop ---------- */

  // A drop can land on the dragged card itself and fire a click; that click must not open the page.
  const dragEndedAt = useRef(0);
  const openPage = (pane: PaneId, item: PageItem, tool?: 'sign') => {
    if (Date.now() - dragEndedAt.current < 300) return;
    if (item.kind === 'pdf') setDialog({ kind: 'edit-pdf', pageId: item.id, tool });
    else setDialog({ kind: 'text-page', pane, item, isNew: false });
  };

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    beginGesture();
  };

  // Moving between panes happens while dragging, so the card shows up in the other grid immediately.
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    update((w) => {
      const from = findPage(w, String(active.id));
      const to = overPane(w, String(over.id));
      if (!from || !to || from.pane === to) return w;
      const targetPages = w.panes[to].pages;
      const overIndex = targetPages.findIndex((p) => p.id === over.id);
      const insertAt = overIndex >= 0 ? overIndex : targetPages.length;
      const moved = setPages(w, from.pane, (pages) => pages.filter((p) => p.id !== from.item.id));
      return setPages(moved, to, (pages) => [...pages.slice(0, insertAt), from.item, ...pages.slice(insertAt)]);
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    dragEndedAt.current = Date.now();
    if (over) {
      update((w) => {
        const from = findPage(w, String(active.id));
        const to = findPage(w, String(over.id));
        if (!from || !to || from.pane !== to.pane || from.index === to.index) return w;
        return setPages(w, from.pane, (pages) => arrayMove(pages, from.index, to.index));
      });
    }
    endGesture();
  };

  const activeItem = activeId ? findPage(ws, activeId)?.item : null;
  const editing = dialog?.kind === 'edit-pdf' ? findPage(ws, dialog.pageId) : null;
  const panes: PaneId[] = split ? ['left', 'right'] : ['left'];
  const hiddenRight = !split && ws.panes.right.pages.length;
  // Top-bar document actions work on the active side (always the left one in single view).
  const target: PaneId = split ? activePane : 'left';
  const targetPane = ws.panes[target];
  const onTarget = split ? ` (${targetPane.name})` : '';

  return (
    <div className="app">
      <header className="topbar">
        <div className="top-left">
          <div className="brand">
            <span className="logo" aria-hidden>
              <Icon name="file" size={20} />
            </span>
            PDF Wizard
          </div>
          <div className="top-tools">
            <button className={`btn${split ? ' active' : ''}`} onClick={() => setSplit((s) => !s)} aria-pressed={split}>
              <Icon name="split" /> <span>{split ? 'Single view' : 'Compare PDFs'}</span>
              {hiddenRight ? <span className="badge">{ws.panes.right.pages.length}</span> : null}
            </button>
            <button
              className="btn"
              onClick={() => setDialog({ kind: 'compress' })}
              disabled={!panes.some((id) => ws.panes[id].pages.length)}
              title="Compress (coming soon)"
            >
              <Icon name="compress" /> <span>Compress</span>
            </button>
            <label className="zoom" title="Thumbnail size">
              <span>Size</span>
              <input
                type="range" min={100} max={320} step={10} value={thumbWidth}
                onChange={(e) => setThumbWidth(+e.target.value)}
                style={{ '--fill': (thumbWidth - 100) / (320 - 100) } as CSSProperties}
              />
            </label>
            <button className="icon-btn" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
              <Icon name="undo" />
            </button>
            <button className="icon-btn" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Y)">
              <Icon name="redo" />
            </button>
          </div>
        </div>
        <div className="top-tools doc-tools">
          <button className="btn" onClick={() => fileInput.current?.click()} title={`Add PDF files (merge)${onTarget}`}>
            <Icon name="plus" /> <span>Add PDF</span>
          </button>
          <button className="btn" onClick={() => newTextPage(target)} title={`Add a new text page${onTarget}`}>
            <Icon name="text" /> <span>Text page</span>
          </button>
          <button className="btn icon-only" onClick={() => clearPane(target)} disabled={!targetPane.pages.length} title={`Remove all pages${onTarget}`}>
            <Icon name="clear" />
          </button>
          <button className="btn primary" onClick={() => save(target)} disabled={!targetPane.pages.length || !!busy[target]} title={`Save PDF${onTarget}`}>
            <Icon name="download" /> <span>Save PDF</span>
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []).filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
              if (files.length) addFiles(target, files);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setActiveId(null);
          dragEndedAt.current = Date.now();
          endGesture(true);
        }}
      >
        <main className={`panes${split ? ' split' : ''}`}>
          {panes.map((id) => (
            <PaneView
              key={id}
              pane={ws.panes[id]}
              docs={ws.docs}
              thumbWidth={split ? Math.min(thumbWidth, 240) : thumbWidth}
              split={split}
              active={split && activePane === id}
              onActivate={() => setActivePane(id)}
              busy={busy[id]}
              onRename={(name) => update((w) => ({ ...w, panes: { ...w.panes, [id]: { ...w.panes[id], name } } }))}
              onAddFiles={(files) => {
                setActivePane(id);
                addFiles(id, files);
              }}
              onEditPage={(item) => openPage(id, item)}
              onSignPage={(item) => openPage(id, item, 'sign')}
              onDeletePage={deletePage}
              onCopyAcross={copyAcross}
            />
          ))}
        </main>
        <DragOverlay>
          {activeItem ? (
            <div className="page-card overlay-card" style={{ width: thumbWidth }}>
              <PagePreview item={activeItem} docs={ws.docs} width={thumbWidth} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <footer className="footnote">Your files are processed in this browser and are never uploaded.</footer>

      {editing && editing.item.kind === 'pdf' && (
        <PageEditor
          item={editing.item}
          view={ws.docs[editing.item.docId].pages[editing.item.pageIndex]}
          defaultName={`Page ${editing.index + 1}`}
          initialTool={dialog?.kind === 'edit-pdf' ? dialog.tool : undefined}
          onClose={() => setDialog(null)}
          onSave={(edits, name) => {
            update((w) => replacePage(w, { ...(editing.item as PdfPageItem), edits, name }));
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'text-page' && (
        <TextPageDialog
          initial={dialog.item}
          onClose={() => setDialog(null)}
          onSave={(item) => {
            update((w) => (dialog.isNew ? setPages(w, dialog.pane, (pages) => [...pages, item]) : replacePage(w, item)));
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'compress' && (
        <CompressDialog names={panes.filter((id) => ws.panes[id].pages.length).map((id) => ws.panes[id].name)} onClose={() => setDialog(null)} />
      )}

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.error ? ' error' : ''}${t.action ? ' snack' : ''}`}>
            <span>{t.text}</span>
            {t.action && (
              <button
                className="snack-action"
                onClick={() => {
                  t.action!.run();
                  dismissToast(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
