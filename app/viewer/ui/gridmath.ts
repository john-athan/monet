// The arithmetic of the canvas grid, apart from the canvas: running offsets of rows and columns, which ones are
// visible, which cell a pixel is, how far to scroll to show a cell. Pure, tested.

/** Sizes of a growing list of rows or columns with running start offsets. */
export class Axis {
  p = new Float64Array(1025);
  n = 0;
  reset() { this.n = 0; this.p[0] = 0; }
  /** Items n0..n-1 get their size from size(i); existing ones are kept. */
  extend(n: number, size: (i: number) => number) {
    if (n + 1 > this.p.length) { const q = new Float64Array(Math.max(n + 1, this.p.length * 2)); q.set(this.p.subarray(0, this.n + 1)); this.p = q; }
    for (let i = this.n; i < n; i++) this.p[i + 1] = this.p[i] + Math.max(0, size(i));
    this.n = Math.max(this.n, n);
  }
  start(i: number) { return this.p[Math.max(0, Math.min(i, this.n))]; }
  size(i: number) { return this.start(i + 1) - this.start(i); }
  get total() { return this.p[this.n]; }
  /** The item holding position pos, clamped to 0..n-1 (-1 when empty). */
  indexAt(pos: number): number {
    if (this.n === 0) return -1;
    if (pos <= 0) return 0;
    if (pos >= this.p[this.n]) return this.n - 1;
    let lo = 0, hi = this.n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.p[m] <= pos) lo = m; else hi = m - 1; }
    return lo;
  }
}

export interface Layout {
  headW: number; headH: number;
  /** frozen rows and columns, and the pixel size they take */
  fr: number; fc: number; frozenW: number; frozenH: number;
  /** scroll offsets in content pixels */
  sx: number; sy: number;
  cols: Axis; rows: Axis;
}

/** Items first..last-1 that show in the window [pos, pos+len) of an axis, never before `min`. */
export function visible(a: Axis, pos: number, len: number, min = 0): [number, number] {
  if (a.n === 0 || len <= 0) return [0, 0];
  const first = Math.max(min, a.indexAt(pos)), last = a.indexAt(pos + len - 1) + 1;
  return [Math.min(first, a.n), Math.max(first, last)];
}

export interface Hit { r: number; c: number } // -1 in the header
/** The cell under a pixel of the canvas (r or c is -1 over a header), or null outside the sheet. */
export function hit(L: Layout, x: number, y: number): Hit | null {
  let c: number, r: number;
  if (x < L.headW) c = -1;
  else {
    const gx = x - L.headW < L.frozenW ? x - L.headW : x - L.headW + L.sx;
    if (gx >= L.cols.total) return null;
    c = L.cols.indexAt(gx);
  }
  if (y < L.headH) r = -1;
  else {
    const gy = y - L.headH < L.frozenH ? y - L.headH : y - L.headH + L.sy;
    if (gy >= L.rows.total) return null;
    r = L.rows.indexAt(gy);
  }
  return { r, c };
}

/** New scroll offsets that bring cell (r, c) fully into a viewport of vw x vh canvas pixels. */
export function reveal(L: Layout, r: number, c: number, vw: number, vh: number): { sx: number; sy: number } {
  let { sx, sy } = L;
  if (c >= L.fc) {
    const x0 = L.cols.start(c), x1 = L.cols.start(c + 1), left = sx + L.frozenW, right = sx + vw - L.headW;
    if (x0 < left) sx = x0 - L.frozenW; else if (x1 > right) sx = x1 - vw + L.headW;
  }
  if (r >= L.fr) {
    const y0 = L.rows.start(r), y1 = L.rows.start(r + 1), top = sy + L.frozenH, bottom = sy + vh - L.headH;
    if (y0 < top) sy = y0 - L.frozenH; else if (y1 > bottom) sy = y1 - vh + L.headH;
  }
  return { sx: Math.max(0, sx), sy: Math.max(0, sy) };
}

/** A, B, ... Z, AA, AB ... */
export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Browsers cap an element at about 33M px; beyond MAXPX the scroll bar is scaled. */
export const MAXPX = 30_000_000;
export function scrollScale(total: number, viewport: number): number {
  return total > MAXPX ? (total - viewport) / (MAXPX - viewport) : 1;
}

/** The tiles of the bottom strip that exist while the strip is scrolled to `left`: first..last-1, with `over` spare. */
export function stripRange(left: number, width: number, n: number, tileW: number, over = 4): [number, number] {
  if (n <= 0) return [0, 0];
  const first = Math.min(n, Math.max(0, Math.floor(left / tileW) - over)), last = Math.min(n, Math.ceil((left + width) / tileW) + over);
  return [first, Math.max(first, last)];
}

/** The middle of the first of `n` lines in a row `h` high: all of them centred, or from the top when they do not fit.
 *  One line sits where an unwrapped cell draws its own (h / 2 + 0.5), so neighbours share a line. */
export const firstLine = (h: number, n: number, lh: number) => (n < 2 ? h / 2 + 0.5 : Math.max(0, (h - n * lh) / 2) + lh / 2 + 0.5);
