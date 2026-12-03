import { useCallback, useReducer, useRef } from 'react';
import type { PageItem, PaneId, Workspace } from './types';

/**
 * Workspace state with undo/redo. Every `update` is one undo step, except
 * during a drag: `beginGesture` snapshots the state, intermediate updates are
 * not recorded, and `endGesture` records the whole drag as a single step.
 */
interface History {
  past: Workspace[];
  present: Workspace;
  future: Workspace[];
}

type Action =
  | { type: 'update'; fn: (w: Workspace) => Workspace; record: boolean }
  | { type: 'push'; snapshot: Workspace }
  | { type: 'undo' }
  | { type: 'redo' };

const LIMIT = 60;

function reducer(h: History, a: Action): History {
  switch (a.type) {
    case 'update': {
      const next = a.fn(h.present);
      if (next === h.present) return h;
      return a.record
        ? { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [] }
        : { ...h, present: next };
    }
    case 'push':
      if (a.snapshot === h.present) return h;
      return { past: [...h.past, a.snapshot].slice(-LIMIT), present: h.present, future: [] };
    case 'undo': {
      if (!h.past.length) return h;
      // Loaded documents are never "unloaded" by undo — pages may still reference them.
      const prev = { ...h.past[h.past.length - 1], docs: h.present.docs };
      return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
    }
    case 'redo': {
      if (!h.future.length) return h;
      const next = { ...h.future[0], docs: h.present.docs };
      return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
    }
  }
}

const initial: Workspace = {
  docs: {},
  panes: {
    left: { id: 'left', name: 'Document 1', pages: [] },
    right: { id: 'right', name: 'Document 2', pages: [] },
  },
};

export function useWorkspace() {
  const [h, dispatch] = useReducer(reducer, { past: [], present: initial, future: [] });
  const gesture = useRef<Workspace | null>(null);
  const presentRef = useRef(h.present);
  presentRef.current = h.present;

  const update = useCallback((fn: (w: Workspace) => Workspace) => {
    dispatch({ type: 'update', fn, record: gesture.current === null });
  }, []);

  return {
    ws: h.present,
    canUndo: h.past.length > 0,
    canRedo: h.future.length > 0,
    update,
    undo: useCallback(() => dispatch({ type: 'undo' }), []),
    redo: useCallback(() => dispatch({ type: 'redo' }), []),
    beginGesture: useCallback(() => {
      gesture.current = presentRef.current;
    }, []),
    endGesture: useCallback((cancel = false) => {
      const snap = gesture.current;
      gesture.current = null;
      if (!snap) return;
      if (cancel) dispatch({ type: 'update', fn: () => snap, record: false });
      else dispatch({ type: 'push', snapshot: snap });
    }, []),
  };
}

/* ---------- Pure helpers for workspace updates ---------- */

export function setPages(w: Workspace, pane: PaneId, fn: (pages: PageItem[]) => PageItem[]): Workspace {
  return { ...w, panes: { ...w.panes, [pane]: { ...w.panes[pane], pages: fn(w.panes[pane].pages) } } };
}

export function findPage(w: Workspace, pageId: string): { pane: PaneId; index: number; item: PageItem } | null {
  for (const pane of ['left', 'right'] as const) {
    const index = w.panes[pane].pages.findIndex((p) => p.id === pageId);
    if (index >= 0) return { pane, index, item: w.panes[pane].pages[index] };
  }
  return null;
}

export function replacePage(w: Workspace, item: PageItem): Workspace {
  const found = findPage(w, item.id);
  if (!found) return w;
  return setPages(w, found.pane, (pages) => pages.map((p) => (p.id === item.id ? item : p)));
}
