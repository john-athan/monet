// docx into the reading view's blocks: word/document.xml streamed through a hand written scanner, with styles,
// numbering and relationships read first (they are small). Only what a reader sees: no layout, no fields' code.
import type { Block, Bytes, Doc, Run, Zip } from "../types";
import { Reporter, Slicer, XmlScanner, attr, decodeEntities, scanAll, throwIfAborted, unreadable, type XmlHandler } from "./util";
import { openZip } from "./zip";
import { localBytes } from "../../shared/bytes";

export type PStyle = Extract<Block, { t: "p" }>["style"];
type Align = NonNullable<Extract<Block, { t: "p" }>["align"]>;

/* ---------- styles.xml ---------- */
export interface StyleDef { id: string; type: string; name: string; basedOn?: string; outline?: number; numId?: string; ilvl?: number; b?: boolean; i?: boolean; u?: boolean; s?: boolean; color?: string }
export function parseStyles(xml: string | null): Map<string, StyleDef> {
  const m = new Map<string, StyleDef>();
  if (!xml) return m;
  let cur: StyleDef | null = null, inPPr = false, inNum = false;
  scanAll(xml, {
    open(name, a) {
      if (name === "w:style") cur = { id: attr(a, "w:styleId") ?? "", type: attr(a, "w:type") ?? "paragraph", name: "" };
      else if (!cur) return;
      else if (name === "w:name") cur.name = (attr(a, "w:val") ?? "").toLowerCase();
      else if (name === "w:basedOn") cur.basedOn = attr(a, "w:val");
      else if (name === "w:pPr") inPPr = true;
      else if (name === "w:numPr") inNum = true;
      else if (inPPr && name === "w:outlineLvl") cur.outline = +(attr(a, "w:val") ?? 9);
      else if (inNum && name === "w:numId") cur.numId = attr(a, "w:val");
      else if (inNum && name === "w:ilvl") cur.ilvl = +(attr(a, "w:val") ?? 0);
      else if (name === "w:b") cur.b = flag(a);
      else if (name === "w:i") cur.i = flag(a);
      else if (name === "w:u") cur.u = (attr(a, "w:val") ?? "single") !== "none";
      else if (name === "w:strike") cur.s = flag(a);
      else if (name === "w:color") { const c = attr(a, "w:val"); if (c && c !== "auto" && c.toLowerCase() !== "000000") cur.color = "#" + c.toLowerCase(); }
    },
    close(name) {
      if (name === "w:style" && cur) { m.set(cur.id, cur); cur = null; }
      else if (name === "w:pPr") inPPr = false;
      else if (name === "w:numPr") inNum = false;
    }, text() {},
  });
  return m;
}
const flag = (a: string) => !/^(0|false|off)$/.test(attr(a, "w:val") ?? "1");

export interface Resolved { kind: PStyle; level: number; numId?: string; ilvl?: number }
const HEAD = /^(?:heading|überschrift)\s*(\d)$/;
export function resolveStyle(styles: Map<string, StyleDef>, id: string | undefined, cache: Map<string, Resolved>): Resolved {
  const none: Resolved = { kind: "p", level: 0 };
  if (!id) return none;
  const hit = cache.get(id);
  if (hit) return hit;
  let out: Resolved = none, outline: number | undefined, numId: string | undefined, ilvl: number | undefined;
  let kind: PStyle | null = null, level = 0;
  for (let s = styles.get(id), depth = 0; s && depth < 10; s = s.basedOn ? styles.get(s.basedOn) : undefined, depth++) {
    if (!kind) {
      const h = HEAD.exec(s.name);
      if (h) { kind = ("h" + Math.min(6, Math.max(1, +h[1]))) as PStyle; level = Math.min(6, Math.max(1, +h[1])); }
      else if (s.name === "title") kind = "title";
      else if (s.name === "quote" || s.name === "intense quote") kind = "quote";
      else if (/^(code|source code|html preformatted|preformatted text|macro text)/.test(s.name)) kind = "code";
    }
    if (outline === undefined && s.outline !== undefined) outline = s.outline;
    if (numId === undefined && s.numId !== undefined) { numId = s.numId; ilvl = s.ilvl; }
  }
  if (!kind && outline !== undefined && outline < 6) { kind = ("h" + (outline + 1)) as PStyle; level = outline + 1; }
  out = { kind: kind ?? "p", level, numId, ilvl };
  cache.set(id, out);
  return out;
}

/* ---------- numbering.xml ---------- */
interface Lvl { fmt: string; text: string; start: number; font?: string }
export interface Numbering { abstract: Map<string, Lvl[]>; nums: Map<string, { abs: string; start: Map<number, number> }> }
export function parseNumbering(xml: string | null): Numbering {
  const n: Numbering = { abstract: new Map(), nums: new Map() };
  if (!xml) return n;
  let abs: string | null = null, lvls: Lvl[] = [], lvl: Lvl | null = null, lvlIdx = 0, num: string | null = null, ovl = -1;
  scanAll(xml, {
    open(name, a) {
      switch (name) {
        case "w:abstractNum": abs = attr(a, "w:abstractNumId") ?? ""; lvls = []; break;
        case "w:lvl": if (abs !== null) { lvlIdx = +(attr(a, "w:ilvl") ?? 0); lvl = { fmt: "decimal", text: "%1.", start: 1 }; lvls[lvlIdx] = lvl; } break;
        case "w:start": if (lvl) lvl.start = +(attr(a, "w:val") ?? 1); break;
        case "w:numFmt": if (lvl) lvl.fmt = attr(a, "w:val") ?? "decimal"; break;
        case "w:lvlText": if (lvl) lvl.text = attr(a, "w:val") ?? ""; break;
        case "w:rFonts": if (lvl) lvl.font = attr(a, "w:ascii") ?? attr(a, "w:hAnsi") ?? undefined; break;
        case "w:num": num = attr(a, "w:numId") ?? ""; n.nums.set(num, { abs: "", start: new Map() }); break;
        case "w:abstractNumId": if (num !== null) n.nums.get(num)!.abs = attr(a, "w:val") ?? ""; break;
        case "w:lvlOverride": ovl = +(attr(a, "w:ilvl") ?? 0); break;
        case "w:startOverride": if (num !== null && ovl >= 0) n.nums.get(num)!.start.set(ovl, +(attr(a, "w:val") ?? 1)); break;
      }
    },
    close(name) {
      if (name === "w:lvl") lvl = null;
      else if (name === "w:abstractNum" && abs !== null) { n.abstract.set(abs, lvls); abs = null; }
      else if (name === "w:num") { num = null; ovl = -1; }
    }, text() {},
  });
  return n;
}
const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
function counterText(fmt: string, n: number): string {
  const letters = (x: number) => { let s = ""; for (let k = x; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(97 + ((k - 1) % 26)) + s; return s; };
  const roman = (x: number) => { let s = ""; for (const [v, r] of ROMAN) while (x >= v) { s += r; x -= v; } return s; };
  switch (fmt) {
    case "lowerLetter": return letters(n);
    case "upperLetter": return letters(n).toUpperCase();
    case "lowerRoman": return roman(n);
    case "upperRoman": return roman(n).toUpperCase();
    case "decimalZero": return String(n).padStart(2, "0");
    case "none": return "";
    default: return String(n);
  }
}
// Word and LibreOffice write bullets as letters of a symbol font: Wingdings "l" is the round bullet, "§" the square.
const WINGDINGS: Record<string, string> = { l: "•", "§": "▪", n: "■", q: "❑", v: "❖", "Ø": "➢", "ü": "✓" };
function bulletOf(t: string, font?: string): string {
  if (!t) return "•";
  const c = t.codePointAt(0)!;
  if (c >= 0xf000 && c <= 0xf0ff) return c === 0xf0a7 || c === 0xf0fc ? "▪" : "•"; // Symbol and Wingdings private use glyphs
  if (font && /wingdings|webdings|symbol/i.test(font) && !/opensymbol/i.test(font)) return WINGDINGS[t] ?? (t === "o" ? "◦" : "•");
  return t === "o" ? "◦" : t === "§" ? "▪" : t;
}
export class Counters {
  private state = new Map<string, (number | undefined)[]>();
  constructor(private n: Numbering) {}
  marker(numId: string, ilvl: number): string | null {
    const num = this.n.nums.get(numId), lv = num && this.n.abstract.get(num.abs);
    const l = lv?.[ilvl];
    if (!num || !l) return null;
    if (l.fmt === "bullet") return bulletOf(l.text, l.font);
    let c = this.state.get(numId);
    if (!c) this.state.set(numId, c = []);
    const startOf = (k: number) => num.start.get(k) ?? lv![k]?.start ?? 1;
    c[ilvl] = c[ilvl] === undefined ? startOf(ilvl) : c[ilvl]! + 1;
    for (let k = ilvl + 1; k < c.length; k++) c[k] = undefined; // deeper levels start over
    return l.text.replace(/%(\d)/g, (_, d: string) => {
      const k = +d - 1, lk = lv![k];
      if (!lk) return "";
      return counterText(lk.fmt, c![k] ?? startOf(k));
    });
  }
}

/* ---------- document.xml ---------- */
const HIGHLIGHT: Record<string, string> = {
  yellow: "#ffff00", green: "#00ff00", cyan: "#00ffff", magenta: "#ff00ff", blue: "#0000ff", red: "#ff0000", darkBlue: "#000080", darkCyan: "#008080",
  darkGreen: "#008000", darkMagenta: "#800080", darkRed: "#800000", darkYellow: "#808000", darkGray: "#808080", lightGray: "#c0c0c0", black: "#000000",
};
/** Subtrees the reader does not read; the editor (edit/docx.ts) counts paragraphs outside them, the same way. */
export const SKIP = new Set(["w:moveFrom", "mc:Fallback", "w:pPrChange", "w:rPrChange", "w:sectPrChange", "w:tblPrChange", "w:tcPrChange", "w:trPrChange", "w:numberingChange"]);
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", svg: "image/svg+xml", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf" };
const safeHref = (h: string) => (/^(https?:|mailto:|tel:)/i.test(h) ? h : undefined);

interface P { pi: number; imgs: number; styleId?: string; numId?: string; ilvl?: number; outline?: number; align?: Align; runs: Run[]; marks: { at: number; blk: Block }[] }
interface Tbl { rows: { cells: { blocks: Block[]; span?: number }[] }[]; row: { blocks: Block[]; span?: number }[] | null; cell: { blocks: Block[]; span?: number } | null; vcont: boolean }

class DocParser implements XmlHandler {
  private skip = ""; private skipDepth = 0;
  private p: P | null = null; private ps: P[] = [];
  private tbls: Tbl[] = [];
  private inPPr = false; private inNum = false; private inR = false; private inT = false;
  private cur: Run | null = null; private rp: Partial<Run> = {};
  private href: string | undefined; private fields: { instr: string; sep: boolean; href?: string }[] = [];
  private inInstr = false;
  private pcount = 0; private tc: { kind: "ins" | "del"; id?: string }[] = []; private selfTc = 0;
  private ext: [number, number] = [0, 0]; private alt: string | undefined; private vml: [number, number] = [300, 200];
  private resolved = new Map<string, Resolved>(); private counters: Counters;
  constructor(private doc: Doc, private styles: Map<string, StyleDef>, numbering: Numbering, private rels: Map<string, { target: string; ext: boolean }>) { this.counters = new Counters(numbering); }

  private emit(b: Block) {
    const t = this.tbls[this.tbls.length - 1];
    if (t && t.cell) t.cell.blocks.push(b); else this.doc.blocks.push(b);
  }
  private ensure(): Run {
    if (this.cur) return this.cur;
    const r: Run = { text: "", ...this.rp };
    if (this.href) r.href = this.href;
    return (this.cur = r);
  }
  private flush() { if (this.cur && this.cur.text && this.p) this.p.runs.push(this.cur); this.cur = null; }
  private mark(blk: Block) { if (!this.p) return; this.flush(); this.p.marks.push({ at: this.p.runs.length, blk }); }
  private image(rid: string | undefined, w: number, h: number, alt?: string) {
    const r = rid ? this.rels.get(rid) : undefined;
    if (!r || r.ext) return;
    const parts = ("word/" + r.target).split("/"), out: string[] = [];
    for (const x of r.target.startsWith("/") ? r.target.slice(1).split("/") : parts) { if (x === "..") out.pop(); else if (x !== ".") out.push(x); }
    this.mark({ t: "img", id: out.join("/"), w: Math.round(w), h: Math.round(h), ...(alt ? { alt } : {}), ...(this.p ? { pi: this.p.pi, ord: this.p.imgs++ } : {}) });
  }

  open(name: string, a: string, self: boolean) {
    if (this.skip) { if (name === this.skip && !self) this.skipDepth++; return; }
    if (SKIP.has(name) && !self) { this.skip = name; this.skipDepth = 1; return; }
    switch (name) {
      case "w:p": if (this.p) { this.flush(); this.ps.push(this.p); } this.p = { pi: this.pcount++, imgs: 0, runs: [], marks: [] }; this.cur = null; break;
      case "w:pPr": this.inPPr = true; break;
      case "w:pStyle": if (this.p && this.inPPr) this.p.styleId = attr(a, "w:val"); break;
      case "w:numPr": if (this.inPPr) this.inNum = true; break;
      case "w:numId": if (this.p && this.inNum) this.p.numId = attr(a, "w:val"); break;
      case "w:ilvl": if (this.p && this.inNum) this.p.ilvl = +(attr(a, "w:val") ?? 0); break;
      case "w:outlineLvl": if (this.p && this.inPPr) this.p.outline = +(attr(a, "w:val") ?? 9); break;
      case "w:jc": if (this.p && this.inPPr) { const v = attr(a, "w:val"); this.p.align = v === "center" ? "center" : v === "right" || v === "end" ? "right" : v === "both" || v === "distribute" ? "justify" : "left"; } break;
      case "w:pageBreakBefore": if (this.p && this.inPPr && flag(a)) this.p.marks.push({ at: 0, blk: { t: "break" } }); break;
      case "w:r": { this.inR = true; this.rp = {}; this.cur = null; const t = this.tc[this.tc.length - 1]; if (t) { this.rp.tc = t.kind; if (t.id !== undefined) this.rp.tid = t.id; } break; }
      case "w:ins": case "w:del": if (self || this.inPPr || this.inR) this.selfTc++; else this.tc.push({ kind: name === "w:ins" ? "ins" : "del", id: attr(a, "w:id") }); break;
      case "w:rStyle": if (this.inR) { const s = this.styles.get(attr(a, "w:val") ?? ""); if (s && s.name !== "hyperlink") { if (s.b) this.rp.b = true; if (s.i) this.rp.i = true; if (s.u) this.rp.u = true; if (s.s) this.rp.s = true; if (s.color) this.rp.color = s.color; } } break;
      case "w:b": if (this.inR && !this.inPPr) { if (flag(a)) this.rp.b = true; else delete this.rp.b; } break;
      case "w:i": if (this.inR && !this.inPPr) { if (flag(a)) this.rp.i = true; else delete this.rp.i; } break;
      case "w:u": if (this.inR && !this.inPPr) { if ((attr(a, "w:val") ?? "single") !== "none") this.rp.u = true; else delete this.rp.u; } break;
      case "w:strike": case "w:dstrike": if (this.inR && !this.inPPr) { if (flag(a)) this.rp.s = true; else delete this.rp.s; } break;
      case "w:vertAlign": if (this.inR) { const v = attr(a, "w:val"); if (v === "superscript") this.rp.sup = true; else if (v === "subscript") this.rp.sub = true; } break;
      case "w:color": if (this.inR) { const c = attr(a, "w:val"); if (c && c !== "auto" && c.toLowerCase() !== "000000") this.rp.color = "#" + c.toLowerCase(); } break;
      case "w:highlight": if (this.inR) { const h = HIGHLIGHT[attr(a, "w:val") ?? ""]; if (h) this.rp.mark = h; } break;
      case "w:shd": if (this.inR && !this.inPPr && !this.rp.mark) { const f = attr(a, "w:fill"); if (f && f !== "auto" && /^[0-9a-fA-F]{6}$/.test(f) && f.toLowerCase() !== "ffffff") this.rp.mark = "#" + f.toLowerCase(); } break;
      case "w:t": case "w:delText": if (this.inR) this.inT = true; break;
      case "w:instrText": this.inInstr = true; break;
      case "w:tab": case "w:ptab": if (this.inR && !this.inPPr) this.ensure().text += "\t"; break;
      case "w:noBreakHyphen": if (this.inR) this.ensure().text += "-"; break;
      case "w:cr": if (this.inR) { this.flush(); this.p?.runs.push({ text: "\n" }); } break;
      case "w:br": {
        if (!this.inR) break;
        const ty = attr(a, "w:type");
        if (ty === "page") this.mark({ t: "break" });
        else { this.flush(); this.p?.runs.push({ text: "\n" }); }
        break;
      }
      case "w:fldChar": {
        const ty = attr(a, "w:fldCharType");
        if (ty === "begin") this.fields.push({ instr: "", sep: false });
        else if (ty === "separate") {
          const f = this.fields[this.fields.length - 1];
          if (f) { f.sep = true; const m = /HYPERLINK\s+"([^"]+)"/i.exec(f.instr); if (m) { f.href = safeHref(m[1]); this.flush(); this.href = f.href; } }
        } else if (ty === "end") { const f = this.fields.pop(); if (f?.href) { this.flush(); this.href = undefined; } }
        break;
      }
      case "w:hyperlink": { const id = attr(a, "r:id"); const r = id ? this.rels.get(id) : undefined; this.flush(); this.href = r && r.ext ? safeHref(r.target) : undefined; break; }
      case "w:tbl": this.tbls.push({ rows: [], row: null, cell: null, vcont: false }); break;
      case "w:tr": { const t = this.tbls[this.tbls.length - 1]; if (t) { t.row = []; t.rows.push({ cells: t.row }); } break; }
      case "w:tc": { const t = this.tbls[this.tbls.length - 1]; if (t && t.row) { t.cell = { blocks: [] }; t.row.push(t.cell); t.vcont = false; } break; }
      case "w:gridSpan": { const t = this.tbls[this.tbls.length - 1]; const n = +(attr(a, "w:val") ?? 1); if (t?.cell && n > 1) t.cell.span = n; break; }
      case "w:vMerge": { const t = this.tbls[this.tbls.length - 1]; if (t && attr(a, "w:val") !== "restart") t.vcont = true; break; }
      case "wp:extent": this.ext = [(+(attr(a, "cx") ?? 0)) / 9525, (+(attr(a, "cy") ?? 0)) / 9525]; break;
      case "wp:docPr": this.alt = attr(a, "descr") || undefined; break;
      case "a:blip": this.image(attr(a, "r:embed"), this.ext[0] || 300, this.ext[1] || 200, this.alt); this.ext = [0, 0]; this.alt = undefined; break;
      case "v:shape": case "v:rect": {
        const st = attr(a, "style") ?? "";
        const num = (k: string) => { const m = new RegExp("(?:^|;)\\s*" + k + ":\\s*([\\d.]+)(pt|px)?").exec(st); return m ? +m[1] * (m[2] === "px" ? 1 : 4 / 3) : 0; };
        this.vml = [num("width") || 300, num("height") || 200];
        break;
      }
      case "v:imagedata": this.image(attr(a, "r:id"), this.vml[0], this.vml[1], attr(a, "o:title") || undefined); break;
    }
  }
  close(name: string) {
    if (this.skip) { if (name === this.skip && --this.skipDepth === 0) this.skip = ""; return; }
    switch (name) {
      case "w:t": case "w:delText": this.inT = false; break;
      case "w:ins": case "w:del": if (this.selfTc) this.selfTc--; else this.tc.pop(); break;
      case "w:instrText": this.inInstr = false; break;
      case "w:pPr": this.inPPr = false; this.inNum = false; break;
      case "w:numPr": this.inNum = false; break;
      case "w:r": this.flush(); this.inR = false; this.inT = false; break;
      case "w:hyperlink": this.flush(); this.href = undefined; break;
      case "w:p": this.paragraphDone(); break;
      case "w:tc": { const t = this.tbls[this.tbls.length - 1]; if (t?.cell) { if (t.vcont) t.cell.blocks.length = 0; t.cell = null; } break; }
      case "w:tr": { const t = this.tbls[this.tbls.length - 1]; if (t) t.row = null; break; }
      case "w:tbl": { const t = this.tbls.pop(); if (t) this.emit({ t: "table", rows: t.rows }); break; }
    }
  }
  text(t: string) {
    if (this.inT) { if (this.p) this.ensure().text += decodeEntities(t); }
    else if (this.inInstr) { const f = this.fields[this.fields.length - 1]; if (f && !f.sep) f.instr += decodeEntities(t); }
  }

  private paragraphDone() {
    const p = this.p;
    if (!p) return;
    this.flush();
    this.p = this.ps.pop() ?? null;
    const runs = mergeRuns(p.runs);
    const r = resolveStyle(this.styles, p.styleId, this.resolved);
    let kind = r.kind, level = r.level;
    if (p.outline !== undefined && p.outline < 6 && kind === "p") { kind = ("h" + (p.outline + 1)) as PStyle; level = p.outline + 1; }
    const numId = p.numId ?? r.numId;
    let list: { level: number; marker: string } | undefined;
    if (numId && numId !== "0") {
      const ilvl = p.ilvl ?? r.ilvl ?? 0, marker = this.counters.marker(numId, ilvl);
      if (marker !== null) list = { level: ilvl, marker };
    }
    const top = this.tbls.length === 0 && this.ps.length === 0;
    const base = this.doc.blocks.length;
    const split = p.marks.length > 0;
    const make = (rs: Run[], first: boolean): Block => ({ t: "p", style: kind, runs: rs, pi: p.pi, ...(split ? { split: true } : {}), ...(list && first ? { list, num: numId } : {}), ...(p.align ? { align: p.align } : {}) });
    if (!p.marks.length) { this.pushHeading(top, kind, level, runs, base); this.emit(make(runs, true)); return; }
    // page breaks and pictures split the paragraph: text before, the mark, text after
    p.marks.sort((x, y) => x.at - y.at);
    let at = 0, firstSeg = true;
    const seg = (to: number) => {
      const rs = mergeRuns(p.runs.slice(at, to));
      if (rs.length) { if (firstSeg) this.pushHeading(top, kind, level, rs, this.tbls.length ? 0 : this.doc.blocks.length); this.emit(make(rs, firstSeg)); firstSeg = false; }
      at = to;
    };
    for (const m of p.marks) { seg(m.at); this.emit(m.blk); }
    seg(p.runs.length);
  }
  private pushHeading(top: boolean, kind: PStyle, level: number, runs: Run[], block: number) {
    if (!top || !level) return;
    const text = runs.map(r => (r.text === "\n" ? " " : r.text)).join("").trim().slice(0, 200);
    if (text) this.doc.outline.push({ level, text, block });
  }
}
export function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const l = out[out.length - 1];
    if (l && r.text !== "\n" && l.text !== "\n" && !!l.b === !!r.b && !!l.i === !!r.i && !!l.u === !!r.u && !!l.s === !!r.s && !!l.sup === !!r.sup && !!l.sub === !!r.sub && l.color === r.color && l.mark === r.mark && l.href === r.href && l.tc === r.tc && l.tid === r.tid) l.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

export async function openDocx(src: Bytes, onProgress?: (d: Doc) => void, signal?: AbortSignal): Promise<Doc> {
  let zip: Zip | null;
  let styles: Map<string, StyleDef>, numbering: Numbering;
  const rels = new Map<string, { target: string; ext: boolean }>();
  try {
    zip = await openZip(src);
    if (!zip || !zip.entries.has("word/document.xml")) throw 0;
    styles = parseStyles(await zip.text("word/styles.xml"));
    numbering = parseNumbering(await zip.text("word/numbering.xml"));
    const rx = await zip.text("word/_rels/document.xml.rels");
    if (rx) scanAll(rx, { open(n, a) { if (n === "Relationship") rels.set(attr(a, "Id") ?? "", { target: attr(a, "Target") ?? "", ext: attr(a, "TargetMode") === "External" }); }, close() {}, text() {} }, true);
  } catch { throw unreadable(); }
  const z = zip;
  const doc: Doc = {
    blocks: [], outline: [], done: false,
    async image(id) {
      const b = await z.bytes(id);
      if (!b) return null;
      return new Blob([localBytes(b)], { type: MIME[id.slice(id.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream" });
    },
  };
  doc.env = {
    fragment(xml) {
      const d: Doc = { blocks: [], outline: [], done: true, image: doc.image };
      const sc = new XmlScanner(new DocParser(d, styles, numbering, rels));
      sc.feed(xml);
      return d.blocks;
    },
    styles: () => styles,
    setStyles(xml) { styles = parseStyles(xml); },
    setNumbering(xml) { numbering = parseNumbering(xml); },
    numbering: () => numbering,
    markers(items) {
      const c = new Counters(numbering);
      return items.map(it => c.marker(it.num, it.level));
    },
  };
  const parser = new DocParser(doc, styles, numbering, rels);
  const sc = new XmlScanner(parser), rep = new Reporter<Doc>(onProgress ? [onProgress] : [], 40), slicer = new Slicer(10);
  const stream = z.stream("word/document.xml");
  if (!stream) throw unreadable();
  const rd = stream.getReader(), dec = new TextDecoder();
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await rd.read();
      if (done) break;
      sc.feed(dec.decode(value, { stream: true }));
      rep.tick(doc, doc.blocks.length);
      await slicer.maybe(signal);
    }
  } finally { try { await rd.cancel(); } catch { /* already closed */ } }
  doc.done = true;
  rep.done(doc);
  return doc;
}
