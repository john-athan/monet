// The PDF reader: classic xref tables, xref streams, hybrid files, /Prev chains, object streams, a rebuild by scanning
// when the xref is wrong, the page tree with inherited attributes, and the AcroForm field tree. Whole file in memory.
import {
  Lexer, Name, Ref, Stream, Str, asciiHex, ascii85, inflate, isDict, isName, textOf, unpredict,
  type Dict, type PObj,
} from "./objects";

export interface XEntry { t: 0 | 1 | 2; a: number; b: number }
export type Box = [number, number, number, number];

export interface PageInfo {
  index: number; ref: Ref; dict: Dict;
  /** the visible box: CropBox clipped to MediaBox, normalised */
  box: Box; media: Box;
  /** the page's own rotation, 0, 90, 180 or 270 */
  rotate: number;
  /** Resources, MediaBox, CropBox and Rotate as the tree gave them (own or inherited), raw */
  inherited: Record<string, PObj>;
}
export type FieldType = "text" | "check" | "radio" | "choice" | "button" | "sig";
export interface Widget { ref: Ref; rect: Box; page: number; /** the "on" state of a checkbox or radio button */ on?: string }
export interface Field {
  ref: Ref; name: string; type: FieldType; value: string; flags: number;
  multiline: boolean; combo: boolean; maxLen: number; da: string;
  options: { value: string; label: string }[];
  widgets: Widget[];
}

export function indexOfAscii(b: Uint8Array, s: string, from = 0, to = b.length): number {
  const n = s.length, c0 = s.charCodeAt(0);
  outer: for (let i = from; i + n <= to; i++) {
    if (b[i] !== c0) continue;
    for (let k = 1; k < n; k++) if (b[i + k] !== s.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}
function lastIndexOfAscii(b: Uint8Array, s: string, from = b.length): number {
  const n = s.length;
  outer: for (let i = Math.min(from, b.length - n); i >= 0; i--) {
    for (let k = 0; k < n; k++) if (b[i + k] !== s.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}

export class PdfDoc {
  xref = new Map<number, XEntry>();
  trailer: Dict = new Map();
  cache = new Map<number, PObj>();
  /** where "%PDF" starts: offsets in the file count from there */
  base = 0;
  encrypted = false;
  rebuilt = false;
  /** the newest section was an xref stream */
  streamSections = false;
  /** the offset the last startxref pointed at (the /Prev of an appended section) */
  lastStart = 0;
  private pageCache: PageInfo[] | null = null;

  constructor(public bytes: Uint8Array) {}

  static async open(bytes: Uint8Array): Promise<PdfDoc> {
    const doc = new PdfDoc(bytes);
    const head = indexOfAscii(bytes, "%PDF-", 0, Math.min(bytes.length, 1024));
    doc.base = Math.max(0, head);
    let ok = false;
    try { await doc.loadXref(); ok = await doc.check(); } catch { ok = false; }
    if (!ok) { doc.reset(); await doc.rebuild(); if (!(await doc.check())) throw new Error("not a readable PDF"); }
    return doc;
  }
  private reset() { this.xref.clear(); this.trailer = new Map(); this.cache.clear(); this.pageCache = null; }

  /** The catalog resolves and has a page tree; a damaged xref fails this. */
  private async check(): Promise<boolean> {
    this.encrypted = this.trailer.has("Encrypt");
    if (!this.encrypted) await this.preloadObjStms();
    const root = this.trailerRoot();
    if (!isDict(root)) return false;
    if (this.encrypted) return true;
    const r = this.get(this.dictGet(root, "Pages"));
    return isDict(r);
  }
  private trailerRoot(): PObj { return this.get(this.trailer.get("Root") ?? null); }
  get catalog(): Dict { const r = this.trailerRoot(); if (!isDict(r)) throw new Error("no catalog"); return r; }

  /* ----- xref ----- */
  private async loadXref() {
    const b = this.bytes;
    const at = lastIndexOfAscii(b, "startxref", b.length);
    if (at < 0) throw new Error("no startxref");
    const lx = new Lexer(b, at + 9);
    const start = Number(lx.word());
    if (!Number.isFinite(start)) throw new Error("bad startxref");
    this.lastStart = start;
    const seen = new Set<number>();
    let off: number | null = start, first = true;
    while (off !== null && off >= 0 && !seen.has(off)) {
      seen.add(off);
      const s = await this.readSection(off);
      if (first) { this.streamSections = s.stream; first = false; }
      for (const [n, e] of s.entries) if (!this.xref.has(n)) this.xref.set(n, e);
      for (const [k, v] of s.trailer) if (!this.trailer.has(k)) this.trailer.set(k, v);
      if (s.xrefStm !== null && !seen.has(s.xrefStm)) {
        seen.add(s.xrefStm);
        const h = await this.readSection(s.xrefStm);
        // the table marks these objects free to hide them from old readers: the stream's entries win over those
        for (const [n, e] of h.entries) if (!this.xref.has(n) || (this.xref.get(n)!.t === 0 && s.entries.get(n)?.t === 0)) this.xref.set(n, e);
      }
      const p = s.trailer.get("Prev");
      off = typeof p === "number" ? p : null;
    }
    if (!this.trailer.has("Root")) throw new Error("no root");
  }

  private async readSection(off: number): Promise<{ entries: Map<number, XEntry>; trailer: Dict; prev: number | null; xrefStm: number | null; stream: boolean }> {
    const b = this.bytes, entries = new Map<number, XEntry>();
    const lx = new Lexer(b, this.base + off);
    lx.skip();
    if (lx.startsWith("xref")) {
      lx.word();
      let trailer: Dict = new Map();
      for (;;) {
        lx.skip();
        if (lx.startsWith("trailer")) { lx.word(); const t = lx.object(); if (isDict(t)) trailer = t; break; }
        let start = Number(lx.word()); const count = Number(lx.word());
        if (!Number.isFinite(start) || !Number.isFinite(count) || count < 0 || count > 1e8) throw new Error("bad subsection");
        for (let i = 0; i < count; i++) {
          const o = Number(lx.word()), g = Number(lx.word()), f = lx.word();
          if (f !== "n" && f !== "f") throw new Error("bad entry");
          // a table that starts at 1 although its first entry is the free head: shift to 0
          if (i === 0 && start === 1 && f === "f" && g === 65535) start = 0;
          const n = start + i;
          if (f === "n") entries.set(n, { t: 1, a: o, b: g }); else entries.set(n, { t: 0, a: 0, b: g });
        }
      }
      const x = trailer.get("XRefStm");
      return { entries, trailer, prev: null, xrefStm: typeof x === "number" ? x : null, stream: false };
    }
    const o = this.parseAt(off);
    if (!o || !(o.obj instanceof Stream) || !isName(o.obj.dict.get("Type"), "XRef")) throw new Error("no xref");
    const st = o.obj, d = st.dict;
    const data = await this.decode(st);
    const W = (d.get("W") as number[]) ?? [1, 2, 1];
    const size = Number(d.get("Size") ?? 0);
    const index = (d.get("Index") as number[]) ?? [0, size];
    const [w0, w1, w2] = W, row = w0 + w1 + w2;
    let p = 0;
    const rd = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + data[p++]; return v; };
    for (let k = 0; k + 1 < index.length; k += 2) {
      for (let i = 0; i < index[k + 1]; i++) {
        if (p + row > data.length) break;
        const t = w0 ? rd(w0) : 1, a = rd(w1), c = rd(w2);
        const n = index[k] + i;
        if (t === 1) entries.set(n, { t: 1, a, b: c });
        else if (t === 2) entries.set(n, { t: 2, a, b: c });
        else entries.set(n, { t: 0, a: 0, b: c });
      }
    }
    return { entries, trailer: d, prev: null, xrefStm: null, stream: true };
  }

  /** Scans the whole file for "n g obj" headers and trailers: the way back from a wrong xref. */
  private async rebuild() {
    this.rebuilt = true;
    const b = this.bytes;
    // latin1 view for the regex: one char per byte
    const s = new TextDecoder("latin1").decode(b);
    const re = /(^|[\r\n \t>\]])(\d{1,10})[ \t\r\n]+(\d{1,5})[ \t\r\n]+obj\b/g;
    let m: RegExpExecArray | null;
    const heads: [number, number][] = [];
    while ((m = re.exec(s))) {
      const n = Number(m[2]), numAt = m.index + m[1].length;
      this.xref.set(n, { t: 1, a: numAt - this.base, b: Number(m[3]) }); // a later copy of an object wins
      heads.push([n, numAt]);
    }
    // trailers: the last one with a Root wins, earlier ones fill in what it lacks
    const tre = /trailer/g;
    const trailers: Dict[] = [];
    while ((m = tre.exec(s))) {
      try { const t = new Lexer(b, m.index + 7).object(); if (isDict(t)) trailers.push(t); } catch { /* damaged trailer */ }
    }
    for (let i = trailers.length - 1; i >= 0; i--) for (const [k, v] of trailers[i]) if (!this.trailer.has(k)) this.trailer.set(k, v);
    // xref streams carry the trailer keys, object streams hold more objects
    const objstms: number[] = [];
    for (const [n, at] of heads) {
      const win = s.slice(at, at + 400);
      if (!/\/(XRef|ObjStm)\b/.test(win)) continue;
      try {
        const o = this.parseAt(at - this.base);
        if (!o || !(o.obj instanceof Stream)) continue;
        const t = o.obj.dict.get("Type");
        if (isName(t, "XRef")) for (const k of ["Root", "Info", "ID", "Encrypt"]) { const v = o.obj.dict.get(k); if (v !== undefined && !this.trailer.has(k)) this.trailer.set(k, v); }
        if (isName(t, "ObjStm")) objstms.push(n);
      } catch { /* skip */ }
    }
    for (const n of objstms) {
      try {
        const st = this.get(new Ref(n)) as Stream;
        const data = await this.decode(st);
        const N = Number(st.dict.get("N") ?? 0), lx = new Lexer(data);
        for (let i = 0; i < N; i++) { const on = Number(lx.word()); lx.word(); if (!this.xref.has(on) || this.xref.get(on)!.t === 0) this.xref.set(on, { t: 2, a: n, b: i }); }
      } catch { /* skip */ }
    }
    if (!this.trailer.has("Root")) {
      for (const [n] of this.xref) {
        const o = this.get(new Ref(n));
        if (isDict(o) && isName(o.get("Type"), "Catalog")) { this.trailer.set("Root", new Ref(n)); break; }
      }
    }
    if (!this.trailer.has("Root")) throw new Error("no root");
    this.lastStart = 0;
  }

  /* ----- objects ----- */
  /** An indirect object at a file offset (relative to the header). */
  parseAt(off: number): { n: number; g: number; obj: PObj } | null {
    const b = this.bytes, at = this.base + off;
    if (at < 0 || at >= b.length) return null;
    const lx = new Lexer(b, at);
    const n = Number(lx.word()), g = Number(lx.word());
    if (lx.word() !== "obj" || !Number.isFinite(n) || !Number.isFinite(g)) return null;
    let obj: PObj;
    try { obj = lx.object(); } catch { obj = null; }
    if (isDict(obj) && lx.peekWord() === "stream") {
      lx.word();
      let p = lx.pos;
      if (b[p] === 13 && b[p + 1] === 10) p += 2; else if (b[p] === 10 || b[p] === 13) p++;
      let len = obj.get("Length");
      if (len instanceof Ref) len = this.get(len) as PObj;
      let end = -1;
      if (typeof len === "number" && len >= 0 && p + len <= b.length) {
        const t = new Lexer(b, p + len);
        if (t.peekWord() === "endstream") end = p + len;
      }
      if (end < 0) {
        const e = indexOfAscii(b, "endstream", p);
        end = e < 0 ? b.length : e;
        if (end > p && b[end - 1] === 10) end--;
        if (end > p && b[end - 1] === 13) end--;
      }
      obj = new Stream(obj, b.subarray(p, end));
    }
    return { n, g, obj };
  }

  /** Resolves references (also chains); anything missing is null. */
  get(o: PObj | undefined): PObj {
    for (let i = 0; i < 16 && o instanceof Ref; i++) o = this.getNum(o.n);
    return o instanceof Ref ? null : o ?? null;
  }
  getNum(n: number): PObj {
    if (this.cache.has(n)) return this.cache.get(n)!;
    const e = this.xref.get(n);
    if (!e || e.t !== 1) return null; // an object in an object stream is in the cache once the streams are preloaded
    const p = this.parseAt(e.a);
    const obj = p && p.n === n ? p.obj : null;
    this.cache.set(n, obj);
    return obj;
  }
  dictGet(d: Dict, k: string): PObj { return this.get(d.get(k)); }
  /** Highest object number in use plus one. */
  get nextNumber(): number {
    let m = Number(this.trailer.get("Size") ?? 0);
    for (const n of this.xref.keys()) if (n + 1 > m) m = n + 1;
    return m;
  }

  private async preloadObjStms() {
    const byStm = new Map<number, number[]>();
    for (const [n, e] of this.xref) if (e.t === 2) { const l = byStm.get(e.a) ?? []; l.push(n); byStm.set(e.a, l); }
    for (const [sn, nums] of byStm) {
      const st = this.getNum(sn);
      if (!(st instanceof Stream)) continue;
      let data: Uint8Array;
      try { data = await this.decode(st); } catch { continue; }
      const N = Number(this.get(st.dict.get("N")) ?? 0), first = Number(this.get(st.dict.get("First")) ?? 0);
      const lx = new Lexer(data), pairs: [number, number][] = [];
      for (let i = 0; i < N; i++) pairs.push([Number(lx.word()), Number(lx.word())]);
      const want = new Set(nums);
      for (let i = 0; i < pairs.length; i++) {
        const [on, oo] = pairs[i];
        if (!want.has(on) || this.xref.get(on)?.a !== sn) continue;
        try { this.cache.set(on, new Lexer(data, first + oo).object()); } catch { this.cache.set(on, null); }
      }
    }
  }

  /** Decodes a stream through the filters the reader knows (Flate with predictors, ASCII85, ASCIIHex). */
  async decode(st: Stream): Promise<Uint8Array> {
    let f = this.get(st.dict.get("Filter") ?? st.dict.get("F")), parms = this.get(st.dict.get("DecodeParms") ?? st.dict.get("DP"));
    const filters = (Array.isArray(f) ? f : f ? [f] : []).map(x => this.get(x));
    const pl = Array.isArray(parms) ? parms.map(x => this.get(x)) : [parms];
    let data = st.raw;
    for (let i = 0; i < filters.length; i++) {
      const fn = (filters[i] as Name).v;
      const dp = pl[i];
      if (fn === "FlateDecode" || fn === "Fl") {
        data = await inflate(data);
        if (isDict(dp)) {
          const g = (k: string, d: number) => { const v = this.get(dp.get(k)); return typeof v === "number" ? v : d; };
          data = unpredict(data, g("Predictor", 1), g("Columns", 1), g("Colors", 1), g("BitsPerComponent", 8));
        }
      } else if (fn === "ASCII85Decode" || fn === "A85") data = ascii85(data);
      else if (fn === "ASCIIHexDecode" || fn === "AHx") data = asciiHex(data);
      else throw new Error("filter " + fn);
    }
    return data;
  }

  /* ----- pages ----- */
  pages(): PageInfo[] {
    if (this.pageCache) return this.pageCache;
    const out: PageInfo[] = [], seen = new Set<number>();
    const walk = (ref: PObj, inh: Record<string, PObj>, depth: number) => {
      if (!(ref instanceof Ref) || seen.has(ref.n) || depth > 40 || out.length > 100000) return;
      seen.add(ref.n);
      const d = this.get(ref);
      if (!isDict(d)) return;
      const here = { ...inh };
      for (const k of ["Resources", "MediaBox", "CropBox", "Rotate"]) if (d.has(k)) here[k] = d.get(k) ?? null;
      const kids = this.get(d.get("Kids"));
      if (Array.isArray(kids) && !isName(d.get("Type"), "Page")) { for (const k of kids) walk(k, here, depth + 1); return; }
      const media = toBox(this.get(here.MediaBox)) ?? [0, 0, 612, 792];
      let box = toBox(this.get(here.CropBox)) ?? media;
      box = [Math.max(box[0], media[0]), Math.max(box[1], media[1]), Math.min(box[2], media[2]), Math.min(box[3], media[3])];
      if (box[2] <= box[0] || box[3] <= box[1]) box = media;
      const r = Number(this.get(here.Rotate) ?? 0);
      out.push({ index: out.length, ref, dict: d, box, media, rotate: ((Math.round((Number.isFinite(r) ? r : 0) / 90) * 90) % 360 + 360) % 360, inherited: here });
    };
    try { walk(this.catalog.get("Pages") ?? null, {}, 0); } catch { /* fall through to the scan */ }
    if (!out.length) {
      // a broken tree: every object that says it is a page, in file order
      const nums = [...this.xref.keys()].sort((a, c) => a - c);
      for (const n of nums) {
        const d = this.getNum(n);
        if (isDict(d) && isName(d.get("Type"), "Page")) {
          const media = toBox(this.get(d.get("MediaBox"))) ?? [0, 0, 612, 792];
          out.push({ index: out.length, ref: new Ref(n, this.xref.get(n)?.b ?? 0), dict: d, box: media, media, rotate: 0, inherited: {} });
        }
      }
    }
    return (this.pageCache = out);
  }
  invalidate() { this.pageCache = null; }

  /* ----- forms ----- */
  acroForm(): Dict | null { const a = this.get(this.catalog.get("AcroForm")); return isDict(a) ? a : null; }

  fields(): Field[] {
    const af = this.acroForm();
    if (!af) return [];
    const pages = this.pages();
    const byAnnot = new Map<number, number>();
    for (const p of pages) {
      const an = this.get(p.dict.get("Annots"));
      if (Array.isArray(an)) for (const a of an) if (a instanceof Ref) byAnnot.set(a.n, p.index);
    }
    const pageOf = (ref: Ref, d: Dict): number => {
      const p = d.get("P");
      if (p instanceof Ref) { const i = pages.findIndex(x => x.ref.n === p.n); if (i >= 0) return i; }
      return byAnnot.get(ref.n) ?? -1;
    };
    const out: Field[] = [], seen = new Set<number>();
    const inhGet = (d: Dict, k: string, inh: Record<string, PObj>) => (d.has(k) ? d.get(k)! : inh[k]);
    const walk = (ref: PObj, prefix: string, inh: Record<string, PObj>, depth: number) => {
      if (!(ref instanceof Ref) || seen.has(ref.n) || depth > 30) return;
      seen.add(ref.n);
      const d = this.get(ref);
      if (!isDict(d)) return;
      const t = this.get(d.get("T"));
      const name = t instanceof Str ? (prefix ? prefix + "." : "") + textOf(t) : prefix;
      const here = { ...inh };
      for (const k of ["FT", "Ff", "V", "DA", "Opt", "MaxLen"]) if (d.has(k)) here[k] = d.get(k)!;
      const kids = this.get(d.get("Kids"));
      const kidList = Array.isArray(kids) ? kids : [];
      const fieldKids = kidList.filter(k => { const kd = this.get(k); return isDict(kd) && kd.has("T"); });
      if (fieldKids.length) { for (const k of fieldKids) walk(k, name, here, depth + 1); return; }
      // terminal: widgets are its kids, or itself
      const widRefs: Ref[] = kidList.filter((k): k is Ref => k instanceof Ref);
      if (!widRefs.length) widRefs.push(ref);
      const ft = (this.get(here.FT) as Name | null)?.v;
      const flags = Number(this.get(here.Ff) ?? 0) || 0;
      let type: FieldType | null = ft === "Tx" ? "text" : ft === "Ch" ? "choice" : ft === "Sig" ? "sig" : ft === "Btn" ? (flags & 65536 ? "button" : flags & 32768 ? "radio" : "check") : null;
      if (!type) return;
      const widgets: Widget[] = [];
      for (const wr of widRefs) {
        const wd = this.get(wr);
        if (!isDict(wd)) continue;
        const rect = toBox(this.get(wd.get("Rect")));
        if (!rect) continue;
        let on: string | undefined;
        if (type === "check" || type === "radio") {
          const ap = this.get(wd.get("AP")), nn = isDict(ap) ? this.get(ap.get("N")) : null;
          if (isDict(nn)) for (const k of nn.keys()) if (k !== "Off") { on = k; break; }
        }
        widgets.push({ ref: wr, rect, page: pageOf(wr, wd), on });
      }
      const v = this.get(here.V);
      const value = v instanceof Name ? v.v : v instanceof Str ? textOf(v) : Array.isArray(v) ? v.map(x => textOf(this.get(x))).join(", ") : "";
      const options: { value: string; label: string }[] = [];
      const opt = this.get(here.Opt);
      if (Array.isArray(opt)) for (const o of opt) {
        const oo = this.get(o);
        if (Array.isArray(oo)) options.push({ value: textOf(this.get(oo[0])), label: textOf(this.get(oo[1] ?? oo[0])) });
        else options.push({ value: textOf(oo), label: textOf(oo) });
      }
      out.push({
        ref, name, type, value, flags, options, widgets,
        multiline: type === "text" && !!(flags & 4096), combo: type === "choice" && !!(flags & 131072),
        maxLen: Number(this.get(here.MaxLen) ?? 0) || 0, da: textOf(this.get(inhGet(d, "DA", here) ?? af.get("DA") ?? null)),
      });
    };
    const fl = this.get(af.get("Fields"));
    if (Array.isArray(fl)) for (const f of fl) walk(f, "", {}, 0);
    return out;
  }
}

export function toBox(o: PObj): Box | null {
  if (!Array.isArray(o) || o.length < 4) return null;
  const v = o.slice(0, 4).map(x => (typeof x === "number" ? x : NaN));
  if (v.some(Number.isNaN)) return null;
  return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
}
