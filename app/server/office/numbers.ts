// The tables of a Numbers file (docs/files.md, "Rendering"): sheet by sheet, table by table, every cell as the text it shows.
// Numbers stores the result of a formula in the cell, so nothing is computed here.
import { general } from "../../viewer/read/numfmt";
import { fields, num, raws, refs, str, sub, type Msg, type Obj } from "./iwa";

const SHEET = 2, TABLE_INFO = 6000, TABLE_MODEL = 6001, TILE = 6002, DATA_LIST = 6005, LIST_SEGMENT = 6011, RICH_TEXT = 6218;
const MAX_ROWS = 1_000_000, MAX_COLS = 1000, MAX_CELLS = 8_000_000;
export type TableOut = { name: string; rows: number; cols: number; row(r: number): string[] };

type Objects = Map<number, Obj>;
const msg = (o: Objects, id: number, type?: number): Msg | null => { const x = o.get(id); return x && (type === undefined || x.type === type) ? fields(x.data) : null; };
const follow = (o: Objects, m: Msg, no: number, type?: number): Msg | null => { const id = refs(m, no)[0]; return id === undefined ? null : msg(o, id, type); };

/** key -> entry of a TableDataList (also of its segments). */
function dataList(o: Objects, store: Msg, no: number): Map<number, Msg> {
  const out = new Map<number, Msg>(), list = follow(o, store, no, DATA_LIST);
  if (!list) return out;
  const add = (m: Msg) => { for (const e of raws(m, 3)) { const x = fields(e); out.set(num(x, 1), x); } };
  add(list);
  for (const id of refs(list, 4)) { const s = msg(o, id, LIST_SEGMENT); if (s) add(s); }
  return out;
}

/* ---------- how a value is shown ---------- */
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const DAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const SYMBOL: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", JPY: "¥" };
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** A Unicode date pattern ("d. MMMM yyyy HH:mm") on a UTC instant; Numbers keeps wall-clock time as if it were UTC. */
function datePattern(d: Date, pattern: string): string {
  const y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate(), h = d.getUTCHours();
  return pattern.slice(0, 80).replace(/'([^']*)'|y+|M+|L+|d+|E+|H+|h+|m+|s+|a+/g, (t, lit: string | undefined) => {
    if (lit !== undefined) return lit || "'";
    const n = t.length;
    switch (t[0]) {
      case "y": return n === 2 ? pad(y % 100) : String(y);
      case "M": case "L": return n >= 4 ? MONTHS[mo] : n === 3 ? MONTHS[mo].slice(0, 3) : pad(mo + 1, n);
      case "d": return pad(day, n);
      case "E": return n >= 4 ? DAYS[d.getUTCDay()] : DAYS[d.getUTCDay()].slice(0, 2);
      case "H": return pad(h, n);
      case "h": return pad(h % 12 || 12, n);
      case "m": return pad(d.getUTCMinutes(), n);
      case "s": return pad(d.getUTCSeconds(), n);
      default: return h < 12 ? "AM" : "PM";
    }
  });
}
function decimal(v: number, places: number, thousands: boolean): string {
  if (places > 15) return thousands ? v.toLocaleString("de-DE", { maximumFractionDigits: 10 }) : general(v);
  return v.toLocaleString("de-DE", { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: thousands });
}
function showNumber(v: number, f: Msg | undefined, currency: boolean): string {
  if (!f) return general(v);
  const type = num(f, 1), places = num(f, 2, 253), thousands = !!num(f, 5);
  if (type === 256) return decimal(v, places, thousands);
  if (type === 257 || currency) { const code = str(f, 3); return `${decimal(v, places > 15 ? 2 : places, thousands)} ${SYMBOL[code] ?? code}`.trim(); }
  if (type === 258) return `${decimal(v * 100, places, thousands)} %`;
  if (type === 263) return v ? "WAHR" : "FALSCH";
  return general(v);
}
const showDate = (seconds: number, f: Msg | undefined): string => {
  const d = new Date(Date.UTC(2001, 0, 1) + Math.round(seconds * 1000));
  if (!Number.isFinite(d.getTime())) return "";
  const p = f ? str(f, 14) : "";
  return datePattern(d, p || (d.getUTCHours() || d.getUTCMinutes() ? "dd.MM.yyyy HH:mm" : "dd.MM.yyyy"));
};
function showDuration(s: number): string {
  const t = Math.round(Math.abs(s));
  return `${s < 0 ? "-" : ""}${Math.floor(t / 3600)}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}`;
}

/** Numbers' 16 byte decimal: a 113 bit coefficient and a power of ten. */
function decimal128(b: Uint8Array, at: number): number {
  const exp = (((b[at + 15] & 0x7f) << 7) | (b[at + 14] >> 1)) - 0x1820;
  let m = b[at + 14] & 1;
  for (let i = 13; i >= 0; i--) m = m * 256 + b[at + i];
  const v = Number(`${m}e${exp}`);
  return b[at + 15] & 0x80 ? -v : v;
}

type Lists = { strings: Map<number, Msg>; rich: Map<number, Msg>; formats: Map<number, Msg> };
/** One stored cell (version 5): type, a set of flags, then the values the flags name, in the order of their bits. */
function cell(o: Objects, b: Uint8Array, at: number, lists: Lists): string {
  if (at + 12 > b.length || b[at] !== 5) return "";
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), type = b[at + 1], flags = dv.getUint32(at + 8, true);
  let p = at + 12, value: number | null = null, seconds: number | null = null, sid: number | null = null, rid: number | null = null;
  const has = (bit: number, size: number) => { if (!(flags & bit)) return false; if (p + size > b.length) throw new Error("numbers: cut cell"); p += size; return true; };
  if (has(0x1, 16)) value = decimal128(b, p - 16);
  if (has(0x2, 8)) value = dv.getFloat64(p - 8, true);
  if (has(0x4, 8)) seconds = dv.getFloat64(p - 8, true);
  if (has(0x8, 4)) sid = dv.getUint32(p - 4, true);
  if (has(0x10, 4)) rid = dv.getUint32(p - 4, true);
  const ids: Record<number, number> = {};
  for (let bit = 0x20; bit <= 0x40000; bit <<= 1) if (has(bit, 4)) ids[bit] = dv.getUint32(p - 4, true);
  const format = (bit: number) => { const e = ids[bit] === undefined ? undefined : lists.formats.get(ids[bit]); return e ? sub(e, 6) ?? undefined : undefined; };
  switch (type) {
    case 2: case 10: return value === null ? "" : showNumber(value, format(type === 10 ? 0x4000 : 0x2000), type === 10);
    case 3: { const e = sid === null ? undefined : lists.strings.get(sid); return e ? str(e, 3) : ""; }
    case 5: return seconds === null ? "" : showDate(seconds, format(0x8000));
    case 6: return value ? "WAHR" : "FALSCH";
    case 7: return value === null ? "" : showDuration(value);
    case 8: return "#FEHLER";
    case 9: {
      const e = rid === null ? undefined : lists.rich.get(rid);
      const payload = e && follow(o, e, 9, RICH_TEXT), storage = payload && follow(o, payload, 1);
      return storage ? raws(storage, 3).map(r => new TextDecoder().decode(r)).join("").replace(/\ufffc/g, "").trim() : "";
    }
    default: return "";
  }
}

let budget = 0;
function table(o: Objects, model: Msg, name: string): TableOut | null {
  const store = sub(model, 4);
  if (!store) return null;
  const rows = Math.min(num(model, 6), MAX_ROWS), cols = Math.min(num(model, 7), MAX_COLS);
  const lists: Lists = { strings: dataList(o, store, 4), rich: dataList(o, store, 17), formats: dataList(o, store, 22) };
  if (!lists.formats.size) lists.formats = dataList(o, store, 11);
  const tiles = sub(store, 3), grid = new Map<number, string[]>();
  if (!tiles) return null;
  const perTile = num(tiles, 2, 256);
  for (const t of raws(tiles, 1)) {
    const entry = fields(t), tile = follow(o, entry, 2, TILE);
    if (!tile) continue;
    for (const r of raws(tile, 5)) {
      const info = fields(r), y = num(entry, 1) * perTile + num(info, 1);
      const buf = raws(info, 6)[0], offs = raws(info, 7)[0], scale = num(info, 8) ? 4 : 1;
      if (!buf || !offs || y >= rows) continue;
      const out: string[] = [];
      for (let c = 0; c < cols && c * 2 + 1 < offs.length; c++) {
        const off = offs[c * 2] | (offs[c * 2 + 1] << 8);
        if (off === 0xffff) continue;
        if (++budget > MAX_CELLS) throw new Error("numbers: too many cells");
        const v = cell(o, buf, off * scale, lists);
        if (!v) continue;
        while (out.length < c) out.push("");
        out[c] = v;
      }
      if (out.length) grid.set(y, out);
    }
  }
  return { name, rows, cols, row: r => grid.get(r) ?? [] };
}

/** Sheet by sheet as the tabs stand in Numbers; a sheet with one table is named after itself. */
export function numbersTables(o: Objects): TableOut[] {
  budget = 0;
  const doc = o.get(1);
  const order = doc?.type === 1 ? refs(fields(doc.data), 1) : [...o].filter(([, x]) => x.type === SHEET).map(([id]) => id);
  const out: TableOut[] = [];
  for (const id of order) {
    const sheet = msg(o, id, SHEET);
    if (!sheet) continue;
    const found: { name: string; model: Msg }[] = [];
    for (const d of refs(sheet, 2)) {
      const info = msg(o, d, TABLE_INFO), model = info && follow(o, info, 2, TABLE_MODEL);
      if (model) found.push({ name: str(model, 8), model });
    }
    for (const f of found) {
      const t = table(o, f.model, found.length > 1 && f.name ? `${str(sheet, 1)}, ${f.name}` : str(sheet, 1) || f.name || "Tabelle");
      if (t) out.push(t);
    }
  }
  if (!order.length || !out.length) throw new Error("numbers: no tables");
  return out;
}
