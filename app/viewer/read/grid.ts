// The compact cell store behind both sheet readers. Per cell 13 bytes in typed chunks, no object per cell,
// no object for an empty cell. Rows are consecutive runs of cells sorted by column; cell() is a binary search.
import type { Cell, CellStyle, Sheet } from "../types";
import { general } from "./numfmt";

export const MAX_ROWS = 2_000_000, MAX_CHARS = 50_000_000, MAX_COLS = 16384;
/** Cell value kinds. */
export const T_NUM = 0, T_SST = 1, T_BOOL = 2, T_STR = 3, T_BLANK = 4;
/** Flag on the kind: the cell has a formula in the file (the value is what Excel stored). */
export const T_FORMULA = 0x80;
const CH = 1 << 16;

export class Grid implements Sheet {
  rows = 0; cols = 0;
  styles: CellStyle[] = [{}];
  merges: Sheet["merges"] = [];
  frozen = { rows: 0, cols: 0 };
  done = false; truncated?: boolean;
  /** Characters of text stored so far, against MAX_CHARS. */
  chars = 0;
  colW: number[] = []; defColW = 64; defRowH = 20; rowH = new Map<number, number>();
  /** Shared strings of the workbook (kind T_SST). */
  sst: string[] = [];
  /** Per style index: how a number is shown (null: General). */
  fmts: (((n: number) => string) | null)[] = [];
  /** Per style index: the style a number cell with it gets (right aligned unless the style says otherwise). */
  numStyle: ArrayLike<number> | null = null;
  /** CSV: a T_STR cell with this style is a number written as text. */
  textNumberStyle = -1;
  parseTextNumber: ((s: string) => number) | null = null;
  local: string[] = [];
  /** Per style index: the number format code (undefined: General). Editing derives date and percent styles from it. */
  fmtCodes: (string | undefined)[] = [];
  /** Set while a cell with a formula is added (xlsx reader). */
  fflag = 0;
  /** The sheet has tables or comments that editing cannot move along: rows and columns stay as they are. */
  locked = false;

  private rowStart = new Int32Array(1024);
  private n = 0;
  private cC: Uint16Array[] = []; private sC: Uint16Array[] = []; private vC: Float64Array[] = []; private tC: Uint8Array[] = [];
  private lastCol = -1; private unsorted = false;
  constructor(public name: string) {}

  /** Starts row `r` (0-based). A row that is not after the current one continues the current one. */
  beginRow(r: number) {
    if (this.rows > 0) this.endRow();
    if (r < this.rows - 1) r = this.rows - 1;
    if (r + 2 > this.rowStart.length) { const a = new Int32Array(Math.max(this.rowStart.length * 2, r + 2)); a.set(this.rowStart); this.rowStart = a; }
    if (r >= this.rows) { for (let k = this.rows; k <= r; k++) this.rowStart[k] = this.n; this.rows = r + 1; }
    this.rowStart[this.rows] = this.n;
    this.lastCol = -1; this.unsorted = false;
  }
  endRow() {
    if (!this.unsorted) return;
    this.unsorted = false;
    const a = this.rowStart[this.rows - 1], b = this.n, len = b - a;
    const idx = Array.from({ length: len }, (_, i) => a + i);
    idx.sort((x, y) => this.colAt(x) - this.colAt(y) || x - y);
    const c = idx.map(i => this.colAt(i)), s = idx.map(i => this.sC[i >>> 16][i & 65535]), v = idx.map(i => this.vC[i >>> 16][i & 65535]), t = idx.map(i => this.tC[i >>> 16][i & 65535]);
    for (let k = 0; k < len; k++) { const i = a + k; this.cC[i >>> 16][i & 65535] = c[k]; this.sC[i >>> 16][i & 65535] = s[k]; this.vC[i >>> 16][i & 65535] = v[k]; this.tC[i >>> 16][i & 65535] = t[k]; }
  }
  private colAt(i: number) { return this.cC[i >>> 16][i & 65535]; }

  /** Appends a cell to the current row. */
  add(col: number, sty: number, typ: number, val: number) {
    if (col >= MAX_COLS) return;
    const i = this.n++, o = i & 65535;
    if (o === 0) { this.cC.push(new Uint16Array(CH)); this.sC.push(new Uint16Array(CH)); this.vC.push(new Float64Array(CH)); this.tC.push(new Uint8Array(CH)); }
    const k = i >>> 16;
    this.cC[k][o] = col; this.sC[k][o] = sty; this.vC[k][o] = val; this.tC[k][o] = typ | this.fflag;
    this.rowStart[this.rows] = this.n;
    if (col <= this.lastCol) this.unsorted = true;
    this.lastCol = col;
    if (col >= this.cols) this.cols = col + 1;
  }
  /** Appends a text cell; the string goes to the local table. */
  addText(col: number, sty: number, text: string) {
    this.chars += text.length;
    this.add(col, sty, T_STR, this.local.push(text) - 1);
  }
  get cells() { return this.n; }

  cell(r: number, c: number): Cell | null {
    if (r < 0 || r >= this.rows) return null;
    let lo = this.rowStart[r], hi = this.rowStart[r + 1];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1, mc = this.cC[mid >>> 16][mid & 65535];
      if (mc < c) lo = mid + 1; else hi = mid;
    }
    if (lo >= this.rowStart[r + 1]) return null;
    const k = lo >>> 16, o = lo & 65535;
    if (this.cC[k][o] !== c) return null;
    const sty = this.sC[k][o], val = this.vC[k][o];
    switch (this.tC[k][o] & 0x7f) {
      case T_NUM: {
        const f = this.fmts[sty];
        const s = this.numStyle ? this.numStyle[sty] : sty;
        return s ? { v: f ? f(val) : general(val), n: val, s } : { v: f ? f(val) : general(val), n: val };
      }
      case T_SST: return sty ? { v: this.sst[val] ?? "", s: sty } : { v: this.sst[val] ?? "" };
      case T_BOOL: return sty ? { v: val ? "WAHR" : "FALSCH", s: sty } : { v: val ? "WAHR" : "FALSCH" };
      case T_STR: {
        const v = this.local[val];
        if (sty === this.textNumberStyle) return { v, n: this.parseTextNumber!(v), s: sty };
        return sty ? { v, s: sty } : { v };
      }
      default: return sty ? { v: "", s: sty } : { v: "" };
    }
  }
  private locate(r: number, c: number): number {
    if (r < 0 || r >= this.rows) return -1;
    let lo = this.rowStart[r], hi = this.rowStart[r + 1];
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.cC[mid >>> 16][mid & 65535] < c) lo = mid + 1; else hi = mid; }
    return lo < this.rowStart[r + 1] && this.cC[lo >>> 16][lo & 65535] === c ? lo : -1;
  }
  /** Whether the file has a formula in this cell. */
  hasFormula(r: number, c: number): boolean {
    const i = this.locate(r, c);
    return i >= 0 && (this.tC[i >>> 16][i & 65535] & T_FORMULA) !== 0;
  }
  /** What is stored (not what is shown): the kind, the style index of the file, the text or number. For editing. */
  rawAt(r: number, c: number): { t: number; sty: number; n: number; s: string; f: boolean } | null {
    const i = this.locate(r, c);
    if (i < 0) return null;
    const k = i >>> 16, o = i & 65535, t = this.tC[k][o] & 0x7f, val = this.vC[k][o];
    return { t, sty: this.sC[k][o], n: val, s: t === T_SST ? this.sst[val] ?? "" : t === T_STR ? this.local[val] : "", f: (this.tC[k][o] & T_FORMULA) !== 0 };
  }
  colWidth(c: number) { return this.colW[c] ?? this.defColW; }
  rowHeight(r: number) { return this.rowH.get(r) ?? this.defRowH; }
}
