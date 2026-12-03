// Image editing without pixels: the state of an edit, the geometry of its preview, and the ops on the log
// (docs/viewer.md, "Editing", images). The native side or edit/exif.ts applies the state to the file on save.
import type { Op } from "./log";

/** x, y, width, height as fractions of the turned and straightened picture. */
export type Crop = [number, number, number, number];
export interface ImgState { rot: 0 | 90 | 180 | 270; angle: number; crop: Crop; max: number }

export const initialState = (): ImgState => ({ rot: 0, angle: 0, crop: [0, 0, 1, 1], max: 0 });
export const isFull = (c: Crop) => c[0] === 0 && c[1] === 0 && c[2] === 1 && c[3] === 1;
/** Nothing to write. */
export const isPlain = (s: ImgState) => s.rot === 0 && s.angle === 0 && isFull(s.crop) && s.max === 0;
/** Only turned: a JPEG can take that in its orientation tag. */
export const isTurnOnly = (s: ImgState) => s.rot !== 0 && s.angle === 0 && isFull(s.crop) && s.max === 0;

/** Scale of the largest axis-aligned rectangle of the picture's own aspect that fits inside the picture turned by `angle`. */
export function straightScale(angle: number, w: number, h: number): number {
  const a = Math.abs(angle) * Math.PI / 180;
  return 1 / (Math.cos(a) + Math.max(w / h, h / w) * Math.sin(a));
}

/** A crop after the picture is turned clockwise by 90, 180 or 270 degrees. */
export function turnCrop([x, y, w, h]: Crop, d: 90 | 180 | 270): Crop {
  if (d === 90) return [1 - y - h, x, h, w];
  if (d === 180) return [1 - x - w, 1 - y - h, w, h];
  return [y, 1 - x - w, h, w];
}
/** Turn clockwise by `d` (90, 180, 270; left is 270). The crop and the straighten angle turn with the picture. */
export function turnState(s: ImgState, d: 90 | 180 | 270): ImgState {
  return { ...s, rot: ((s.rot + d) % 360) as ImgState["rot"], crop: turnCrop(s.crop, d) };
}

export interface Layout {
  /** the size of the turned picture in the image's own pixels, and the straighten scale */
  w: number; h: number; sc: number;
  /** the clipping window: the part of the picture that is shown */
  winW: number; winH: number;
  /** the picture element, placed inside the window, and its turn in degrees (clockwise) */
  imgW: number; imgH: number; left: number; top: number; deg: number;
  /** screen pixels per picture pixel */
  k: number;
}
/**
 * Where the (unturned) image element goes so that, clipped by the window, the page shows the turned, straightened
 * and cropped picture as large as the box allows. `full` shows the whole straightened picture (the crop tool).
 */
export function layout(s: ImgState, nw: number, nh: number, boxW: number, boxH: number, full = false): Layout {
  const odd = s.rot === 90 || s.rot === 270, w = odd ? nh : nw, h = odd ? nw : nh;
  const sc = straightScale(s.angle, w, h), c = full ? initialState().crop : s.crop;
  const visW = Math.max(c[2] * sc * w, 1e-6), visH = Math.max(c[3] * sc * h, 1e-6);
  const k = Math.min(boxW / visW, boxH / visH);
  const winW = visW * k, winH = visH * k;
  const cx = winW / 2 - (c[0] + c[2] / 2 - 0.5) * sc * w * k, cy = winH / 2 - (c[1] + c[3] / 2 - 0.5) * sc * h * k;
  return { w, h, sc, winW, winH, imgW: nw * k, imgH: nh * k, left: cx - nw * k / 2, top: cy - nh * k / 2, deg: s.rot + s.angle, k };
}

/** The size in pixels of the saved picture, for a source of `ow` by `oh` pixels. */
export function outputSize(s: ImgState, ow: number, oh: number): [number, number] {
  const odd = s.rot === 90 || s.rot === 270, w = odd ? oh : ow, h = odd ? ow : oh, sc = straightScale(s.angle, w, h);
  let rw = s.crop[2] * sc * w, rh = s.crop[3] * sc * h;
  if (s.max > 0 && Math.max(rw, rh) > s.max) { const f = s.max / Math.max(rw, rh); rw *= f; rh *= f; }
  return [Math.max(1, Math.round(rw)), Math.max(1, Math.round(rh))];
}

export const ASPECTS = ["Frei", "Original", "1:1", "4:3", "16:9", "3:2"] as const;
export type Aspect = (typeof ASPECTS)[number];
/** The ratio of the frame's pixel width to its height, or null for a free frame. Landscape ratios turn upright on a portrait picture. */
export function aspectRatio(a: Aspect, w: number, h: number): number | null {
  if (a === "Frei") return null;
  if (a === "Original") return w / h;
  const [p, q] = a.split(":").map(Number);
  return h > w ? q / p : p / q;
}
/** The same ratio as the fractions of the straightened picture (which has the aspect w:h) the crop is stored in. */
export const fractionRatio = (r: number, w: number, h: number) => r * h / w;

/** The largest frame of ratio `f` (fractions) inside `c`, sharing its center. */
export function fitCrop(c: Crop, f: number): Crop {
  const w = Math.min(c[2], c[3] * f), h = w / f;
  return [c[0] + (c[2] - w) / 2, c[1] + (c[3] - h) / 2, w, h];
}
export const moveCrop = (c: Crop, dx: number, dy: number): Crop =>
  [Math.min(Math.max(c[0] + dx, 0), 1 - c[2]), Math.min(Math.max(c[1] + dy, 0), 1 - c[3]), c[2], c[3]];

const MIN = 0.02;
const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), Math.max(a, b));
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
/**
 * The frame after a handle was dragged to (px, py), fractions of the picture. With a ratio `f` (see fractionRatio)
 * the opposite corner or edge stays where it is and the frame keeps its ratio inside the picture.
 */
export function resizeCrop(c: Crop, hd: Handle, px: number, py: number, f: number | null): Crop {
  px = clamp(px, 0, 1); py = clamp(py, 0, 1);
  let l = c[0], t = c[1], r = c[0] + c[2], b = c[1] + c[3];
  const W = hd.includes("w"), E = hd.includes("e"), N = hd.includes("n"), S = hd.includes("s");
  if (!f) {
    if (W) l = Math.min(px, r - MIN);
    if (E) r = Math.max(px, l + MIN);
    if (N) t = Math.min(py, b - MIN);
    if (S) b = Math.max(py, t + MIN);
    return [l, t, r - l, b - t];
  }
  const minW = MIN * Math.max(1, f);
  if ((W || E) && (N || S)) {
    const ax = E ? l : r, ay = S ? t : b, availW = E ? 1 - ax : ax, availH = S ? 1 - ay : ay;
    const w = clamp(Math.max(Math.abs(px - ax), Math.abs(py - ay) * f), minW, Math.min(availW, availH * f)), h = w / f;
    return [E ? ax : ax - w, S ? ay : ay - h, w, h];
  }
  if (W || E) {
    const ax = E ? l : r, cy = t + (b - t) / 2, availW = E ? 1 - ax : ax;
    const w = clamp(Math.abs(px - ax), minW, Math.min(availW, 2 * Math.min(cy, 1 - cy) * f)), h = w / f;
    return [E ? ax : ax - w, cy - h / 2, w, h];
  }
  const ay = S ? t : b, cx = l + (r - l) / 2, availH = S ? 1 - ay : ay;
  const h = clamp(Math.abs(py - ay), minW / f, Math.min(availH, 2 * Math.min(cx, 1 - cx) / f)), w = h * f;
  return [cx - w / 2, S ? ay : ay - h, w, h];
}

/** The model an edit runs on: ops change `state` and call `redraw`. */
export interface Model { state: ImgState }
type StateOp = Op & { key?: string; to: ImgState };
/** An op that sets the state; consecutive ops with the same `key` (the straighten slider) become one step. */
export function stateOp(m: Model, label: string, to: ImgState, redraw: () => void, key?: string): Op {
  const from = m.state;
  const op: StateOp = {
    label, key, to,
    do() { m.state = op.to; redraw(); },
    undo() { m.state = from; redraw(); },
    merge(next) { const n = next as StateOp; if (!op.key || n.key !== op.key) return false; op.to = n.to; return true; },
  };
  return op;
}

/** The numbers the native `imagesave` takes. */
export function saveArgs(s: ImgState, i: number, copy: boolean) {
  const f = (v: number) => String(Math.round(v * 1e6) / 1e6);
  return { i, rot: s.rot, crop: s.crop.map(f).join(","), angle: f(s.angle), max: s.max, copy: copy ? 1 : 0 };
}
