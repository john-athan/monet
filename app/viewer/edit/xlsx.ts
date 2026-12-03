// Writing an edited workbook back (docs/viewer.md, "Editing"): the original sheet XML is read again and rewritten
// guided by the model (the overlay of changed cells and the structure changes). Rows and cells nobody touched are
// copied as the characters they are, so a save of one cell does not rebuild a 2 million cell sheet. Everything goes
// through patchZip, which keeps the stored bytes of every other entry.
import type { Bytes, Workbook, Zip } from "../types";
import { openZip } from "../read/zip";
import { attr, decodeEntities } from "../read/util";
import { patchZip } from "./zipwrite";
import { cellRef, replay, replayAnchored, shiftRel, shiftSqref, sameName, type StructOp } from "./refs";
import { Book, K, type BookSheet, type DefName, type Edit, type EditSheet, type FormulaSource, type Slot } from "./sheetmodel";

/* ---------- small XML helpers ---------- */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escAttr = (s: string) => esc(s).replace(/"/g, "&quot;");
/** Cell text: control characters as _x000D_ like Excel writes them. */
function xmlText(s: string): string {
  return esc(s.replace(/_(x[0-9A-Fa-f]{4}_)/g, "_x005F_$1")).replace(/[\u0000-\u0008\u000b\u000c\u000d\u000e-\u001f￾￿]/g, ch => "_x" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0") + "_");
}
function setAttr(attrs: string, name: string, value: string): string {
  const re = new RegExp(`(\\s)${name}=("[^"]*"|'[^']*')`);
  return re.test(attrs) ? attrs.replace(re, `$1${name}="${escAttr(value)}"`) : attrs + ` ${name}="${escAttr(value)}"`;
}
const dropAttr = (attrs: string, name: string) => attrs.replace(new RegExp(`\\s${name}=("[^"]*"|'[^']*')`), "");
const dec = new TextDecoder(), enc = new TextEncoder();

/* ---------- opening ---------- */
interface Pack { src: Bytes; zip: Zip; sheets: { sheetId: string; rid: string; path: string }[] }
const packs = new WeakMap<Book, Pack>();

const sheetPath = (target: string) => {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const p of ("xl/" + target).split("/")) { if (p === "..") out.pop(); else if (p !== ".") out.push(p); }
  return out.join("/");
};

/** All formulas (or the wanted ones) of one sheet's XML, shared formulas expanded: old row * K + old column -> text. */
export function formulasOf(xml: string, want?: Set<number>): Map<number, string> {
  const out = new Map<number, string>(), masters = new Map<string, { f: string; r: number; c: number }>();
  for (let i = xml.indexOf("<f"); i >= 0; i = xml.indexOf("<f", i + 2)) {
    const nx = xml[i + 2];
    if (nx !== " " && nx !== ">" && nx !== "/") continue;
    const cs = xml.lastIndexOf("<c ", i);
    if (cs < 0) continue;
    const ce = xml.indexOf(">", cs), ref = attr(xml.slice(cs + 2, ce), "r");
    const pos = ref ? /^([A-Za-z]+)(\d+)$/.exec(ref) : null;
    if (!pos) continue;
    const c = colLetters2(pos[1]), r = +pos[2] - 1;
    const fe = xml.indexOf(">", i), fattrs = xml.slice(i + 2, fe), self = xml[fe - 1] === "/";
    let text = self ? "" : decodeEntities(xml.slice(fe + 1, xml.indexOf("</f>", fe)));
    if (attr(fattrs, "t") === "shared") {
      const si = attr(fattrs, "si") ?? "";
      if (text) masters.set(si, { f: text, r, c });
      else { const m = masters.get(si); text = m ? shiftRel(m.f, r - m.r, c - m.c) : ""; }
    }
    if (!want || want.has(r * K + c)) out.set(r * K + c, text);
    if (want && out.size >= want.size) break;
  }
  return out;
}
function colLetters2(s: string): number { let c = 0; for (let i = 0; i < s.length; i++) c = c * 26 + (s.charCodeAt(i) & 31); return c - 1; }

/** The editing model of a workbook, from the zip's workbook part; null when it cannot be read. */
export async function openBook(src: Bytes, wb: Workbook): Promise<Book | null> {
  const zip = await openZip(src);
  if (!zip) return null;
  const wbXml = await zip.text("xl/workbook.xml"), relsXml = (await zip.text("xl/_rels/workbook.xml.rels")) ?? "";
  if (!wbXml) return null;
  const rels = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/>/g)) rels.set(attr(m[0], "Id") ?? "", attr(m[0], "Target") ?? "");
  const metas: Pack["sheets"] = [], names: { name: string; hidden: boolean }[] = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/>/g)) {
    const rid = attr(m[0], "r:id") ?? attr(m[0], "id") ?? "";
    metas.push({ sheetId: attr(m[0], "sheetId") ?? "", rid, path: sheetPath(rels.get(rid) ?? "") });
    names.push({ name: attr(m[0], "name") ?? "", hidden: /hidden/i.test(attr(m[0], "state") ?? "") });
  }
  if (!metas.length || metas.length !== wb.sheets.length) return null;
  const formulas: FormulaSource = {
    async load(orig, want) { const t = await zip.text(metas[orig].path); return t ? formulasOf(t, want) : new Map(); },
  };
  const book = new Book("xlsx", { sheets: names, date1904: /<workbookPr\b[^>]*date1904="(1|true)"/.test(wbXml), active: wb.active, formulas });
  const defs: DefName[] = [];
  for (const m of wbXml.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)) {
    const loc = attr(m[1], "localSheetId");
    defs.push({ name: attr(m[1], "name") ?? "", attrs: dropAttr(dropAttr(m[1], "name"), "localSheetId"), text: decodeEntities(m[2]), local: loc !== undefined ? book.sheets[+loc] ?? null : null });
  }
  book.names = defs;
  packs.set(book, { src, zip, sheets: metas });
  return book;
}

/* ---------- the sheet XML ---------- */
const SHEET_TEMPLATE = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';

function editCellXml(e: Edit, r: number, c: number): string {
  const ref = cellRef(r, c), s = e.xf ? ` s="${e.xf}"` : "";
  switch (e.t) {
    case "n": return `<c r="${ref}"${s}><v>${String(e.n)}</v></c>`;
    case "s": return `<c r="${ref}"${s} t="inlineStr"><is><t${/^\s|\s$|[\n\r]/.test(e.s) ? ' xml:space="preserve"' : ""}>${xmlText(e.s)}</t></is></c>`;
    case "f": return `<c r="${ref}"${s}><f>${esc(e.f)}</f></c>`;
    case "b": return `<c r="${ref}"${s} t="b"><v>${e.b ? 1 : 0}</v></c>`;
    default: return `<c r="${ref}"${s}/>`;
  }
}

/** ops of one sheet's own rows and columns, with the sheet's name followed through renames, applied to a range list. */
function replaySq(sq: string, own: string, ops: readonly StructOp[]): string {
  for (const op of ops) {
    if (op.k === "rename") { if (sameName(op.from, own)) own = op.to; }
    else if (op.k !== "dropsheet" && sameName(op.sheet, own)) { sq = shiftSqref(sq, op); if (!sq) return ""; }
  }
  return sq;
}
const unesc = decodeEntities;

interface CellTok { start: number; end: number; col: number; attrs: string; inner: string }
function cellsOf(row: string, from: number): CellTok[] {
  const out: CellTok[] = [];
  let next = 0;
  for (let p = row.indexOf("<c", from); p >= 0; p = row.indexOf("<c", p + 2)) {
    const nx = row[p + 2];
    if (nx !== " " && nx !== ">" && nx !== "/") continue;
    const e = row.indexOf(">", p), self = row[e - 1] === "/";
    const end = self ? e + 1 : row.indexOf("</c>", e) + 4;
    const attrs = row.slice(p + 2, self ? e - 1 : e);
    const ref = attr(attrs, "r"), m = ref ? /^([A-Za-z]+)/.exec(ref) : null;
    const col = m ? colLetters2(m[1]) : next;
    next = col + 1;
    out.push({ start: p, end, col, attrs, inner: self ? "" : row.slice(e + 1, end - 4) });
    p = end - 2;
  }
  return out;
}

interface Plan { book: Book; slot: BookSheet; m: EditSheet | null }

/** The sheet XML after the edits. Returns the input itself when nothing needs to change. */
export function rewriteSheet(xml: string, pl: Plan): string {
  const { book, slot, m } = pl, ops = book.history, own = slot.origName;
  const fx = ops.length > 0;
  const rowPlain = !m || m.rowMap.plain, colPlain = !m || m.colMap.plain;
  const structural = !rowPlain || !colPlain;
  const ovRows = new Map<number, [number, Slot][]>();
  if (m) {
    for (const [key, s] of m.ov) { const r = Math.floor(key / K), c = key % K; let l = ovRows.get(r); if (!l) ovRows.set(r, l = []); l.push([c, s]); }
    for (const l of ovRows.values()) l.sort((a, b) => a[0] - b[0]);
  }
  const hasShared = xml.includes('t="shared"');
  const expandShared = hasShared && (structural || fx || ovRows.size > 0);
  const colsChanged = !!m && (!colPlain || m.colWSet.size > 0);
  if (!m?.touched && !fx && !structural) return xml;

  // split around sheetData
  const sd = xml.indexOf("<sheetData");
  if (sd < 0) return xml;
  const sdTagEnd = xml.indexOf(">", sd);
  const selfSd = xml[sdTagEnd - 1] === "/";
  const sdClose = selfSd ? -1 : xml.lastIndexOf("</sheetData>");
  let prefix = xml.slice(0, sd);
  const inner = selfSd ? "" : xml.slice(sdTagEnd + 1, sdClose);
  let suffix = selfSd ? xml.slice(sdTagEnd + 1) : xml.slice(sdClose + "</sheetData>".length);

  /* ----- rows ----- */
  const parts: string[] = [];
  const freshRows = [...ovRows.keys()].filter(r => ovRows.get(r)!.some(x => x[1])).sort((a, b) => a - b);
  let fp = 0;
  const masters = new Map<string, { f: string; r: number; c: number }>();
  const rewriteFormula = (cell: CellTok, oldRow: number): string => {
    const fm = /<f(\s[^>]*?)?(\/>|>([\s\S]*?)<\/f>)/.exec(cell.inner);
    if (!fm) return cell.inner;
    let fattrs = fm[1] ?? "", text = fm[2] === "/>" ? "" : unesc(fm[3] ?? "");
    const shared = attr(fattrs, "t") === "shared";
    if (shared) {
      const si = attr(fattrs, "si") ?? "";
      if (text) masters.set(si, { f: text, r: oldRow, c: cell.col });
      else { const mm = masters.get(si); text = mm ? shiftRel(mm.f, oldRow - mm.r, cell.col - mm.c) : ""; }
      fattrs = dropAttr(dropAttr(dropAttr(fattrs, "t"), "ref"), "si");
    } else if (attr(fattrs, "t") === "array" && attr(fattrs, "ref") && m) {
      const q = replaySq(attr(fattrs, "ref")!, own, ops);
      fattrs = q ? setAttr(fattrs, "ref", q) : dropAttr(fattrs, "ref");
    }
    const nt = fx ? replay(text, own, ops) : text;
    if (!shared && nt === text) return cell.inner;
    return cell.inner.slice(0, fm.index) + `<f${fattrs}>${esc(nt)}</f>` + cell.inner.slice(fm.index + fm[0].length);
  };
  const freshRow = (r: number): string => {
    const cells = ovRows.get(r)!.filter(x => x[1]).map(x => editCellXml(x[1]!, r, x[0]));
    return cells.length ? `<row r="${r + 1}">${cells.join("")}</row>` : "";
  };
  let seq = -1;
  for (let p = inner.indexOf("<row"); p >= 0;) {
    const nx = inner[p + 4];
    if (nx !== " " && nx !== ">" && nx !== "/") { p = inner.indexOf("<row", p + 4); continue; }
    const te = inner.indexOf(">", p), selfRow = inner[te - 1] === "/";
    const end = selfRow ? te + 1 : inner.indexOf("</row>", te) + 6;
    let rattrs = inner.slice(p + 4, selfRow ? te - 1 : te);
    const ra = attr(rattrs, "r"), oldRow = ra ? +ra - 1 : seq + 1;
    seq = oldRow;
    const rowXml = inner.slice(p, end);
    const nextP = inner.indexOf("<row", end);
    const hasF = rowXml.includes("<f");
    const newRow = rowPlain ? oldRow : m!.rowMap.fromOld(oldRow);
    const rowOv = newRow >= 0 ? ovRows.get(newRow) : undefined;
    const needsF = hasF && (fx || expandShared);
    if (newRow < 0) {
      // a deleted row still holds shared formula masters
      if (expandShared && hasF) for (const c of cellsOf(rowXml, te - p + 1)) if (c.inner.includes("<f")) rewriteFormula(c, oldRow);
      p = nextP; continue;
    }
    // rows that exist only in the overlay come first
    while (fp < freshRows.length && freshRows[fp] < newRow) { const x = freshRow(freshRows[fp++]); if (x) parts.push(x); }
    if (rowOv) { const k = freshRows.indexOf(newRow, fp); if (k >= 0) freshRows.splice(k, 1); }
    if (newRow === oldRow && colPlain && !rowOv && !needsF) { parts.push(rowXml); p = nextP; continue; }
    // cells of the row, moved, formulas rewritten, the overlay put on top
    const byCol = new Map<number, string>();
    for (const c of selfRow ? [] : cellsOf(rowXml, te - p + 1)) {
      const nc = colPlain ? c.col : m!.colMap.fromOld(c.col);
      const inn = c.inner.includes("<f") && (expandShared || fx) ? rewriteFormula(c, oldRow) : c.inner;
      if (nc < 0) continue;
      const refS = cellRef(newRow, nc);
      const a = attr(c.attrs, "r") !== undefined ? setAttr(c.attrs, "r", refS) : ` r="${refS}"` + c.attrs;
      byCol.set(nc, inn ? `<c${a}>${inn}</c>` : `<c${a}/>`);
    }
    if (rowOv) for (const [c, sl] of rowOv) { if (sl) byCol.set(c, editCellXml(sl, newRow, c)); else byCol.delete(c); }
    rattrs = dropAttr(rattrs, "spans");
    rattrs = attr(rattrs, "r") !== undefined ? setAttr(rattrs, "r", String(newRow + 1)) : ` r="${newRow + 1}"` + rattrs;
    const body = [...byCol.keys()].sort((x, y) => x - y).map(k => byCol.get(k)!).join("");
    parts.push(body ? `<row${rattrs}>${body}</row>` : `<row${rattrs}/>`);
    p = nextP;
  }
  while (fp < freshRows.length) { const x = freshRow(freshRows[fp++]); if (x) parts.push(x); }
  const newInner = parts.join("");

  /* ----- the part before sheetData ----- */
  if (m) {
    const maxR = Math.max(m.usedRows, 1), maxC = Math.max(m.usedCols, 1);
    prefix = prefix.replace(/<dimension\b[^>]*\/>/, `<dimension ref="A1:${cellRef(maxR - 1, maxC - 1)}"/>`);
    if (colsChanged) prefix = rewriteCols(prefix, m);
    if (structural) prefix = rewriteViews(prefix, m);
  }

  /* ----- the part after it ----- */
  if (m && structural) {
    const merges = m.merges.map(x => `<mergeCell ref="${cellRef(x.r0, x.c0)}:${cellRef(x.r1, x.c1)}"/>`).join("");
    const el = merges ? `<mergeCells count="${m.merges.length}">${merges}</mergeCells>` : "";
    if (/<mergeCells\b/.test(suffix)) suffix = suffix.replace(/<mergeCells\b[^>]*\/>|<mergeCells\b[\s\S]*?<\/mergeCells>/, el);
  }
  if (fx) suffix = rewriteTail(suffix, own, ops);

  return prefix + (newInner ? `<sheetData>${newInner}</sheetData>` : "<sheetData/>") + suffix;
}

/** <cols>: the file's ranges moved along with their columns, the widths the user set on top. */
function rewriteCols(prefix: string, m: EditSheet): string {
  type A = Record<string, string>;
  const per = new Map<number, A>();
  const old = /<cols>([\s\S]*?)<\/cols>/.exec(prefix);
  if (old) {
    for (const x of old[1].matchAll(/<col\b([^>]*?)\/?>/g)) {
      const mn = +(attr(x[1], "min") ?? 0) - 1, mx = Math.min(+(attr(x[1], "max") ?? 0) - 1, 16383);
      const a: A = {};
      for (const y of x[1].matchAll(/([\w:]+)=("([^"]*)"|'([^']*)')/g)) if (y[1] !== "min" && y[1] !== "max") a[y[1]] = y[3] ?? y[4];
      for (let k = Math.max(mn, 0); k <= mx; k++) { const nc = m.colMap.plain ? k : m.colMap.fromOld(k); if (nc >= 0) per.set(nc, a); }
    }
  }
  for (const [c, px] of m.colWSet) {
    const a: A = { ...(per.get(c) ?? {}) };
    a.width = String(Math.round(px / 7 * 256) / 256); a.customWidth = "1"; delete a.hidden;
    per.set(c, a);
  }
  const keys = [...per.keys()].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < keys.length;) {
    let j = i; const a = per.get(keys[i])!, sig = JSON.stringify(a);
    while (j + 1 < keys.length && keys[j + 1] === keys[j] + 1 && JSON.stringify(per.get(keys[j + 1])) === sig) j++;
    out.push(`<col min="${keys[i] + 1}" max="${keys[j] + 1}"${Object.entries(a).map(([k, v]) => ` ${k}="${escAttr(v)}"`).join("")}/>`);
    i = j + 1;
  }
  const el = out.length ? `<cols>${out.join("")}</cols>` : "";
  return old ? prefix.replace(old[0], () => el) : prefix + el;
}

/** Frozen panes follow their rows and columns; the selection and scroll position of the file are dropped. */
function rewriteViews(prefix: string, m: EditSheet): string {
  prefix = prefix.replace(/<selection\b[^>]*\/>/g, "").replace(/(<sheetView\b[^>]*?)\s+topLeftCell="[^"]*"/, "$1");
  return prefix.replace(/<pane\b[^>]*\/>/, () => {
    const { rows, cols } = m.frozen;
    if (!rows && !cols) return "";
    const pane = rows && cols ? "bottomRight" : rows ? "bottomLeft" : "topRight";
    return `<pane${cols ? ` xSplit="${cols}"` : ""}${rows ? ` ySplit="${rows}"` : ""} topLeftCell="${cellRef(rows, cols)}" activePane="${pane}" state="frozen"/>`;
  });
}

/** Everything behind sheetData that holds a range or a formula: moved along, or dropped when nothing is left of it. */
function rewriteTail(s: string, own: string, ops: readonly StructOp[]): string {
  const fmla = (f: string, sq: string) => esc(replayAnchored(unesc(f), sq, own, ops));
  s = s.replace(/<conditionalFormatting\b([^>]*)>([\s\S]*?)<\/conditionalFormatting>/g, (all, a: string, body: string) => {
    const sq = attr(a, "sqref"); if (sq === undefined) return all;
    const n = replaySq(sq, own, ops); if (!n) return "";
    return `<conditionalFormatting${setAttr(a, "sqref", n)}>${body.replace(/<formula>([\s\S]*?)<\/formula>/g, (_x, f: string) => `<formula>${fmla(f, sq)}</formula>`)}</conditionalFormatting>`;
  });
  let kept = 0, any = false;
  s = s.replace(/<dataValidation\b([^>]*?)(\/>|>([\s\S]*?)<\/dataValidation>)/g, (all, a: string, tail: string, body?: string) => {
    any = true;
    const sq = attr(a, "sqref"); if (sq === undefined) { kept++; return all; }
    const n = replaySq(sq, own, ops); if (!n) return "";
    kept++;
    const b = (body ?? "").replace(/<(formula[12])>([\s\S]*?)<\/\1>/g, (_x, t: string, f: string) => `<${t}>${fmla(f, sq)}</${t}>`);
    return `<dataValidation${setAttr(a, "sqref", n)}>${b}</dataValidation>`;
  });
  if (any) s = kept ? s.replace(/(<dataValidations\b[^>]*?)\scount="\d+"/, `$1 count="${kept}"`) : s.replace(/<dataValidations\b[^>]*>\s*<\/dataValidations>/, "");
  s = s.replace(/<hyperlink\b([^>]*?)\/>/g, (all, a: string) => {
    const ref = attr(a, "ref"); if (ref === undefined) return all;
    const n = replaySq(ref, own, ops); if (!n) return "";
    let out = setAttr(a, "ref", n);
    const loc = attr(out, "location"); if (loc) out = setAttr(out, "location", replay(loc, own, ops));
    return `<hyperlink${out}/>`;
  });
  s = s.replace(/<autoFilter\b([^>]*?)(\/>|>[\s\S]*?<\/autoFilter>)/g, (all, a: string) => {
    const ref = attr(a, "ref"); if (ref === undefined) return all;
    const n = replaySq(ref, own, ops); if (!n) return "";
    return all.replace(/^<autoFilter\b[^>]*?(\/?>)/, `<autoFilter${setAttr(a, "ref", n)}$1`);
  });
  s = s.replace(/<(ignoredError|protectedRange)\b([^>]*?)\/>/g, (all, t: string, a: string) => {
    const sq = attr(a, "sqref"); if (sq === undefined) return all;
    const n = replaySq(sq, own, ops); return n ? `<${t}${setAttr(a, "sqref", n)}/>` : "";
  });
  const x14 = (tag: string) => new RegExp(`<x14:${tag}\\b[^>]*>[\\s\\S]*?<\\/x14:${tag}>`, "g");
  for (const tag of ["conditionalFormatting", "dataValidation"]) {
    s = s.replace(x14(tag), (all: string) => {
      let gone = false, sq0 = "";
      const out = all.replace(/<xm:sqref>([\s\S]*?)<\/xm:sqref>/, (_x, q: string) => { sq0 = unesc(q); const n = replaySq(sq0, own, ops); if (!n) gone = true; return `<xm:sqref>${esc(n)}</xm:sqref>`; });
      return gone ? "" : out.replace(/<xm:f>([\s\S]*?)<\/xm:f>/g, (_x, f: string) => `<xm:f>${fmla(f, sq0)}</xm:f>`);
    });
  }
  return s;
}

/* ---------- styles: the xfs typing dates and percentages derived ---------- */
function patchStyles(xml: string, book: Book): string {
  if (!book.derived.length) return xml;
  const m = /(<cellXfs\b[^>]*>)([\s\S]*?)(<\/cellXfs>)/.exec(xml);
  if (!m) return xml;
  const xfs = [...m[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map(x => x[0]);
  const add = book.derived.map(d => {
    let x = xfs[d.xf] ?? "<xf/>";
    x = x.replace(/^<xf\b([^>]*?)(\/?>)/, (_a, at: string, close: string) => `<xf${setAttr(setAttr(at, "numFmtId", String(d.numFmtId)), "applyNumberFormat", "1")}${close}`);
    return x;
  });
  const head = m[1].replace(/\scount="\d+"/, ` count="${xfs.length + add.length}"`);
  return xml.replace(m[0], head + m[2] + add.join("") + m[3]);
}

/* ---------- saving ---------- */
export async function saveXlsx(book: Book): Promise<Uint8Array> {
  const pack = packs.get(book);
  if (!pack) throw new Error("Diese Datei lässt sich nicht schreiben.");
  const { zip, src } = pack;
  const changes = new Map<string, Uint8Array | null>();
  const put = (name: string, text: string) => changes.set(name, enc.encode(text));
  const ops = book.history;

  // sheet parts
  const usedPaths = new Set(zip.entries.keys());
  const newPath = () => { let n = 1; while (usedPaths.has(`xl/worksheets/sheet${n}.xml`)) n++; const p = `xl/worksheets/sheet${n}.xml`; usedPaths.add(p); return p; };
  const keptOrig = new Set(book.sheets.map(s => s.orig));
  const meta = new Map<BookSheet, { sheetId: string; rid: string; path: string }>();
  let maxId = 0, maxRid = 0;
  for (const s of pack.sheets) maxId = Math.max(maxId, +s.sheetId || 0);
  const relsText = (await zip.text("xl/_rels/workbook.xml.rels")) ?? "";
  for (const mm of relsText.matchAll(/\bId="rId(\d+)"/g)) maxRid = Math.max(maxRid, +mm[1]);
  const added: { slot: BookSheet; rid: string; path: string }[] = [];
  for (const s of book.sheets) {
    if (s.orig >= 0) { meta.set(s, pack.sheets[s.orig]); continue; }
    const mt = { sheetId: String(++maxId), rid: "rId" + (++maxRid), path: newPath() };
    meta.set(s, mt); added.push({ slot: s, rid: mt.rid, path: mt.path });
  }
  for (const s of book.sheets) {
    const mt = meta.get(s)!, m = s.model;
    if (s.orig < 0) { put(mt.path, rewriteSheet(SHEET_TEMPLATE, { book, slot: s, m })); continue; }
    if (!m?.touched && !ops.length) continue;
    const xml = await zip.text(mt.path);
    if (!xml) continue;
    const out = rewriteSheet(xml, { book, slot: s, m });
    if (out !== xml) put(mt.path, out);
  }
  const removed: string[] = [];
  pack.sheets.forEach((s, i) => { if (!keptOrig.has(i)) { removed.push(s.path); changes.set(s.path, null); changes.set(s.path.replace(/([^/]+)$/, "_rels/$1.rels"), null); } });

  // charts mention cells and sheets by name too
  if (ops.length) {
    for (const name of zip.entries.keys()) {
      if (!/^xl\/charts\/chart[^/]*\.xml$/.test(name)) continue;
      const t = await zip.text(name);
      if (!t || !t.includes("<c:f>")) continue;
      const o = t.replace(/<c:f>([\s\S]*?)<\/c:f>/g, (_x, f: string) => `<c:f>${esc(replay(unesc(f), "", ops))}</c:f>`);
      if (o !== t) put(name, o);
    }
  }

  // styles
  if (book.derived.length) { const st = await zip.text("xl/styles.xml"); if (st) put("xl/styles.xml", patchStyles(st, book)); }

  // workbook.xml
  let wb = (await zip.text("xl/workbook.xml")) ?? "";
  const rp = /<sheet\b[^>]*?\s(\w+):id=/.exec(wb)?.[1] ?? "r";
  const sheetsEl = "<sheets>" + book.sheets.map(s => {
    const mt = meta.get(s)!;
    return `<sheet name="${escAttr(s.name)}" sheetId="${mt.sheetId}"${s.hidden ? ' state="hidden"' : ""} ${rp}:id="${mt.rid}"/>`;
  }).join("") + "</sheets>";
  wb = wb.replace(/<sheets>[\s\S]*?<\/sheets>/, () => sheetsEl);
  const namesEl = book.names.length ? "<definedNames>" + book.names.map(n => `<definedName name="${escAttr(n.name)}"${n.local ? ` localSheetId="${book.sheets.indexOf(n.local)}"` : ""}${n.attrs}>${esc(n.text)}</definedName>`).join("") + "</definedNames>" : "";
  if (/<definedNames>/.test(wb)) wb = wb.replace(/<definedNames>[\s\S]*?<\/definedNames>/, () => namesEl);
  else if (namesEl) wb = wb.replace("</sheets>", () => "</sheets>" + namesEl);
  if (/<calcPr\b/.test(wb)) wb = wb.replace(/<calcPr\b([^>]*?)\/>/, (_a, at: string) => `<calcPr${setAttr(at, "fullCalcOnLoad", "1")}/>`);
  else {
    const after = ["</definedNames>", "</externalReferences>", "</functionGroups>", "</sheets>"].find(t => wb.includes(t)) ?? "</sheets>";
    wb = wb.replace(after, () => after + '<calcPr fullCalcOnLoad="1"/>');
  }
  const act = book.sheets.findIndex(s => s.orig === book.origActive);
  wb = wb.replace(/(<workbookView\b[^>]*?\s)activeTab="\d+"/, `$1activeTab="${Math.max(act, 0)}"`);
  put("xl/workbook.xml", wb);

  // relationships and content types: new sheets in, deleted ones and the calc chain out
  let rels = relsText;
  rels = rels.replace(/<Relationship\b[^>]*\/>/g, x => {
    const target = attr(x, "Target") ?? "", ty = attr(x, "Type") ?? "";
    if (/calcChain$/.test(ty)) return "";
    return removed.includes(sheetPath(target)) ? "" : x;
  });
  rels = rels.replace("</Relationships>", () => added.map(a => `<Relationship Id="${a.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${a.path.replace(/^xl\//, "")}"/>`).join("") + "</Relationships>");
  put("xl/_rels/workbook.xml.rels", rels);
  if (zip.entries.has("xl/calcChain.xml")) changes.set("xl/calcChain.xml", null);
  let ct = (await zip.text("[Content_Types].xml")) ?? "";
  ct = ct.replace(/<Override\b[^>]*\/>/g, x => {
    const pn = (attr(x, "PartName") ?? "").replace(/^\//, "");
    return pn === "xl/calcChain.xml" || removed.includes(pn) ? "" : x;
  });
  ct = ct.replace("</Types>", () => added.map(a => `<Override PartName="/${a.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + "</Types>");
  put("[Content_Types].xml", ct);
  return patchZip(src, zip, changes);
}
