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
  /** In split view: this side is the one the top-bar actions apply to. */
  active: boolean;
  onActivate: () => void;
  busy: string | null;
  onRename: (name: string) => void;
  onAddFiles: (files: File[]) => void;
  onEditPage: (item: PageItem) => void;
  /** Opens a PDF page's editor with the Sign menu showing. */
  onSignPage: (item: PageItem) => void;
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
      className={`pane${fileOver ? ' file-over' : ''}${p.active ? ' is-active' : ''}`}
      onPointerDownCapture={p.onActivate}
      onFocusCapture={p.onActivate}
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
        {p.active && (
          <span className="pane-active-tag" title="Add PDF, Text page, Remove all and Save PDF in the top bar apply to this document">
            Active
          </span>
        )}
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
              onSign={item.kind === 'pdf' ? () => p.onSignPage(item) : undefined}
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
