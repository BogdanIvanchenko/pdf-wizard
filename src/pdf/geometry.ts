import type { Matrix, PageView, Rect } from '../types';

export const LINE_HEIGHT = 1.2;
/** Margin of generated text pages, in points (~2 cm). */
export const TEXT_PAGE_MARGIN = 56;

/** Clockwise display rotation of a page (0/90/180/270), read from its viewport transform. */
export function pageRotation(view: PageView): number {
  const [a, b] = view.transform;
  return (Math.round((Math.atan2(b, a) * 180) / Math.PI / 90) * 90 + 360) % 360;
}

export function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function invertMatrix(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** Unit vectors for a text direction: along the line, and "next line" (downwards). */
export function textAxes(rotateDeg: number) {
  const r = (rotateDeg * Math.PI) / 180;
  const cos = Math.round(Math.cos(r) * 1e6) / 1e6;
  const sin = Math.round(Math.sin(r) * 1e6) / 1e6;
  return { along: [cos, sin] as const, down: [sin, -cos] as const };
}

/** Axis-aligned user-space box around a run of text (baseline origin, local width & font size). */
export function textBox(x: number, y: number, width: number, fontSize: number, rotateDeg: number, lines = 1): Rect {
  const { along, down } = textAxes(rotateDeg);
  const up = [-down[0], -down[1]];
  const top = fontSize * 0.95;
  const bottom = fontSize * 0.25 + (lines - 1) * fontSize * LINE_HEIGHT;
  const corners: Array<[number, number]> = [];
  for (const t of [0, width]) {
    for (const v of [top, -bottom]) {
      corners.push([x + along[0] * t + up[0] * v, y + along[1] * t + up[1] * v]);
    }
  }
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
}
