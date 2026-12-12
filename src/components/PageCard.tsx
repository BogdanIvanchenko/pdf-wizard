import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { PageItem, SourceDoc } from '../types';
import { isImageEdit } from '../types';
import { PagePreview } from './PagePreview';
import { Icon } from './Icon';

interface Props {
  item: PageItem;
  number: number;
  docs: Record<string, SourceDoc>;
  width: number;
  sourceLabel?: string;
  onEdit: () => void;
  /** Only PDF pages can be signed. */
  onSign?: () => void;
  onDelete: () => void;
  onCopyAcross?: () => void;
  copyDirection?: 'left' | 'right';
}

export function PageCard(props: Props) {
  const { item, number, docs, width, sourceLabel, onEdit, onSign, onDelete, onCopyAcross, copyDirection } = props;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const signed = item.kind === 'pdf' && item.edits.some(isImageEdit);
  const edited = item.kind === 'pdf' && item.edits.some((e) => !isImageEdit(e));

  return (
    <div
      ref={setNodeRef}
      className={`page-card${isDragging ? ' is-dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition, width }}
      {...attributes}
      {...listeners}
      onClick={onEdit}
      aria-label={item.kind === 'pdf' && item.name ? `Page ${number}: ${item.name}` : `Page ${number}`}
    >
      <PagePreview item={item} docs={docs} width={width} />
      <div className="page-actions" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn" title={item.kind === 'text' ? 'Edit text page' : 'Edit text on page'} onClick={onEdit}>
          <Icon name="edit" />
        </button>
        {onSign && (
          <button className="icon-btn" title="Sign this page" onClick={onSign}>
            <Icon name="sign" />
          </button>
        )}
        {onCopyAcross && (
          <button className="icon-btn" title={`Copy to the ${copyDirection} document`} onClick={onCopyAcross}>
            <Icon name={copyDirection === 'left' ? 'copyLeft' : 'copyRight'} />
          </button>
        )}
        <button className="icon-btn danger" title="Remove page" onClick={onDelete}>
          <Icon name="trash" />
        </button>
      </div>
      <div className="page-meta">
        <span className="page-num">{number}</span>
        {item.kind === 'text' && <span className="tag">text</span>}
        {edited && <span className="tag accent">edited</span>}
        {signed && <span className="tag accent">signed</span>}
        {item.kind === 'pdf' && item.name ? (
          <span className="page-name" title={sourceLabel ? `${item.name} (${sourceLabel})` : item.name}>{item.name}</span>
        ) : (
          sourceLabel && <span className="page-src" title={sourceLabel}>{sourceLabel}</span>
        )}
      </div>
    </div>
  );
}
