// The model of a workbook (or a csv) being edited: the sheets as the reader made them (compact, never changed) with an
// overlay of changed cells on top, the structure changes as maps from new rows and columns to old ones, and the sheet
// list. Every change is an Op for the EditLog (undo and redo exact). Pure, no DOM; edit/xlsx.ts and edit/csv.ts write
// it out. docs/viewer.md, "Editing".
import type { Cell, CellStyle, Sheet } from "../types";
import { Grid, T_BLANK, T_BOOL, T_NUM, T_SST, T_STR } from "../read/grid";
import { builtinFormat, compileFormat, general, parseGermanDate, parseGermanNumber, parseTime } from "../read/numfmt";
import { AxisMap, MAX_COL, MAX_ROW, applyOp, moveIdx, moveSpan, replay, shiftRel, storedFormula, type StructOp } from "./refs";
import type { Op } from "./log";

export const K = 1 << 14;
export const PAD_ROWS = 40, PAD_COLS = 8;

/** What a cell holds. `xf` is the style: an index into cellXfs of the file, or past them a derived one. */
export type Edit =
  | { t: "n"; n: number; xf: number }
  | { t: "s"; s: string; xf: number }
  /** formula text without the "=" */
  | { t: "f"; f: string; xf: number }
  | { t: "b"; b: boolean; xf: number }
  | { t: "blank"; xf: number };
/** null: the cell is gone. */
export type Slot = Edit | null;

export interface DefName { name: string; attrs: string; text: string; local: BookSheet | null }
export interface BookSheet { orig: number; origName: string; name: string; hidden: boolean; model: EditSheet | null }
/** Finds the formulas stored in a sheet's XML: old row * K + old column -> formula text as the file has it (shared formulas expanded). */
export interface FormulaSource { load(orig: number, want?: Set<number>): Promise<Map<number, string>> }
export interface Derived { xf: number; numFmtId: number; code: string }

interface SheetState {
  rowMap: AxisMap; colMap: AxisMap; ov: Map<number, Slot>; merges: Sheet["merges"]; frozen: { rows: number; cols: number };
  rowH: Map<number, number>; colW: (number | undefined)[]; colWSet: Map<number, number>; touched: boolean;
}
interface BookState { sheets: BookSheet[]; names: DefName[]; history: number; slotNames: [BookSheet, string, boolean][]; models: [EditSheet, SheetState][] }

const numText = (n: number) => String(Number(n.toPrecision(15))).replace(".", ",");
const isPctCode = (c: string | undefined) => !!c && /%/.test(c.replace(/"[^"]*"/g, ""));

export class Book {
  styles: CellStyle[] = [{}]; fmts: (((n: number) => string) | null)[] = [null]; codes: (string | undefined)[] = [undefined];
  numStyle: ArrayLike<number> = [0];
  /** xlsx: how many cellXfs the file has (styles holds twice that, then the derived ones in pairs). */
  nBase = 1;
  derived: Derived[] = [];
  sheets: BookSheet[];
  names: DefName[];
  history: StructOp[] = [];
  readonly origActive: number;
  /** csv: parse a number written as text, for the right alignment. */
  csvNumber: ((s: string) => number) | null = null;
  constructor(public kind: "xlsx" | "csv", init: { sheets: { name: string; hidden: boolean }[]; names?: DefName[]; date1904?: boolean; active?: number; formulas?: FormulaSource }) {
    this.sheets = init.sheets.map((s, i) => ({ orig: i, origName: s.name, name: s.name, hidden: s.hidden, model: null }));
    this.names = init.names ?? [];
    this.date1904 = !!init.date1904;
    this.origActive = init.active ?? 0;
    this.formulas = init.formulas ?? null;
  }
  date1904: boolean;
  formulas: FormulaSource | null;

  /** Takes the style tables from the first grid read (they are the same for every sheet of the file). */
  adopt(g: Grid) {
    if (this.styles.length > 1 || this.kind === "csv") {
      if (this.kind === "csv" && this.styles.length === 1) { this.styles = g.styles; this.csvNumber = g.parseTextNumber; }
      return;
    }
    this.styles = g.styles.slice(); this.fmts = g.fmts.slice(); this.codes = g.fmtCodes.slice();
    this.numStyle = g.numStyle ?? Uint16Array.from({ length: g.styles.length / 2 }, (_, i) => i);
    this.nBase = (g.numStyle?.length ?? g.styles.length / 2) || 1;
  }

  /** The model of a sheet the reader has read to its end; made once. */
  attach(slot: BookSheet, g: Grid): EditSheet {
    if (!slot.model) { this.adopt(g); slot.model = new EditSheet(this, slot, g); }
    return slot.model;
  }
  /** A new, empty sheet. */
  private fresh(slot: BookSheet): EditSheet {
    const g = new Grid(slot.name); g.done = true;
    return (slot.model = new EditSheet(this, slot, g));
  }
  slotOf(m: EditSheet): BookSheet { return m.slot; }
  get models(): EditSheet[] { return this.sheets.map(s => s.model).filter((m): m is EditSheet => !!m); }
  get dirtySheets() { return this.models.filter(m => m.touched); }

  /* ---------- styles ---------- */
  codeOf(xf: number): string | undefined { return xf < this.nBase ? this.codes[xf] : this.derived[xf - this.nBase]?.code; }
  /** The index into `styles` of a cell with this xf: numbers are right aligned unless the style says otherwise. */
  dispStyle(xf: number, numeric: boolean): number {
    if (this.kind === "csv") return 0;
    if (xf < this.nBase) return numeric ? this.numStyle[xf] : xf;
    return 2 * this.nBase + 2 * (xf - this.nBase) + (numeric ? 1 : 0);
  }
  /** xf of a display style index (the other direction, for cells read from the grid: they carry raw xf already). */
  derive(xf: number, numFmtId: number): number {
    const base = xf < this.nBase ? xf : this.derived[xf - this.nBase].xf;
    const hit = this.derived.findIndex(d => d.xf === base && d.numFmtId === numFmtId);
    if (hit >= 0) return this.nBase + hit;
    const code = builtinFormat(numFmtId) ?? "General", fmt = compileFormat(code, this.date1904).fmt;
    this.derived.push({ xf: base, numFmtId, code });
    const bs = this.styles[base];
    this.styles.push(bs, bs.align ? bs : { ...bs, align: "right" });
    this.fmts.push(fmt, fmt); this.codes.push(code, code);
    return this.nBase + this.derived.length - 1;
  }

  /* ---------- cells ---------- */
  cellOf(e: Edit): Cell {
    if (this.kind === "csv") {
      const s = e.t === "s" ? e.s : "";
      const x = this.csvNumber ? this.csvNumber(s) : NaN;
      return x === x ? { v: s, n: x, s: 1 } : { v: s };
    }
    switch (e.t) {
      case "n": { const s = this.dispStyle(e.xf, true), f = this.fmts[s]; const c: Cell = { v: f ? f(e.n) : general(e.n), n: e.n }; if (s) c.s = s; return c; }
      case "s": { const s = this.dispStyle(e.xf, false); return s ? { v: e.s, s } : { v: e.s }; }
      case "f": { const s = this.dispStyle(e.xf, false); return s ? { v: "=" + e.f, s } : { v: "=" + e.f }; }
      case "b": { const s = this.dispStyle(e.xf, false); return s ? { v: e.b ? "WAHR" : "FALSCH", s } : { v: e.b ? "WAHR" : "FALSCH" }; }
      default: { const s = this.dispStyle(e.xf, false); return s ? { v: "", s } : { v: "" }; }
    }
  }
  /** The text the edit field starts with. A date or percentage shows as it is formatted, a number as plain digits. */
  editText(e: Edit): string {
    switch (e.t) {
      case "n": { const code = this.codeOf(e.xf); return code && (compileFormat(code, this.date1904).isDate || isPctCode(code)) ? this.cellOf(e).v : numText(e.n); }
      case "s": return e.s;
      case "f": return "=" + e.f;
      case "b": return e.b ? "WAHR" : "FALSCH";
      default: return "";
    }
  }
  /** What typing `text` into a cell with style `xf` means, the German way. null: the cell becomes empty. */
  parse(text: string, xf: number): Slot {
    if (this.kind === "csv") return text === "" ? null : { t: "s", s: text, xf: 0 };
    if (text === "") return xf ? { t: "blank", xf } : null;
    if (text[0] === "'") return { t: "s", s: text.slice(1), xf };
    if (text[0] === "=" && text.length > 1) return { t: "f", f: storedFormula(text), xf };
    const code = this.codeOf(xf);
    if (code === "@") return { t: "s", s: text, xf };
    const up = text.trim().toUpperCase();
    if (up === "WAHR" || up === "FALSCH") return { t: "b", b: up === "WAHR", xf };
    const keep = (id: number, test: (c: string) => boolean) => (code && test(code) ? xf : this.derive(xf, id));
    const pct = /^(.*\S)\s*%$/.exec(text.trim());
    if (pct) { const x = parseGermanNumber(pct[1]); if (x === x) return { t: "n", n: Number((x / 100).toPrecision(15)), xf: keep(/[,.]\d/.test(pct[1]) ? 10 : 9, isPctCode) }; }
    const x = parseGermanNumber(text);
    if (x === x) return { t: "n", n: x, xf };
    const d = parseGermanDate(text, this.date1904);
    if (d !== null) return { t: "n", n: d, xf: keep(14, c => compileFormat(c, this.date1904).isDate) };
    const tm = parseTime(text);
    if (tm) return { t: "n", n: tm.n, xf: keep(tm.seconds ? 21 : 20, c => compileFormat(c, this.date1904).isDate) };
    return { t: "s", s: text, xf };
  }

  /* ---------- the sheet list ---------- */
  nameError(name: string, except?: BookSheet): string | null {
    if (!name.trim()) return "Der Name darf nicht leer sein.";
    if (name.length > 31) return "Der Name darf höchstens 31 Zeichen haben.";
    if (/[\[\]:*?\/\\]/.test(name)) return "Der Name darf keines der Zeichen [ ] : * ? / \\ enthalten.";
    if (name.startsWith("'") || name.endsWith("'")) return "Der Name darf nicht mit einem Apostroph beginnen oder enden.";
    if (this.sheets.some(s => s !== except && s.name.toLowerCase() === name.toLowerCase())) return "Ein Blatt mit diesem Namen gibt es schon.";
    return null;
  }
  newName(): string {
    for (let i = 1; ; i++) { const n = "Tabelle" + i; if (!this.sheets.some(s => s.name.toLowerCase() === n.toLowerCase())) return n; }
  }
  get visibleCount() { return this.sheets.filter(s => !s.hidden).length; }

  snapshot(): BookState {
    return {
      sheets: this.sheets.slice(), names: this.names.map(n => ({ ...n })), history: this.history.length,
      slotNames: this.sheets.map(s => [s, s.name, s.hidden] as [BookSheet, string, boolean]),
      models: this.models.map(m => [m, m.snapshot()] as [EditSheet, SheetState]),
    };
  }
  restore(s: BookState) {
    this.sheets = s.sheets.slice(); this.names = s.names.map(n => ({ ...n })); this.history.length = s.history;
    for (const [sl, name, hidden] of s.slotNames) { sl.name = name; sl.hidden = hidden; }
    for (const [m, st] of s.models) m.restoreState(st);
    for (const m of this.models) m.rev++;
  }
  private snapOp(label: string, fn: () => void): Op {
    let before: BookState | null = null, after: BookState | null = null;
    return {
      label,
      do: () => { if (!before) { before = this.snapshot(); fn(); after = this.snapshot(); } else this.restore(after!); },
      undo: () => this.restore(before!),
    };
  }
  private transform(op: StructOp) {
    for (const m of this.models) {
      for (const [key, slot] of m.ov) if (slot && slot.t === "f") m.ov.set(key, { ...slot, f: applyOp(slot.f, m.name, op) });
      m.rev++;
    }
    this.names = this.names.map(n => ({ ...n, text: applyOp(n.text, n.local?.name ?? "", op) }));
    this.history.push(op);
  }
  /** Rows or columns inserted or deleted on `m`: everything that points at them moves along. */
  opStruct(m: EditSheet, axis: "rows" | "cols", at: number, n: number, del: boolean): Op {
    const word = axis === "rows" ? (n === 1 ? "Zeile" : "Zeilen") : (n === 1 ? "Spalte" : "Spalten");
    return this.snapOp(del ? `${word} löschen` : `${word} einfügen`, () => {
      m.applyStruct(axis, at, n, del);
      this.transform({ k: axis, sheet: m.name, at, n, del });
    });
  }
  opAddSheet(at: number, name = this.newName()): Op {
    return this.snapOp("Blatt einfügen", () => {
      const slot: BookSheet = { orig: -1, origName: name, name, hidden: false, model: null };
      this.fresh(slot);
      this.sheets.splice(Math.max(0, Math.min(at, this.sheets.length)), 0, slot);
    });
  }
  opRenameSheet(slot: BookSheet, name: string): Op {
    return this.snapOp("Blatt umbenennen", () => {
      this.transform({ k: "rename", from: slot.name, to: name });
      slot.name = name;
    });
  }
  opDeleteSheet(slot: BookSheet): Op {
    return this.snapOp("Blatt löschen", () => {
      this.transform({ k: "dropsheet", name: slot.name });
      this.sheets = this.sheets.filter(s => s !== slot);
      this.names = this.names.filter(n => n.local !== slot);
    });
  }
  opMoveSheet(slot: BookSheet, to: number): Op {
    return this.snapOp("Blatt verschieben", () => {
      const from = this.sheets.indexOf(slot);
      this.sheets.splice(from, 1);
      this.sheets.splice(Math.max(0, Math.min(to, this.sheets.length)), 0, slot);
    });
  }

  /** The formula of a cell the file has one in, in today's coordinates (the history replayed on it). */
  async formulaOf(m: EditSheet, oldRow: number, oldCol: number): Promise<string | null> {
    if (!this.formulas || m.slot.orig < 0) return null;
    const got = await this.formulas.load(m.slot.orig, new Set([oldRow * K + oldCol]));
    const f = got.get(oldRow * K + oldCol);
    return f === undefined ? null : replay(f, m.slot.origName, this.history);
  }
}

/** One sheet as the viewer shows it: the reader's grid underneath, changes on top. Implements the reader's Sheet. */
export class EditSheet implements Sheet {
  rowMap: AxisMap; colMap: AxisMap;
  ov = new Map<number, Slot>();
  merges: Sheet["merges"];
  frozen: { rows: number; cols: number };
  rowH: Map<number, number>; colW: (number | undefined)[];
  /** widths the user set (new column -> px): the ones the writer puts into <cols> */
  colWSet = new Map<number, number>();
  /** Counts changes of shape (rows, columns, widths, merges): the view lays out again when it moves. */
  rev = 0;
  touched = false;
  done = true;
  truncated?: boolean;
  constructor(public book: Book, public slot: BookSheet, public base: Grid) {
    this.rowMap = new AxisMap(base.rows); this.colMap = new AxisMap(base.cols);
    this.merges = base.merges.map(m => ({ ...m }));
    this.frozen = { ...base.frozen };
    this.rowH = new Map(base.rowH); this.colW = base.colW.slice();
    this.truncated = base.truncated;
  }
  get name() { return this.slot.name; }
  get styles() { return this.book.styles; }
  /** The extent of what is there. */
  get usedRows() { return this.rowMap.length; }
  get usedCols() { return this.colMap.length; }
  get rows() { return Math.min(MAX_ROW, this.rowMap.length + PAD_ROWS); }
  get cols() { return Math.min(MAX_COL, this.colMap.length + PAD_COLS); }
  /** Tables and comments cannot be moved along: rows and columns stay put on such a sheet. */
  get locked() { return this.base.locked; }

  cell(r: number, c: number): Cell | null {
    const o = this.ov.get(r * K + c);
    if (o !== undefined) return o ? this.book.cellOf(o) : null;
    const or = this.rowMap.toOld(r), oc = this.colMap.toOld(c);
    if (or < 0 || oc < 0) return null;
    return this.base.cell(or, oc);
  }
  colWidth(c: number) { return this.colW[c] ?? this.base.defColW; }
  rowHeight(r: number) { return this.rowH.get(r) ?? this.base.defRowH; }

  /** The xf of what is in the cell now. */
  xfAt(r: number, c: number): number {
    const o = this.ov.get(r * K + c);
    if (o !== undefined) return o ? o.xf : 0;
    const raw = this.baseRaw(r, c);
    return raw ? raw.sty : 0;
  }
  private baseRaw(r: number, c: number) {
    const or = this.rowMap.toOld(r), oc = this.colMap.toOld(c);
    return or < 0 || oc < 0 ? null : this.base.rawAt(or, oc);
  }
  /** The old coordinates of a cell when the file has a formula there, else null. */
  formulaAt(r: number, c: number): [number, number] | null {
    if (this.ov.has(r * K + c)) return null;
    const or = this.rowMap.toOld(r), oc = this.colMap.toOld(c);
    return or >= 0 && oc >= 0 && this.base.hasFormula(or, oc) ? [or, oc] : null;
  }
  /** What is in the cell, as an Edit (formulas the file has are fetched). undefined: nothing. */
  async editOf(r: number, c: number): Promise<Slot> {
    const o = this.ov.get(r * K + c);
    if (o !== undefined) return o;
    const raw = this.baseRaw(r, c);
    if (!raw) return null;
    const fa = raw.f ? this.formulaAt(r, c) : null;
    if (fa) { const f = await this.book.formulaOf(this, fa[0], fa[1]); if (f !== null) return { t: "f", f, xf: raw.sty }; }
    switch (raw.t) {
      case T_NUM: return { t: "n", n: raw.n, xf: raw.sty };
      case T_SST: case T_STR: return { t: "s", s: raw.s, xf: raw.sty };
      case T_BOOL: return { t: "b", b: !!raw.n, xf: raw.sty };
      default: return { t: "blank", xf: raw.sty };
    }
  }
  /** The text to edit in the cell. */
  async textOf(r: number, c: number): Promise<string> {
    const e = await this.editOf(r, c);
    if (!e) return "";
    if (this.book.kind === "csv") return e.t === "s" ? e.s : "";
    return this.book.editText(e);
  }

  /* ---------- snapshots (structure ops restore them) ---------- */
  snapshot(): SheetState {
    return {
      rowMap: this.rowMap.clone(), colMap: this.colMap.clone(), ov: new Map(this.ov), merges: this.merges.map(m => ({ ...m })), frozen: { ...this.frozen },
      rowH: new Map(this.rowH), colW: this.colW.slice(), colWSet: new Map(this.colWSet), touched: this.touched,
    };
  }
  restoreState(s: SheetState) {
    this.rowMap = s.rowMap.clone(); this.colMap = s.colMap.clone(); this.ov = new Map(s.ov); this.merges = s.merges.map(m => ({ ...m })); this.frozen = { ...s.frozen };
    this.rowH = new Map(s.rowH); this.colW = s.colW.slice(); this.colWSet = new Map(s.colWSet); this.touched = s.touched;
    this.rev++;
  }

  /** Rows or columns inserted or deleted here. Formulas elsewhere are the book's business. */
  applyStruct(axis: "rows" | "cols", at: number, n: number, del: boolean) {
    const rows = axis === "rows", map = rows ? this.rowMap : this.colMap;
    if (at > map.length) map.ensure(at);
    if (del) map.remove(at, n); else map.insert(at, n);
    const next = new Map<number, Slot>();
    for (const [key, slot] of this.ov) {
      const r = Math.floor(key / K), c = key % K, j = moveIdx(rows ? r : c, at, n, del);
      if (j !== null) next.set(rows ? j * K + c : r * K + j, slot);
    }
    this.ov = next;
    const ms: Sheet["merges"] = [];
    for (const m of this.merges) {
      const sp = moveSpan(rows ? m.r0 : m.c0, rows ? m.r1 : m.c1, at, n, del);
      if (!sp) continue;
      const q = rows ? { ...m, r0: sp[0], r1: sp[1] } : { ...m, c0: sp[0], c1: sp[1] };
      if (q.r1 > q.r0 || q.c1 > q.c0) ms.push(q);
    }
    this.merges = ms;
    const k = rows ? "rows" : "cols", fz = this.frozen[k];
    if (!del) { if (at < fz) this.frozen[k] = fz + n; }
    else this.frozen[k] = fz - Math.max(0, Math.min(at + n, fz) - Math.min(at, fz));
    if (rows) {
      const h = new Map<number, number>();
      for (const [i, v] of this.rowH) { const j = moveIdx(i, at, n, del); if (j !== null) h.set(j, v); }
      this.rowH = h;
    } else {
      if (del) this.colW.splice(at, n); else if (at < this.colW.length) this.colW.splice(at, 0, ...new Array<number | undefined>(n).fill(undefined));
      const w = new Map<number, number>();
      for (const [i, v] of this.colWSet) { const j = moveIdx(i, at, n, del); if (j !== null) w.set(j, v); }
      this.colWSet = w;
    }
    this.rev++; this.touched = true;
  }

  /* ---------- ops ---------- */
  /** Sets cells. The sheet grows when a cell lies beyond its end. */
  opSet(changes: { r: number; c: number; slot: Slot }[], label = "Zellen ändern"): Op {
    let prev: (Slot | undefined)[] | null = null, rows0 = 0, cols0 = 0, touched0 = false;
    return {
      label,
      do: () => {
        if (!prev) { prev = changes.map(x => this.ov.get(x.r * K + x.c)); rows0 = this.rowMap.length; cols0 = this.colMap.length; touched0 = this.touched; }
        for (const x of changes) {
          if (x.slot) { this.rowMap.ensure(x.r + 1); this.colMap.ensure(x.c + 1); }
          this.ov.set(x.r * K + x.c, x.slot);
        }
        this.touched = true;
        if (this.rowMap.length !== rows0 || this.colMap.length !== cols0) this.rev++;
      },
      undo: () => {
        changes.forEach((x, i) => { const p = prev![i]; if (p === undefined) this.ov.delete(x.r * K + x.c); else this.ov.set(x.r * K + x.c, p); });
        if (this.rowMap.length > rows0) this.rowMap.remove(rows0, this.rowMap.length - rows0);
        if (this.colMap.length > cols0) this.colMap.remove(cols0, this.colMap.length - cols0);
        this.touched = touched0;
        this.rev++;
      },
    };
  }
  /** The slot typing `text` into the cell makes. */
  slotFor(r: number, c: number, text: string): Slot { return this.book.parse(text, this.xfAt(r, c)); }
  opType(r: number, c: number, text: string): Op {
    return this.opSet([{ r, c, slot: this.slotFor(r, c, text) }], `Zelle ${cellName(r, c)}`);
  }
  /** The cells of the range emptied; their style stays. */
  opClear(r0: number, c0: number, r1: number, c1: number): Op {
    const ch: { r: number; c: number; slot: Slot }[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const cur = this.cell(r, c);
      if (!cur) continue;
      const xf = this.xfAt(r, c);
      ch.push({ r, c, slot: this.book.kind === "csv" || !xf ? null : { t: "blank", xf } });
    }
    return this.opSet(ch, "Löschen");
  }
  /** A block of text (tab separated cells, already split) typed in with its top left cell at (r0, c0). */
  opBlock(r0: number, c0: number, table: string[][], label = "Einfügen"): Op {
    const ch: { r: number; c: number; slot: Slot }[] = [];
    table.forEach((row, i) => row.forEach((t, j) => {
      const r = r0 + i, c = c0 + j;
      if (r < MAX_ROW && c < MAX_COL) ch.push({ r, c, slot: this.slotFor(r, c, t) });
    }));
    return this.opSet(ch, label);
  }
  /** Fill down or right: the first row (column) of the range copied over the rest, relative references shifted. */
  async opFill(r0: number, c0: number, r1: number, c1: number, down: boolean): Promise<Op | null> {
    const ch: { r: number; c: number; slot: Slot }[] = [];
    if (down ? r1 <= r0 : c1 <= c0) return null;
    for (let k = down ? c0 : r0; k <= (down ? c1 : r1); k++) {
      const src = await this.editOf(down ? r0 : k, down ? k : c0);
      for (let t = (down ? r0 : c0) + 1; t <= (down ? r1 : c1); t++) {
        const r = down ? t : k, c = down ? k : t, d = t - (down ? r0 : c0);
        ch.push({ r, c, slot: src && src.t === "f" ? { ...src, f: shiftRel(src.f, down ? d : 0, down ? 0 : d) } : src });
      }
    }
    return this.opSet(ch, down ? "Nach unten ausfüllen" : "Nach rechts ausfüllen");
  }
  opColWidth(c: number, px: number): Op {
    let had: number | undefined, hadSet: number | undefined, touched0 = false;
    return {
      label: "Spaltenbreite",
      do: () => { had = this.colW[c]; hadSet = this.colWSet.get(c); touched0 = this.touched; this.colW[c] = px; this.colWSet.set(c, px); this.touched = true; this.rev++; },
      undo: () => { this.colW[c] = had; if (hadSet === undefined) this.colWSet.delete(c); else this.colWSet.set(c, hadSet); this.touched = touched0; this.rev++; },
    };
  }
}

export const cellName = (r: number, c: number) => {
  let s = ""; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s + (r + 1);
};
