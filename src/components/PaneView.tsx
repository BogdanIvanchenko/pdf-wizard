import { useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy } from '@dnd-kit/sortable';
import type { PageItem, Pane, PaneId, SourceDoc } from '../types';
import { PageCard } from './PageCard';
import { Icon } from './Icon';

interface Props {
  pane: Pane;
  docs: Record<string, SourceDoc>;
  thumbWidth: number;
  split: boolean;
  busy: string | null;
  onRename: (name: string) => void;
  onAddFiles: (files: File[]) => void;
  onAddTextPage: () => void;
  onSave: () => void;
  onCompress: () => void;
  onClear: () => void;
  onEditPage: (item: PageItem) => void;
  onDeletePage: (id: string) => void;
  onCopyAcross: (id: string) => void;
}

export function PaneView(p: Props) {
  const { pane, docs } = p;
  const input = useRef<HTMLInputElement>(null);
  const [fileOver, setFileOver] = useState(false);
  const { setNodeRef, isOver } = useDroppable({ id: `pane:${pane.id}` });
  const other: PaneId = pane.id === 'left' ? 'right' : 'left';
  const multipleSources = new Set(pane.pages.map((x) => (x.kind === 'pdf' ? x.docId : 'text'))).size > 1;

  const pickFiles = () => input.current?.click();
  const onFiles = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (files.length) p.onAddFiles(files);
  };

  return (
    <section
      className={`pane${fileOver ? ' file-over' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setFileOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setFileOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setFileOver(false);
        onFiles(e.dataTransfer.files);
      }}
    >
      <header className="pane-head">
        <input
          className="pane-name"
          value={pane.name}
          onChange={(e) => p.onRename(e.target.value)}
          aria-label="File name"
          spellCheck={false}
        />
        <span className="pane-count">{pane.pages.length} {pane.pages.length === 1 ? 'page' : 'pages'}</span>
        <div className="pane-tools">
          <button className="btn" onClick={pickFiles} title="Add PDF files (merge)">
            <Icon name="plus" /> <span>Add PDF</span>
          </button>
          <button className="btn" onClick={p.onAddTextPage} title="Add a new text page">
            <Icon name="text" /> <span>Text page</span>
          </button>
          <button className="btn" onClick={p.onCompress} disabled={!pane.pages.length} title="Compress (coming soon)">
            <Icon name="compress" /> <span>Compress</span>
          </button>
          <button className="btn ghost" onClick={p.onClear} disabled={!pane.pages.length} title="Remove all pages">
            <Icon name="clear" />
          </button>
          <button className="btn primary" onClick={p.onSave} disabled={!pane.pages.length || !!p.busy}>
            <Icon name="download" /> <span>Save PDF</span>
          </button>
        </div>
        <input ref={input} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
      </header>

      {p.busy && <div className="pane-busy">{p.busy}</div>}

      <SortableContext id={pane.id} items={pane.pages.map((x) => x.id)} strategy={rectSortingStrategy}>
        <div ref={setNodeRef} className={`grid${isOver ? ' drop-target' : ''}`} style={{ ['--thumb-w' as string]: `${p.thumbWidth}px` }}>
          {pane.pages.map((item, i) => (
            <PageCard
              key={item.id}
              item={item}
              number={i + 1}
              docs={docs}
              width={p.thumbWidth}
              sourceLabel={multipleSources ? (item.kind === 'pdf' ? docs[item.docId].name : undefined) : undefined}
              onEdit={() => p.onEditPage(item)}
              onDelete={() => p.onDeletePage(item.id)}
              onCopyAcross={p.split ? () => p.onCopyAcross(item.id) : undefined}
              copyDirection={other}
            />
          ))}
          {!pane.pages.length && (
            <button className="empty" onClick={pickFiles}>
              <Icon name="file" size={40} />
              <strong>Drop PDF files here</strong>
              <span>or click to choose. Add several to merge them.</span>
              {p.split && <span className="hint">You can also drag pages here from the other side.</span>}
            </button>
          )}
        </div>
      </SortableContext>
    </section>
  );
}
