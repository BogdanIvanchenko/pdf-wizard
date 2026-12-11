import { useCallback, useRef, useState } from 'react';
import { uid } from '../types';

/**
 * Signatures and initials the user created, kept in this browser's localStorage
 * so they can be reused. They never leave the device.
 */
export type MarkKind = 'signature' | 'initials';

export interface SavedMark {
  id: string;
  kind: MarkKind;
  /** Trimmed transparent PNG data URL. */
  src: string;
  /** Pixel size of the PNG, for the aspect ratio. */
  width: number;
  height: number;
  createdAt: number;
}

const KEY = 'pdf-wizard.signatures.v1';
export const MAX_SAVED = 10;

export class StorageFullError extends Error {}

const isMark = (m: unknown): m is SavedMark => {
  const v = m as SavedMark;
  return (
    !!v &&
    typeof v.id === 'string' &&
    (v.kind === 'signature' || v.kind === 'initials') &&
    typeof v.src === 'string' &&
    v.src.startsWith('data:image/png;base64,') &&
    v.width > 0 &&
    v.height > 0
  );
};

function read(): SavedMark[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter(isMark) : [];
  } catch {
    return [];
  }
}

/** Writes the list; throws StorageFullError when the browser refuses for lack of space. */
function write(list: SavedMark[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
      throw new StorageFullError('There is no room left in this browser to remember another signature.');
    }
    // Storage blocked (private mode, disabled site data): the mark still works for this page, it just isn't remembered.
  }
}

export function useSavedMarks() {
  const [marks, setMarks] = useState<SavedMark[]>(read);
  // The list as last written, so consecutive calls in one event see each other's changes.
  const current = useRef(marks);

  /**
   * Remembers a new mark (newest first, at most MAX_SAVED) and returns it.
   * Throws StorageFullError if the browser has no room; the caller can still use the mark once.
   */
  const add = useCallback((mark: Omit<SavedMark, 'id' | 'createdAt'>): SavedMark => {
    const saved: SavedMark = { ...mark, id: uid(), createdAt: Date.now() };
    const next = [saved, ...current.current].slice(0, MAX_SAVED);
    write(next);
    current.current = next;
    setMarks(next);
    return saved;
  }, []);

  const remove = useCallback((id: string) => {
    const next = current.current.filter((m) => m.id !== id);
    try {
      write(next);
    } catch {
      // Removing never needs more space.
    }
    current.current = next;
    setMarks(next);
  }, []);

  return { marks, add, remove };
}
