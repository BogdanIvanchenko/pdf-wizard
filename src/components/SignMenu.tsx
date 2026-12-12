import { useEffect, useRef } from 'react';
import type { MarkKind, SavedMark } from '../signatures/store';
import { Icon } from './Icon';

/**
 * Popover under the editor's Sign button: saved signatures and initials to
 * place, a way to forget them, and buttons to create new ones.
 */
export function SignMenu({
  marks,
  onPick,
  onRemove,
  onCreate,
  onClose,
}: {
  marks: SavedMark[];
  /** `byKeyboard` is true when the mark was chosen with Enter/Space rather than a click. */
  onPick: (mark: SavedMark, byKeyboard: boolean) => void;
  onRemove: (mark: SavedMark) => void;
  onCreate: (kind: MarkKind) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Focus moves into the menu when it opens; a click outside closes it.
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest('[data-sign-toggle]')) closeRef.current();
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, []);

  /** Forgets a mark and keeps keyboard focus in the menu: on the next mark of the group, or its New button. */
  const forget = (m: SavedMark, kind: MarkKind, index: number) => {
    onRemove(m);
    requestAnimationFrame(() => {
      const group = ref.current?.querySelector(`[data-group="${kind}"]`);
      const picks = group?.querySelectorAll<HTMLElement>('.sign-pick');
      (picks?.[Math.min(index, picks.length - 1)] ?? group?.querySelector<HTMLElement>('.sign-new'))?.focus();
    });
  };

  const groups: Array<{ kind: MarkKind; title: string }> = [
    { kind: 'signature', title: 'Signatures' },
    { kind: 'initials', title: 'Initials' },
  ];

  return (
    <div ref={ref} className="sign-menu" role="dialog" aria-label="Sign">
      {groups.map(({ kind, title }) => {
        const list = marks.filter((m) => m.kind === kind);
        const noun = kind === 'initials' ? 'initials' : 'signature';
        return (
          <section key={kind} className="sign-group" aria-label={title} data-group={kind}>
            <h4>{title}</h4>
            {list.map((m, i) => (
              <div key={m.id} className="sign-item">
                <button
                  className="sign-pick"
                  aria-label={`Use ${noun} ${i + 1}`}
                  title="Click, then click on the page where it should go"
                  // A click from the keyboard (Enter/Space) has detail 0.
                  onClick={(e) => onPick(m, e.detail === 0)}
                >
                  <img src={m.src} alt="" />
                </button>
                <button className="icon-btn sign-forget" aria-label={`Forget ${noun} ${i + 1}`} title="Forget" onClick={() => forget(m, kind, i)}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
            <button className="btn sign-new" onClick={() => onCreate(kind)}>
              <Icon name="plus" /> New {noun}
            </button>
          </section>
        );
      })}
    </div>
  );
}
