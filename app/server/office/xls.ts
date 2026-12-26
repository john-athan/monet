// The old binary Excel workbook (BIFF8, and the little of BIFF5 that differs): a stream of records inside an OLE file.
// Formulas carry their last result, which is what is shown.
import { openCfb } from "../../viewer/read/cfb";
import { builtinFormat } from "../../viewer/read/numfmt";
import { unreadable } from "../../viewer/read/util";
import { bool, byCode, german, number } from "./shown";
import type { TableOut } from "./numbers";

const BOF = 0x809, EOF = 0x0a, BOUNDSHEET = 0x85, SST = 0xfc, CONTINUE = 0x3c, FORMAT = 0x41e, XF = 0xe0, DATEMODE = 0x22, FILEPASS = 0x2f;
const LABELSST = 0xfd, LABEL = 0x204, RSTRING = 0xd6, NUMBER = 0x203, RK = 0x27e, MULRK = 0xbd, FORMULA = 0x06, STRING = 0x207, BOOLERR = 0x205;
const MAX_CELLS = 4_000_000, MAX_STRINGS = 2_000_000;
const ERRORS: Record<number, string> = { 0: "#NULL!", 7: "#DIV/0!", 15: "#WERT!", 23: "#BEZUG!", 29: "#NAME?", 36: "#ZAHL!", 42: "#NV" };
const EN_ERRORS: Record<number, string> = { ...ERRORS, 15: "#VALUE!", 23: "#REF!", 36: "#NUM!", 42: "#N/A" };
const latin = new TextDecoder("windows-1252"), wide = new TextDecoder("utf-16le");

type Rec = { id: number; at: number; data: Uint8Array };
function record(b: Uint8Array, at: number): Rec | null {
  if (at + 4 > b.length) return null;
  const id = b[at] | (b[at + 1] << 8), n = b[at + 2] | (b[at + 3] << 8);
  return at + 4 + n <= b.length ? { id, at, data: b.subarray(at + 4, at + 4 + n) } : null;
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** The shared strings run on through CONTINUE records, and a string cut there says anew whether it goes on in 1 or 2 bytes. */
function sharedStrings(chunks: Uint8Array[]): string[] {
  let c = 0, p = 8;
  const total = Math.min(view(chunks[0]).getUint32(4, true), MAX_STRINGS), out: string[] = [];
  const more = () => { while (c < chunks.length && p >= chunks[c].length) { p -= chunks[c].length; c++; } return c < chunks.length; };
  const byte = () => { if (!more()) throw unreadable(); return chunks[c][p++]; };
  const u16 = () => byte() | (byte() << 8);
  const u32 = () => u16() + u16() * 65536;
  while (out.length < total && more()) {
    let n = u16(), flags = byte();
    const runs = flags & 8 ? u16() : 0, ext = flags & 4 ? u32() : 0;
    let s = "";
    while (n > 0) {
      if (p >= chunks[c].length) { c++; p = 0; if (c >= chunks.length) throw unreadable(); flags = (flags & ~1) | (byte() & 1); }
      const w = flags & 1 ? 2 : 1, take = Math.min(n, Math.floor((chunks[c].length - p) / w));
      if (take <= 0) throw unreadable();
      s += (w === 2 ? wide : latin).decode(chunks[c].subarray(p, p + take * w));
      p += take * w; n -= take;
    }
    p += runs * 4 + ext; // formatting runs and phonetics
    out.push(s);
  }
  return out;
}
/** A string inside one record: BIFF8 has a flags byte, BIFF5 is bytes of the code page. */
function text(d: Uint8Array, at: number, len: number, biff8: boolean): string {
  if (!biff8) return latin.decode(d.subarray(at, at + len));
  const flags = d[at];
  let p = at + 1 + (flags & 8 ? 2 : 0) + (flags & 4 ? 4 : 0);
  return flags & 1 ? wide.decode(d.subarray(p, p + len * 2)) : latin.decode(d.subarray(p, p + len));
}
function rk(v: number): number {
  let n: number;
  if (v & 2) n = v >> 2;
  else { const d = new DataView(new ArrayBuffer(8)); d.setUint32(4, (v & 0xfffffffc) >>> 0, true); n = d.getFloat64(0, true); }
  return v & 1 ? n / 100 : n;
}

export function xlsTables(file: Uint8Array): TableOut[] {
  const cfb = openCfb(file), node = cfb.root.kids.get("Workbook") ?? cfb.root.kids.get("Book");
  if (!node) throw unreadable();
  const b = cfb.bytes(node);
  const first = record(b, 0);
  if (!first || first.id !== BOF || first.data.length < 4) throw unreadable();
  const biff8 = view(first.data).getUint16(0, true) === 0x600;
  const sheets: { name: string; at: number }[] = [], codes = new Map<number, string>(), xfs: number[] = [];
  let strings: string[] = [], date1904 = false;
  for (let p = 0, r = record(b, 0); r && r.id !== EOF; r = record(b, p)) {
    p = r.at + 4 + r.data.length;
    const d = r.data, v = view(d);
    if (r.id === FILEPASS) throw unreadable(); // a password
    else if (r.id === DATEMODE && d.length >= 2) date1904 = !!v.getUint16(0, true);
    else if (r.id === BOUNDSHEET && d.length >= 8 && d[5] === 0) sheets.push({ name: text(d, 7, d[6], biff8), at: v.getUint32(0, true) }); // worksheets only
    else if (r.id === FORMAT && d.length >= 4) codes.set(v.getUint16(0, true), biff8 ? text(d, 4, v.getUint16(2, true), true) : text(d, 3, d[2], false));
    else if (r.id === XF && d.length >= 4) xfs.push(v.getUint16(2, true));
    else if (r.id === SST && d.length >= 8) {
      const chunks = [d];
      for (let c = record(b, p); c && c.id === CONTINUE; c = record(b, p)) { chunks.push(c.data); p = c.at + 4 + c.data.length; }
      strings = sharedStrings(chunks);
    }
  }
  const fmts = xfs.map(id => {
    const own = codes.get(id) ?? builtinFormat(id), code = own && own !== "General" ? own : undefined;
    return (n: number) => byCode(n, code, date1904);
  });
  const error = (c: number) => (german() ? ERRORS : EN_ERRORS)[c] ?? (german() ? "#WERT!" : "#VALUE!");
  let cells = 0;
  const out: TableOut[] = [];
  for (const s of sheets.slice(0, 100)) {
    const grid = new Map<number, string[]>();
    let rows = 0, cols = 0, pending: [number, number] | null = null, depth = 0;
    const set = (r: number, c: number, v: string) => {
      if (!v || c > 255) return;
      if (++cells > MAX_CELLS) throw unreadable();
      let row = grid.get(r);
      if (!row) grid.set(r, row = []);
      while (row.length < c) row.push("");
      row[c] = v;
      rows = Math.max(rows, r + 1); cols = Math.max(cols, c + 1);
    };
    const show = (xf: number, n: number) => (fmts[xf] ?? number)(n);
    for (let p = s.at, r = record(b, p); r; r = record(b, p)) {
      p = r.at + 4 + r.data.length;
      const d = r.data, v = view(d);
      if (r.id === BOF) { depth++; continue; } // a chart inside the sheet has records of its own
      if (r.id === EOF) { if (--depth <= 0) break; continue; }
      if (depth !== 1) continue;
      if (r.id === STRING && pending && d.length >= 3) { set(pending[0], pending[1], text(d, 2, v.getUint16(0, true), biff8)); pending = null; continue; }
      if (d.length < 6) continue;
      const y = v.getUint16(0, true), x = v.getUint16(2, true), xf = v.getUint16(4, true);
      if (r.id === LABELSST && d.length >= 10) set(y, x, strings[v.getUint32(6, true)] ?? "");
      else if ((r.id === LABEL || r.id === RSTRING) && d.length >= 8) set(y, x, text(d, 8, v.getUint16(6, true), biff8));
      else if (r.id === NUMBER && d.length >= 14) set(y, x, show(xf, v.getFloat64(6, true)));
      else if (r.id === RK && d.length >= 10) set(y, x, show(xf, rk(v.getInt32(6, true))));
      else if (r.id === MULRK) for (let k = 0, at = 4; at + 6 <= d.length - 2; k++, at += 6) set(y, x + k, show(v.getUint16(at, true), rk(v.getInt32(at + 2, true))));
      else if (r.id === BOOLERR && d.length >= 8) set(y, x, d[7] ? error(d[6]) : bool(d[6]));
      else if (r.id === FORMULA && d.length >= 14) {
        if (v.getUint16(12, true) !== 0xffff) set(y, x, show(xf, v.getFloat64(6, true)));
        else if (d[6] === 0) pending = [y, x]; // the text follows in a STRING record
        else if (d[6] === 1) set(y, x, bool(d[8]));
        else if (d[6] === 2) set(y, x, error(d[8]));
      }
    }
    out.push({ name: s.name, rows, cols, row: k => grid.get(k) ?? [] });
  }
  if (!out.length) throw unreadable();
  return out;
}
