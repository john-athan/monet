// Page geometry: PDF user space (origin bottom left, y up, points) to the displayed page (origin top left, y down,
// after the CropBox and /Rotate) and back. The overlay of the view is drawn in the displayed page's points.
import type { Box } from "./reader";

export interface Geo { box: Box; rot: number }

/** Width and height of the displayed page in points. */
export function dims(g: Geo): [number, number] {
  const w = g.box[2] - g.box[0], h = g.box[3] - g.box[1];
  return g.rot === 90 || g.rot === 270 ? [h, w] : [w, h];
}
export function toView(g: Geo, x: number, y: number): [number, number] {
  const [x0, y0, x1, y1] = g.box;
  switch (((g.rot % 360) + 360) % 360) {
    case 90: return [y - y0, x - x0];
    case 180: return [x1 - x, y - y0];
    case 270: return [y1 - y, x1 - x];
    default: return [x - x0, y1 - y];
  }
}
export function fromView(g: Geo, u: number, v: number): [number, number] {
  const [x0, y0, x1, y1] = g.box;
  switch (((g.rot % 360) + 360) % 360) {
    case 90: return [v + x0, u + y0];
    case 180: return [x1 - u, v + y0];
    case 270: return [x1 - v, y1 - u];
    default: return [u + x0, y1 - v];
  }
}
/** A PDF rectangle as x, y, w, h on the displayed page. */
export function rectToView(g: Geo, r: Box): { x: number; y: number; w: number; h: number } {
  const a = toView(g, r[0], r[1]), b = toView(g, r[2], r[3]);
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}
/** Two corners on the displayed page as a normalised PDF rectangle. */
export function rectFromView(g: Geo, u0: number, v0: number, u1: number, v1: number): Box {
  const a = fromView(g, u0, v0), b = fromView(g, u1, v1);
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}
