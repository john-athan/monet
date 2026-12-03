// Cell references in formulas, and the positions behind them: what moves when rows or columns are inserted or deleted,
// what a relative reference becomes when a formula is copied, and the map from new row or column numbers to old ones.
// Pure, tested (tests/viewer-edit-sheet-refs.test.ts). docs/viewer.md, "Editing".

export const MAX_ROW = 1048576, MAX_COL = 16384;

export function colIndex(s: string): number {
  let c = 0;
  for (let i = 0; i < s.length; i++) c = c * 26 + (s.charCodeAt(i) & 31);
  return c - 1;
}
export function colLetters(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export const cellRef = (r: number, c: number) => colLetters(c) + (r + 1);

/** "B3" -> [2, 1]; null when it is no cell. */
export function parseCell(ref: string): [number, number] | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref);
  return m ? [+m[2] - 1, colIndex(m[1])] : null;
}

/* ---------- structure changes, as the history that save replays ---------- */
export type StructOp =
  | { k: "rows" | "cols"; sheet: string; at: number; n: number; del: boolean }
  | { k: "rename"; from: string; to: string }
  | { k: "dropsheet"; name: string };

export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const quoteSheet = (n: string) => (/^[A-Za-z_À-￿][\w.À-￿]*$/.test(n) && !/^[A-Za-z]{1,3}\d+$/.test(n) ? n : "'" + n.replace(/'/g, "''") + "'");
const unquoteSheet = (p: string) => (p[0] === "'" ? p.slice(1, -1).replace(/''/g, "'") : p);

/* ---------- finding references in a formula ---------- */
interface End { c: number | null; r: number | null; ac: boolean; ar: boolean }
export interface Ref { prefix: string | null; a: End; b: End | null }
const REF_RE = /(?:(?:'(?:[^']|'')+'|[A-Za-z_À-￿][\w.À-￿]*)!)?(?:\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)/y;
const BLOCK_BEFORE = /[A-Za-z0-9_.$À-￿!]/, BLOCK_AFTER = /[\w(.À-￿!\[]/;

function parseEnd(s: string): End {
  const m = /^(\$?)([A-Za-z]*)(\$?)(\d*)$/.exec(s)!;
  if (m[2] && m[4]) return { c: colIndex(m[2].toUpperCase()), r: +m[4] - 1, ac: !!m[1], ar: !!m[3] };
  if (m[2]) return { c: colIndex(m[2].toUpperCase()), r: null, ac: !!m[1], ar: false };
  return { c: null, r: +m[4] - 1, ac: false, ar: !!m[1] };
}
function parseRef(tok: string): Ref {
  const bang = tok.lastIndexOf("!");
  const prefix = bang >= 0 ? tok.slice(0, bang) : null, rest = bang >= 0 ? tok.slice(bang + 1) : tok;
  const [x, y] = rest.split(":");
  return { prefix, a: parseEnd(x), b: y !== undefined ? parseEnd(y) : null };
}
const endStr = (e: End) => (e.c !== null ? (e.ac ? "$" : "") + colLetters(e.c) : "") + (e.r !== null ? (e.ar ? "$" : "") + (e.r + 1) : (e.c === null ? "" : ""));
export function refStr(r: Ref): string {
  return (r.prefix !== null ? r.prefix + "!" : "") + endStr(r.a) + (r.b ? ":" + endStr(r.b) : "");
}
// a row-only end has to carry its dollar before the digits: endStr handles it through ar

/** Calls fn for every reference outside string literals; what fn returns replaces it. */
export function mapRefs(f: string, fn: (r: Ref) => string): string {
  if (!f) return f;
  let out = "", i = 0;
  const n = f.length;
  while (i < n) {
    const ch = f[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < n) { if (f[j] === '"') { if (f[j + 1] === '"') { j += 2; continue; } break; } j++; }
      out += f.slice(i, j + 1); i = j + 1; continue;
    }
    if (i > 0 && BLOCK_BEFORE.test(f[i - 1])) { out += ch; i++; continue; }
    if (/[A-Za-z0-9$'_À-￿]/.test(ch)) {
      REF_RE.lastIndex = i;
      const m = REF_RE.exec(f);
      if (m) {
        const nx = f[i + m[0].length];
        if (!(nx && BLOCK_AFTER.test(nx))) { out += fn(parseRef(m[0])); i += m[0].length; continue; }
      }
    }
    out += ch; i++;
  }
  return out;
}

/** Whether a formula mentions a sheet by name (prefix) or any reference at all. */
export const hasRefs = (f: string) => { let any = false; mapRefs(f, r => { any = true; return refStr(r); }); return any; };

/* ---------- inserting and deleting ---------- */
/** An index after inserting/deleting; null when it was deleted. */
export function moveIdx(i: number, at: number, n: number, del: boolean): number | null {
  if (!del) return i >= at ? i + n : i;
  if (i < at) return i;
  if (i >= at + n) return i - n;
  return null;
}
/** A range [s, e] after the change; null when all of it was deleted. */
export function moveSpan(s: number, e: number, at: number, n: number, del: boolean): [number, number] | null {
  if (!del) return [s >= at ? s + n : s, e >= at ? e + n : e];
  if (s >= at && e < at + n) return null;
  const ns = s < at ? s : s >= at + n ? s - n : at;
  const ne = e < at ? e : e >= at + n ? e - n : at - 1;
  return ne < ns ? null : [ns, ne];
}

function applyToRef(r: Ref, op: Extract<StructOp, { k: "rows" | "cols" }>): Ref | null {
  const axis = op.k === "rows" ? "r" : "c";
  const a = r.a, b = r.b ?? r.a;
  if (a[axis] === null) return r; // a whole column is untouched by row changes, and the reverse
  if (!r.b) {
    const v = moveIdx(a[axis]!, op.at, op.n, op.del);
    return v === null ? null : { ...r, a: { ...a, [axis]: v } };
  }
  const sp = moveSpan(Math.min(a[axis]!, b[axis]!), Math.max(a[axis]!, b[axis]!), op.at, op.n, op.del);
  if (!sp) return null;
  const flip = a[axis]! > b[axis]!;
  return { ...r, a: { ...a, [axis]: flip ? sp[1] : sp[0] }, b: { ...b, [axis]: flip ? sp[0] : sp[1] } };
}

/** One structure change applied to a formula that sits on sheet `own`. */
export function applyOp(f: string, own: string, op: StructOp): string {
  return mapRefs(f, r => {
    const sheet = r.prefix !== null ? unquoteSheet(r.prefix) : own;
    if (op.k === "rename") {
      return r.prefix !== null && sameName(sheet, op.from) ? refStr({ ...r, prefix: quoteSheet(op.to) }) : refStr(r);
    }
    if (op.k === "dropsheet") return r.prefix !== null && sameName(sheet, op.name) ? "#REF!" : refStr(r);
    if (!sameName(sheet, op.sheet)) return refStr(r);
    const moved = applyToRef(r, op);
    return moved ? refStr(moved) : (r.prefix !== null ? r.prefix + "!" : "") + "#REF!";
  });
}

/** The history replayed on one formula; `own` is the name of its sheet when the history began. */
export function replay(f: string, own: string, ops: readonly StructOp[]): string {
  for (const op of ops) {
    f = applyOp(f, own, op);
    if (op.k === "rename" && sameName(op.from, own)) own = op.to;
  }
  return f;
}

/** A list of ranges ("A1:B2 D4") after a change on this sheet; "" when nothing is left. */
export function shiftSqref(sq: string, op: Extract<StructOp, { k: "rows" | "cols" }>): string {
  const out: string[] = [];
  for (const part of sq.split(/\s+/)) {
    if (!part) continue;
    const r = parseRef(part);
    const moved = applyToRef(r, op);
    if (moved) out.push(refStr(moved));
  }
  return out.join(" ");
}

/* ---------- copying a formula to another cell ---------- */
/** Relative references move by (dr, dc), absolute ones stay; a reference pushed off the sheet becomes #REF!. */
export function shiftRel(f: string, dr: number, dc: number): string {
  if (!dr && !dc) return f;
  return mapRefs(f, r => {
    const move = (e: End): End | null => {
      const o = { ...e };
      if (e.c !== null && !e.ac) { o.c = e.c + dc; if (o.c < 0 || o.c >= MAX_COL) return null; }
      if (e.r !== null && !e.ar) { o.r = e.r + dr; if (o.r < 0 || o.r >= MAX_ROW) return null; }
      return o;
    };
    const a = move(r.a), b = r.b ? move(r.b) : null;
    if (!a || (r.b && !b)) return (r.prefix !== null ? r.prefix + "!" : "") + "#REF!";
    return refStr({ ...r, a, b });
  });
}

/* ---------- typed formulas: the German way in, the file's way out ---------- */
const DE_FN: Record<string, string> = {
  SUMME: "SUM", WENN: "IF", MITTELWERT: "AVERAGE", ANZAHL: "COUNT", ANZAHL2: "COUNTA", RUNDEN: "ROUND", SVERWEIS: "VLOOKUP", WVERWEIS: "HLOOKUP",
  UND: "AND", ODER: "OR", NICHT: "NOT", HEUTE: "TODAY", JETZT: "NOW", VERKETTEN: "CONCATENATE", "LÄNGE": "LEN", LINKS: "LEFT", RECHTS: "RIGHT",
  TEIL: "MID", GROSS: "UPPER", KLEIN: "LOWER", WENNFEHLER: "IFERROR", SUMMEWENN: "SUMIF", SUMMEWENNS: "SUMIFS", "ZÄHLENWENN": "COUNTIF",
  "ZÄHLENWENNS": "COUNTIFS", WURZEL: "SQRT", JAHR: "YEAR", MONAT: "MONTH", TAG: "DAY", DATUM: "DATE", VERGLEICH: "MATCH", ZEILE: "ROW",
  SPALTE: "COLUMN", GANZZAHL: "INT", REST: "MOD", POTENZ: "POWER", ISTLEER: "ISBLANK", ISTZAHL: "ISNUMBER", ISTTEXT: "ISTEXT", WAHR: "TRUE", FALSCH: "FALSE",
  MITTELWERTWENN: "AVERAGEIF", "GLÄTTEN": "TRIM", WECHSELN: "SUBSTITUTE", FINDEN: "FIND", SUCHEN: "SEARCH", ABRUNDEN: "ROUNDDOWN", AUFRUNDEN: "ROUNDUP",
  PRODUKT: "PRODUCT", MEDIAN: "MEDIAN", "ZUFALLSZAHL": "RAND", "BEREICH.VERSCHIEBEN": "OFFSET", INDIREKT: "INDIRECT", WOCHENTAG: "WEEKDAY",
};
/** "=SUMME(A1;B2*1,5)" -> "SUM(A1,B2*1.5)": German function names, ";" and decimal commas when the text uses ";". */
export function storedFormula(text: string): string {
  let f = text.startsWith("=") ? text.slice(1) : text;
  const german = f.includes(";");
  let out = "";
  for (let i = 0; i < f.length;) {
    const ch = f[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < f.length) { if (f[j] === '"') { if (f[j + 1] === '"') { j += 2; continue; } break; } j++; }
      out += f.slice(i, j + 1); i = j + 1; continue;
    }
    if (german && ch === ";") { out += ","; i++; continue; }
    if (german && ch === "," && /\d/.test(f[i - 1] ?? "") && /\d/.test(f[i + 1] ?? "")) { out += "."; i++; continue; }
    const m = /^([A-Za-zÄÖÜäöü][A-Za-zÄÖÜäöü0-9.]*)(\(?)/.exec(f.slice(i));
    if (m && !/[A-Za-z0-9_.$]/.test(f[i - 1] ?? " ")) {
      const up = m[1].toUpperCase();
      if (DE_FN[up] && (m[2] === "(" || up === "WAHR" || up === "FALSCH") && !/^[A-Za-z]{1,3}\d+$/.test(m[1])) { out += DE_FN[up] + m[2]; i += m[0].length; continue; }
      out += m[1] + m[2]; i += m[0].length; continue;
    }
    out += ch; i++;
  }
  return out;
}

/* ---------- new row and column numbers to old ones ---------- */
interface Seg { old: number; len: number }
/** Position i of the edited sheet is position toOld(i) of the file as it was read (-1: inserted since). */
export class AxisMap {
  segs: Seg[];
  private len: number;
  /** How many positions the file had when it was read. */
  readonly origLen: number;
  constructor(len = 0, segs?: Seg[], origLen?: number) {
    this.segs = segs ?? (len > 0 ? [{ old: 0, len }] : []);
    this.len = this.segs.reduce((a, s) => a + s.len, 0);
    this.origLen = origLen ?? len;
  }
  get length() { return this.len; }
  clone() { return new AxisMap(0, this.segs.map(s => ({ ...s })), this.origLen); }
  /** True when every old position is still where it was (positions may have been added at the end). */
  get plain(): boolean {
    let p = 0;
    for (const s of this.segs) { if (s.old >= 0) { if (s.old !== p) return false; } p += s.len; }
    return this.segs.reduce((a, s) => a + (s.old >= 0 ? s.len : 0), 0) === this.origLen;
  }
  get identity() { return this.segs.length <= 1 && (this.segs.length === 0 || this.segs[0].old === 0); }
  toOld(i: number): number {
    if (i < 0 || i >= this.len) return -1;
    if (this.segs.length === 1) return this.segs[0].old < 0 ? -1 : this.segs[0].old + i;
    for (const s of this.segs) { if (i < s.len) return s.old < 0 ? -1 : s.old + i; i -= s.len; }
    return -1;
  }
  /** The new position of old position j; -1 when it was deleted. */
  fromOld(j: number): number {
    let p = 0;
    for (const s of this.segs) { if (s.old >= 0 && j >= s.old && j < s.old + s.len) return p + j - s.old; p += s.len; }
    return -1;
  }
  /** Grows to at least n positions with new ones at the end. */
  ensure(n: number) { if (n > this.len) { this.push({ old: -1, len: n - this.len }); this.len = n; } }
  private push(s: Seg) {
    const l = this.segs[this.segs.length - 1];
    if (l && l.old < 0 && s.old < 0) l.len += s.len;
    else if (l && l.old >= 0 && s.old === l.old + l.len) l.len += s.len;
    else this.segs.push(s);
  }
  private split(at: number): number { // segment index starting exactly at `at`
    let p = 0;
    for (let k = 0; k < this.segs.length; k++) {
      const s = this.segs[k];
      if (at === p) return k;
      if (at < p + s.len) {
        const a = at - p;
        this.segs.splice(k, 1, { old: s.old, len: a }, { old: s.old < 0 ? -1 : s.old + a, len: s.len - a });
        return k + 1;
      }
      p += s.len;
    }
    return this.segs.length;
  }
  insert(at: number, n: number) {
    this.ensure(at);
    const k = this.split(at);
    this.segs.splice(k, 0, { old: -1, len: n });
    this.len += n;
    this.merge();
  }
  remove(at: number, n: number) {
    n = Math.min(n, this.len - at);
    if (n <= 0) return;
    const a = this.split(at), b = this.split(at + n);
    this.segs.splice(a, b - a);
    this.len -= n;
    this.merge();
  }
  private merge() {
    const out: Seg[] = [];
    for (const s of this.segs) { if (s.len <= 0) continue; const l = out[out.length - 1]; if (l && ((l.old < 0 && s.old < 0) || (l.old >= 0 && s.old === l.old + l.len))) l.len += s.len; else out.push({ ...s }); }
    this.segs = out;
  }
}

/* ---------- formulas of conditional formats and validations: relative to the first cell of their range ---------- */
function firstCell(sq: string): [number, number] | null {
  const t = sq.split(/\s+/)[0];
  if (!t) return null;
  const a = parseRef(t).a;
  return [a.r ?? 0, a.c ?? 0];
}
/** A formula that is written relative to the top left cell of its range, after rows or columns changed on its own sheet:
 *  relative references keep their distance to that cell, absolute ones move with the rows and columns they point at. */
function reanchor(f: string, own: string, op: Extract<StructOp, { k: "rows" | "cols" }>, tlOld: [number, number], tlNew: [number, number]): string {
  const rows = op.k === "rows", axis = rows ? "r" : "c", d = rows ? tlNew[0] - tlOld[0] : tlNew[1] - tlOld[1];
  return mapRefs(f, r => {
    if (r.prefix !== null && !sameName(unquoteSheet(r.prefix), own)) return refStr(r);
    if (r.a[axis] === null) return refStr(r);
    const absA = rows ? r.a.ar : r.a.ac, b = r.b, absB = b ? (rows ? b.ar : b.ac) : false;
    const bad = () => (r.prefix !== null ? r.prefix + "!" : "") + "#REF!";
    if (b && absA && absB) { const m = applyToRef(r, op); return m ? refStr(m) : bad(); }
    const one = (e: End, abs: boolean): End | null => {
      const i = e[axis]!;
      const j = abs ? moveIdx(i, op.at, op.n, op.del) : i + d;
      return j === null || j < 0 || j !== j ? null : { ...e, [axis]: j };
    };
    const a = one(r.a, absA), bb = b ? one(b, absB) : null;
    return !a || (b && !bb) ? bad() : refStr({ ...r, a, b: bb });
  });
}
/** A formula of a conditional format or validation over the ranges `sq`, after the history; "" for the range when nothing is left of it. */
export function replayAnchored(f: string, sq: string, own: string, ops: readonly StructOp[]): string {
  for (const op of ops) {
    if (op.k === "rename") { f = applyOp(f, own, op); if (sameName(op.from, own)) own = op.to; continue; }
    if (op.k === "dropsheet" || !sameName(op.sheet, own)) { f = applyOp(f, own, op); continue; }
    const tl = firstCell(sq), nsq = shiftSqref(sq, op), tn = firstCell(nsq);
    if (!tl || !tn) return f;
    f = reanchor(f, own, op, tl, tn);
    sq = nsq;
  }
  return f;
}
