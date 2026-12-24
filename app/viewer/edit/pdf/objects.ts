// PDF objects, the lexer that reads them and the serializer that writes them (ISO 32000-1, chapter 7).
// Pure: no DOM, bytes in and out. A dictionary is a Map, an array an Array, null/boolean/number are themselves.
import { localBytes } from "../../../shared/bytes";

export class Name { constructor(public v: string) {} }
/** A string as its raw bytes (text strings are decoded by `textOf`). */
export class Str { constructor(public b: Uint8Array) {} }
export class Ref { constructor(public n: number, public g = 0) {} }
export type Dict = Map<string, PObj>;
export class Stream { constructor(public dict: Dict, public raw: Uint8Array) {} }
export type PObj = null | boolean | number | Name | Str | Ref | PObj[] | Dict | Stream;

export const name = (v: string) => new Name(v);
export const isName = (o: unknown, v?: string): o is Name => o instanceof Name && (v === undefined || o.v === v);
export const isDict = (o: unknown): o is Dict => o instanceof Map;
export const isRef = (o: unknown): o is Ref => o instanceof Ref;
export function dict(o: Record<string, PObj | undefined>): Dict {
  const m: Dict = new Map();
  for (const [k, v] of Object.entries(o)) if (v !== undefined) m.set(k, v);
  return m;
}
export function str(s: string): Str { return new Str(textBytes(s)); }

/** A text string as bytes: ASCII as it is, anything else UTF-16BE with a byte order mark. */
export function textBytes(s: string): Uint8Array {
  let ascii = true;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 126 || s.charCodeAt(i) < 9) { ascii = false; break; }
  if (ascii) return Uint8Array.from(s, c => c.charCodeAt(0));
  const b = new Uint8Array(2 + s.length * 2);
  b[0] = 0xfe; b[1] = 0xff;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[2 + i * 2] = c >> 8; b[3 + i * 2] = c & 255; }
  return b;
}
/** A text string (PDFDocEncoding or UTF-16BE or UTF-8 with BOM) as a JS string. */
export function textOf(o: PObj | undefined): string {
  if (!(o instanceof Str)) return o instanceof Name ? o.v : "";
  const b = o.b;
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) { let s = ""; for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]); return s; }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3));
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s;
}

/* ---------- lexer ---------- */
const WS = new Uint8Array(256), DELIM = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
for (const c of "()<>[]{}/%") DELIM[c.charCodeAt(0)] = 1;
export const isWs = (c: number) => WS[c] === 1;
const isRegular = (c: number) => !WS[c] && !DELIM[c];
const isDigit = (c: number) => c >= 48 && c <= 57;

export class Lexer {
  constructor(public b: Uint8Array, public pos = 0, private end = b.length) {}

  skip() {
    const b = this.b;
    while (this.pos < this.end) {
      const c = b[this.pos];
      if (WS[c]) this.pos++;
      else if (c === 37) { while (this.pos < this.end && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++; }
      else break;
    }
  }
  get eof() { this.skip(); return this.pos >= this.end; }
  /** The next bare word (keyword or number text), without consuming a delimiter. */
  word(): string {
    this.skip();
    const s = this.pos;
    while (this.pos < this.end && isRegular(this.b[this.pos])) this.pos++;
    let t = ""; for (let i = s; i < this.pos; i++) t += String.fromCharCode(this.b[i]);
    return t;
  }
  peekWord(): string { const p = this.pos; const w = this.word(); this.pos = p; return w; }
  startsWith(s: string): boolean {
    this.skip();
    for (let i = 0; i < s.length; i++) if (this.b[this.pos + i] !== s.charCodeAt(i)) return false;
    return true;
  }

  /** One object. Throws on garbage. `n g R` becomes a Ref. */
  object(depth = 0): PObj {
    if (depth > 64) throw new Error("deep");
    this.skip();
    if (this.pos >= this.end) throw new Error("eof");
    const b = this.b, c = b[this.pos];
    if (c === 47) return this.nameTok();
    if (c === 40) return this.litString();
    if (c === 60) {
      if (b[this.pos + 1] === 60) return this.dictTok(depth);
      return this.hexString();
    }
    if (c === 91) {
      this.pos++;
      const a: PObj[] = [];
      for (;;) {
        this.skip();
        if (this.pos >= this.end) break;
        if (b[this.pos] === 93) { this.pos++; break; }
        // a stray closing token ends a damaged array
        if (b[this.pos] === 62 || b[this.pos] === 41 || b[this.pos] === 125) { this.pos++; continue; }
        a.push(this.object(depth + 1));
      }
      return a;
    }
    if (c === 93 || c === 62 || c === 41 || c === 123 || c === 125) throw new Error("bad token");
    const w = this.word();
    if (w === "true") return true;
    if (w === "false") return false;
    if (w === "null") return null;
    const num = numberOf(w);
    if (num !== null) {
      if (Number.isInteger(num) && num >= 0 && /^\d+$/.test(w)) {
        // maybe "n g R"
        const save = this.pos;
        this.skip();
        if (this.pos < this.end && isDigit(b[this.pos])) {
          const g = this.word();
          if (/^\d+$/.test(g)) {
            this.skip();
            if (b[this.pos] === 82 && (this.pos + 1 >= this.end || !isRegular(b[this.pos + 1]))) { this.pos++; return new Ref(num, +g); }
          }
        }
        this.pos = save;
      }
      return num;
    }
    throw new Error("unknown token " + w.slice(0, 20));
  }

  private nameTok(): Name {
    const b = this.b; this.pos++;
    let s = "";
    while (this.pos < this.end && isRegular(b[this.pos])) {
      let c = b[this.pos++];
      if (c === 35 && this.pos + 1 < this.end) {
        const v = parseInt(String.fromCharCode(b[this.pos], b[this.pos + 1]), 16);
        if (!Number.isNaN(v)) { c = v; this.pos += 2; }
      }
      s += String.fromCharCode(c);
    }
    // names are UTF-8 on the wire
    try { if (/[\x80-\xff]/.test(s)) s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, ch => ch.charCodeAt(0))); } catch { /* keep the bytes */ }
    return new Name(s);
  }
  private litString(): Str {
    const b = this.b, out: number[] = [];
    this.pos++;
    let depth = 1;
    while (this.pos < this.end) {
      let c = b[this.pos++];
      if (c === 92) {
        c = b[this.pos++];
        if (c === 110) out.push(10); else if (c === 114) out.push(13); else if (c === 116) out.push(9);
        else if (c === 98) out.push(8); else if (c === 102) out.push(12);
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let k = 0; k < 2 && b[this.pos] >= 48 && b[this.pos] <= 55; k++) v = v * 8 + b[this.pos++] - 48;
          out.push(v & 255);
        } else if (c === 13) { if (b[this.pos] === 10) this.pos++; }
        else if (c === 10) { /* line continuation */ }
        else out.push(c);
        continue;
      }
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return new Str(Uint8Array.from(out));
  }
  private hexString(): Str {
    const b = this.b, out: number[] = [];
    this.pos++;
    let hi = -1;
    while (this.pos < this.end) {
      const c = b[this.pos++];
      if (c === 62) break;
      const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
      if (v < 0) continue;
      if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; }
    }
    if (hi >= 0) out.push(hi * 16);
    return new Str(Uint8Array.from(out));
  }
  private dictTok(depth: number): Dict {
    const b = this.b, d: Dict = new Map();
    this.pos += 2;
    for (;;) {
      this.skip();
      if (this.pos >= this.end) break;
      if (b[this.pos] === 62 && b[this.pos + 1] === 62) { this.pos += 2; break; }
      if (b[this.pos] !== 47) {
        // damaged: skip a token and go on, unless it is the keyword that ends the object
        const save = this.pos, w = this.word();
        if (w === "endobj" || w === "stream") { this.pos = save; break; }
        if (this.pos === save) this.pos++;
        continue;
      }
      const k = this.nameTok().v;
      this.skip();
      if (b[this.pos] === 62 && b[this.pos + 1] === 62) { d.set(k, null); continue; }
      let v: PObj;
      const before = this.pos;
      try { v = this.object(depth + 1); } catch { v = null; if (this.pos === before) this.pos++; }
      d.set(k, v);
    }
    return d;
  }
}

export function numberOf(w: string): number | null {
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) {
    // "--5" and "1.2.3" show up in real files: read what leads
    const m = /^[+-]*(\d*\.?\d*)/.exec(w);
    if (m && m[1] && m[1] !== ".") return (w.startsWith("-") ? -1 : 1) * parseFloat(m[1]);
    return null;
  }
  return parseFloat(w);
}

/* ---------- serializer ---------- */
const enc = new TextEncoder();
export function num(n: number): string {
  if (Number.isInteger(n)) return String(n);
  let s = n.toFixed(4);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}
function nameOut(v: string): string {
  let s = "/";
  for (const c of enc.encode(v)) s += c < 33 || c > 126 || DELIM[c] || c === 35 ? "#" + c.toString(16).padStart(2, "0") : String.fromCharCode(c);
  return s;
}

export class Out {
  private parts: Uint8Array[] = [];
  length = 0;
  put(s: string) { this.bytes(enc.encode(s)); }
  /** Both classic writers use 20-byte rows. With a single LF the space after n or f is significant. */
  xref(offset: number | null, generation = 0) {
    this.put(String(offset ?? 0).padStart(10, "0") + " " + String(generation).padStart(5, "0") + (offset == null ? " f" : " n") + String.fromCharCode(32, 10));
  }
  bytes(b: Uint8Array) { this.parts.push(b); this.length += b.length; }
  done(): Uint8Array {
    const r = new Uint8Array(this.length); let p = 0;
    for (const x of this.parts) { r.set(x, p); p += x.length; }
    return r;
  }
}

export function writeObj(o: PObj, out: Out): void {
  if (o === null) out.put("null");
  else if (typeof o === "boolean") out.put(o ? "true" : "false");
  else if (typeof o === "number") out.put(Number.isFinite(o) ? num(o) : "0");
  else if (o instanceof Name) out.put(nameOut(o.v));
  else if (o instanceof Str) {
    let hexNeeded = false;
    for (const c of o.b) if (c < 32 || c > 126) { hexNeeded = true; break; }
    if (hexNeeded) out.put("<" + Array.from(o.b, c => c.toString(16).padStart(2, "0")).join("") + ">");
    else { let s = "("; for (const c of o.b) s += c === 40 || c === 41 || c === 92 ? "\\" + String.fromCharCode(c) : String.fromCharCode(c); out.put(s + ")"); }
  }
  else if (o instanceof Ref) out.put(`${o.n} ${o.g} R`);
  else if (Array.isArray(o)) { out.put("["); o.forEach((x, i) => { if (i) out.put(" "); writeObj(x, out); }); out.put("]"); }
  else if (o instanceof Stream) {
    const d: Dict = new Map(o.dict); d.set("Length", o.raw.length);
    writeObj(d, out);
    out.put("\nstream\n"); out.bytes(o.raw); out.put("\nendstream");
  }
  else {
    out.put("<<");
    let first = true;
    for (const [k, v] of o) { out.put((first ? "" : " ") + nameOut(k) + " "); first = false; writeObj(v, out); }
    out.put(">>");
  }
}
/** "n g obj ... endobj" for one indirect object. */
export function writeIndirect(n: number, g: number, o: PObj, out: Out): void {
  out.put(`${n} ${g} obj\n`); writeObj(o, out); out.put("\nendobj\n");
}

/* ---------- streams: the filters the reader itself needs (xref streams, object streams) ---------- */
export async function inflate(b: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate");
  const w = ds.writable.getWriter();
  w.write(localBytes(b)).catch(() => {}); w.close().catch(() => {});
  const chunks: Uint8Array[] = []; let n = 0;
  const r = ds.readable.getReader();
  try { for (;;) { const x = await r.read(); if (x.done) break; chunks.push(x.value); n += x.value.length; } }
  catch { /* a damaged tail: keep what was inflated */ }
  const o = new Uint8Array(n); let p = 0;
  for (const c of chunks) { o.set(c, p); p += c.length; }
  return o;
}
export async function deflate(b: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("deflate");
  const w = cs.writable.getWriter();
  w.write(localBytes(b)).catch(() => {}); w.close().catch(() => {});
  const chunks: Uint8Array[] = []; let n = 0;
  const r = cs.readable.getReader();
  for (;;) { const x = await r.read(); if (x.done) break; chunks.push(x.value); n += x.value.length; }
  const o = new Uint8Array(n); let p = 0;
  for (const c of chunks) { o.set(c, p); p += c.length; }
  return o;
}

/** Undoes PNG and TIFF predictors (/Predictor of FlateDecode). */
export function unpredict(data: Uint8Array, predictor: number, columns: number, colors: number, bpc: number): Uint8Array {
  if (predictor < 2) return data;
  const bpp = Math.max(1, Math.ceil(colors * bpc / 8)), row = Math.ceil(colors * bpc * columns / 8);
  if (predictor === 2) {
    if (bpc !== 8) return data;
    const o = Uint8Array.from(data);
    for (let r = 0; r + row <= o.length; r += row) for (let i = bpp; i < row; i++) o[r + i] = (o[r + i] + o[r + i - bpp]) & 255;
    return o;
  }
  const rows = Math.floor(data.length / (row + 1)), o = new Uint8Array(rows * row);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (row + 1)], src = r * (row + 1) + 1, dst = r * row, prev = dst - row;
    for (let i = 0; i < row; i++) {
      const x = data[src + i], a = i >= bpp ? o[dst + i - bpp] : 0, up = r ? o[prev + i] : 0, c = r && i >= bpp ? o[prev + i - bpp] : 0;
      let v = x;
      if (ft === 1) v = x + a;
      else if (ft === 2) v = x + up;
      else if (ft === 3) v = x + ((a + up) >> 1);
      else if (ft === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); }
      o[dst + i] = v & 255;
    }
  }
  return o;
}

export function ascii85(b: Uint8Array): Uint8Array {
  const out: number[] = []; let n = 0, acc = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (isWs(c)) continue;
    if (c === 126) break;
    if (c === 122 && n === 0) { out.push(0, 0, 0, 0); continue; }
    acc = acc * 85 + (c - 33); n++;
    if (n === 5) { out.push((acc >>> 24) & 255, (acc >>> 16) & 255, (acc >>> 8) & 255, acc & 255); n = 0; acc = 0; }
  }
  if (n > 1) { for (let k = n; k < 5; k++) acc = acc * 85 + 84; const t = [(acc >>> 24) & 255, (acc >>> 16) & 255, (acc >>> 8) & 255, acc & 255]; out.push(...t.slice(0, n - 1)); }
  return Uint8Array.from(out);
}
export function asciiHex(b: Uint8Array): Uint8Array {
  const out: number[] = []; let hi = -1;
  for (const c of b) {
    if (c === 62) break;
    const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (v < 0) continue;
    if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; }
  }
  if (hi >= 0) out.push(hi * 16);
  return Uint8Array.from(out);
}
