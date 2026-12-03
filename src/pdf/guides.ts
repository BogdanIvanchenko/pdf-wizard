/**
 * Figma-style smart guides: snapping a moving box to the edges / centres of
 * other objects and of the page, and the red alignment lines to draw.
 * All values are in view space (screen orientation, page points).
 */
import type { Rect } from '../types';

export interface Guide {
  axis: 'x' | 'y';
  /** Position of the line on its axis (x for vertical lines, y for horizontal ones). */
  pos: number;
  from: number;
  to: number;
  /** Points along the line that get a small cross (corners / centres that line up). */
  marks: number[];
}

export const xLines = (r: Rect) => [r.x, r.x + r.w / 2, r.x + r.w];
export const yLines = (r: Rect) => [r.y, r.y + r.h / 2, r.y + r.h];

export function unionRect(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const translate = (r: Rect, dx: number, dy: number): Rect => ({ ...r, x: r.x + dx, y: r.y + dy });

/** Smallest correction (within `threshold`) that puts one of `values` exactly on one of `targets`; 0 if none. */
export function snapOffset(values: number[], targets: number[], threshold: number): number {
  let best = Infinity;
  for (const v of values) {
    for (const t of targets) {
      const d = t - v;
      if (Math.abs(d) <= threshold && Math.abs(d) < Math.abs(best)) best = d;
    }
  }
  return Number.isFinite(best) ? best : 0;
}

export function snapTargets(objects: Rect[], page: { width: number; height: number }) {
  return {
    x: [...objects.flatMap(xLines), page.width / 2],
    y: [...objects.flatMap(yLines), page.height / 2],
  };
}

/** Gap between two intervals along the other axis (0 if they overlap). */
const gap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, b0 - a1, a0 - b1);

export function findGuides(sel: Rect, objects: Rect[], page: { width: number; height: number }, eps = 0.25): Guide[] {
  const guides: Guide[] = [];
  const axes = [
    { axis: 'x' as const, lines: xLines, start: (r: Rect) => r.y, end: (r: Rect) => r.y + r.h, size: page.height, centre: page.width / 2 },
    { axis: 'y' as const, lines: yLines, start: (r: Rect) => r.x, end: (r: Rect) => r.x + r.w, size: page.width, centre: page.height / 2 },
  ];
  for (const a of axes) {
    const done = new Set<number>();
    for (const v of a.lines(sel)) {
      const key = Math.round(v * 4);
      if (done.has(key)) continue;
      // The nearest object that has an edge or centre on this line.
      let target: Rect | null = null;
      let dist = Infinity;
      for (const o of objects) {
        if (!a.lines(o).some((l) => Math.abs(l - v) <= eps)) continue;
        const d = gap(a.start(sel), a.end(sel), a.start(o), a.end(o));
        if (d < dist) ((dist = d), (target = o));
      }
      if (target) {
        done.add(key);
        guides.push({
          axis: a.axis,
          pos: v,
          from: Math.min(a.start(sel), a.start(target)),
          to: Math.max(a.end(sel), a.end(target)),
          marks: [a.start(sel), a.end(sel), a.start(target), a.end(target)],
        });
      } else if (Math.abs(v - a.centre) <= eps) {
        done.add(key);
        guides.push({ axis: a.axis, pos: v, from: 0, to: a.size, marks: [a.start(sel), a.end(sel)] });
      }
    }
  }
  return guides;
}
