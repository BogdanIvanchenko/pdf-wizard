import { useEffect, useRef, useState } from 'react';
import type { PageEdit, PageItem, PageView, SourceDoc, TextPageItem } from '../types';
import { isImageEdit } from '../types';
import { getThumbnail } from '../pdf/pdfjs';
import { LINE_HEIGHT, TEXT_PAGE_MARGIN } from '../pdf/geometry';

/** SVG layer that shows edits (text and signatures) on top of a rendered page, in PDF user space. */
export function EditsOverlay({ view, edits, className }: { view: PageView; edits: PageEdit[]; className?: string }) {
  if (!edits.length) return null;
  return (
    <svg className={className ?? 'overlay'} viewBox={`0 0 ${view.width} ${view.height}`} aria-hidden>
      <g transform={`matrix(${view.transform.join(' ')})`}>
        {edits.map((e) => (
          <EditShape key={e.id} edit={e} />
        ))}
      </g>
    </svg>
  );
}

export function EditShape({ edit }: { edit: PageEdit }) {
  if (isImageEdit(edit)) {
    // Same transform pdf-lib's drawImage uses: rotate about the bottom-left corner, image rows top-down.
    return (
      <image
        href={edit.src}
        y={-edit.h}
        width={edit.w}
        height={edit.h}
        preserveAspectRatio="none"
        transform={`translate(${edit.x} ${edit.y}) rotate(${edit.rotate}) scale(1 -1)`}
      />
    );
  }
  const c = edit.cover;
  return (
    <>
      {c && <rect x={c.x} y={c.y} width={c.w} height={c.h} fill={c.color} />}
      <text
        transform={`translate(${edit.x} ${edit.y}) rotate(${edit.rotate}) scale(1 -1)`}
        fontSize={edit.fontSize}
        fill={edit.color}
        fontFamily="Helvetica, Arial, 'DejaVu Sans', sans-serif"
        style={{ whiteSpace: 'pre' }}
      >
        {edit.text.split('\n').map((line, i) => (
          <tspan key={i} x={0} dy={i === 0 ? 0 : edit.fontSize * LINE_HEIGHT}>
            {line || ' '}
          </tspan>
        ))}
      </text>
    </>
  );
}

function PdfThumb({ doc, pageIndex, width }: { doc: SourceDoc; pageIndex: number; width: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), {
      rootMargin: '400px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    getThumbnail(doc.id, pageIndex, width)
      .then((url) => alive && setSrc(url))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [visible, doc.id, pageIndex, width]);

  return <div ref={ref}>{src ? <img src={src} alt="" draggable={false} /> : <div className="thumb-loading" />}</div>;
}

export function TextPageSvg({ item }: { item: TextPageItem }) {
  const m = TEXT_PAGE_MARGIN;
  return (
    <svg viewBox={`0 0 ${item.width} ${item.height}`} className="text-page-svg" aria-hidden>
      <rect width={item.width} height={item.height} fill="#fff" />
      <foreignObject x={m} y={m} width={item.width - 2 * m} height={item.height - 2 * m}>
        <div
          style={{
            fontFamily: "Helvetica, Arial, 'DejaVu Sans', sans-serif",
            fontSize: item.fontSize,
            lineHeight: LINE_HEIGHT,
            color: '#1a1a1f',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'break-word',
          }}
        >
          {item.text}
        </div>
      </foreignObject>
    </svg>
  );
}

export function pageAspect(item: PageItem, docs: Record<string, SourceDoc>) {
  if (item.kind === 'text') return item.width / item.height;
  const v = docs[item.docId].pages[item.pageIndex];
  return v.width / v.height;
}

export function PagePreview({ item, docs, width }: { item: PageItem; docs: Record<string, SourceDoc>; width: number }) {
  return (
    <div className="page-preview" style={{ aspectRatio: pageAspect(item, docs) }}>
      {item.kind === 'text' ? (
        <TextPageSvg item={item} />
      ) : (
        <>
          <PdfThumb doc={docs[item.docId]} pageIndex={item.pageIndex} width={width} />
          <EditsOverlay view={docs[item.docId].pages[item.pageIndex]} edits={item.edits} />
        </>
      )}
    </div>
  );
}
