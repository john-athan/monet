// Editing a docx (docs/viewer.md, "Editing"): the paragraphs of word/document.xml become records; a change replaces
// records; saving writes the document again by splicing: a paragraph nobody touched is copied as the bytes it was
// (bookmarks, fields, comment anchors, sections, headers and footers included), a changed one is serialised from its
// paragraph model (edit/docxpara.ts) with the w:pPr and w:rPr it had.
import type { Block, Bytes, DocEnv, Zip } from "../types";
import { SKIP } from "../read/docx";
import { openZip } from "../read/zip";
import { patchZip } from "./zipwrite";
import { paragraphs, type Span } from "./docxml";
import {
  allHave, changesOf, childXml, followPpr, formatRange, imagesOf, joinParas, numOf, parsePara, removeImage, replaceText, resolveChanges,
  serPara, setNum, setStyle, splitPara, splitToks, styleIdOf, textOf, type Fmt, type PM,
} from "./docxpara";

/** A paragraph. `pm` is null while it is as the file has it. Records are never changed, a change makes a new one. */
export interface Rec { id: number; orig: number; parent: number; pm: PM | null }
export interface Chg { at: number; del: Rec[]; ins: Rec[] }
export interface Pos { id: number; off: number }
export type Kind = "title" | "h1" | "h2" | "h3" | "p" | "quote";
export type ListType = "bullet" | "number";

const enc = new TextEncoder();
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const attrIn = (a: string, n: string) => new RegExp("\\s" + n + '="([^"]*)"').exec(a)?.[1];

export class DocxEdit {
  recs: Rec[] = [];
  private spans: Span[] = [];
  private next = 0;
  private cache = new Map<number, { pm: PM | null; ok: boolean }>();
  private parts = new Map<string, string>();
  private changed = new Set<string>();
  private tracked = new Set<number>();
  private constructor(private src: Bytes, private zip: Zip, private xml: string, private env: DocEnv) {}

  static async open(src: Bytes, env: DocEnv): Promise<DocxEdit> {
    const zip = await openZip(src);
    const xml = zip ? await zip.text("word/document.xml") : null;
    if (!zip || xml === null) throw new Error("docx");
    const d = new DocxEdit(src, zip, xml, env);
    d.spans = paragraphs(xml, SKIP);
    d.recs = d.spans.map((s, i) => ({ id: i, orig: i, parent: s.parent, pm: null }));
    d.next = d.spans.length;
    for (const n of ["word/styles.xml", "word/numbering.xml", "[Content_Types].xml", "word/_rels/document.xml.rels"]) {
      const t = await zip.text(n);
      if (t !== null) d.parts.set(n, t);
    }
    d.spans.forEach((s, i) => { if (/<w:(ins|del)[\s>]/.test(xml.slice(s.s, s.e))) d.tracked.add(i); });
    return d;
  }

  /* ---------- records ---------- */
  index(id: number): number { return this.recs.findIndex(r => r.id === id); }
  rec(id: number): Rec | undefined { return this.recs.find(r => r.id === id); }
  apply(c: Chg) { this.recs.splice(c.at, c.del.length, ...c.ins); }
  revert(c: Chg) { this.recs.splice(c.at, c.ins.length, ...c.del); }
  /** The paragraph's XML as it will be saved. */
  ser(r: Rec): string { return r.pm ? serPara(r.pm) : this.xml.slice(this.spans[r.orig].s, this.spans[r.orig].e); }

  /** The model of a paragraph however odd it is (null when it lies inside a text box). */
  private raw(r: Rec): PM | null {
    if (r.pm) return r.pm;
    const c = this.cache.get(r.id);
    if (c) return c.pm;
    const sp = this.spans[r.orig];
    let pm: PM | null = null;
    if (!sp.nested) { try { pm = parsePara(this.xml, sp.s, sp.e); } catch { pm = null; } }
    let ok = false;
    if (pm) {
      try {
        const b = this.env.fragment(serPara(pm));
        ok = b.length === 1 && b[0].t === "p" && b[0].runs.map(x => x.text).join("") === textOf(pm);
      } catch { ok = false; }
    }
    this.cache.set(r.id, { pm, ok });
    return pm;
  }
  /** The model when the paragraph can be edited as text: it reads back to the text the reader showed. */
  pm(r: Rec): PM | null {
    if (r.pm) return r.pm;
    this.raw(r);
    const c = this.cache.get(r.id);
    return c?.ok ? c.pm : null;
  }
  text(r: Rec): string { return this.pm(r) ? textOf(this.pm(r)!) : ""; }
  private info(pm: PM): Block & { t: "p" } | null {
    try { const b = this.env.fragment(serPara(pm))[0]; return b && b.t === "p" ? b : null; } catch { return null; }
  }
  kindOf(r: Rec): { kind: string; list: { level: number; num: string } | null } | null {
    const pm = this.raw(r), b = pm && this.info(pm);
    return b ? { kind: b.style, list: b.list && b.num ? { level: b.list.level, num: b.num } : null } : null;
  }

  private one(r: Rec, pm: PM): Rec { return { id: r.id, orig: r.orig, parent: r.parent, pm }; }
  private fresh(parent: number, pm: PM): Rec { return { id: this.next++, orig: -1, parent, pm }; }
  private range(map: Map<number, Rec>): Chg | null {
    if (!map.size) return null;
    const idx = [...map.keys()].map(i => this.index(i)).filter(i => i >= 0);
    const a = Math.min(...idx), b = Math.max(...idx);
    const del = this.recs.slice(a, b + 1);
    return { at: a, del, ins: del.map(r => map.get(r.id) ?? r) };
  }

  /* ---------- text ---------- */
  /** The paragraph's text became `pm`'s (typing already happened in the page). */
  setText(id: number, from: number, removed: number, added: string, fmt?: { f: Fmt; on: boolean }): Chg | null {
    const r = this.rec(id), pm = r && this.pm(r);
    if (!r || !pm) return null;
    let n = replaceText(pm, from, from + removed, added, removed ? "at" : "before");
    if (fmt && added) n = this.formatPm(n, from, from + added.length, fmt.f, fmt.on);
    return { at: this.index(id), del: [r], ins: [this.one(r, n)] };
  }

  /** [a, b] becomes `lines` (one line: text in the paragraph; more: paragraphs). Null when a paragraph in between cannot be edited. */
  replaceRange(a: Pos, b: Pos, lines: string[]): { chg: Chg; caret: Pos } | null {
    let ia = this.index(a.id), ib = this.index(b.id);
    if (ia < 0 || ib < 0) return null;
    if (ia > ib || (ia === ib && a.off > b.off)) { [a, b] = [b, a]; [ia, ib] = [ib, ia]; }
    const ra = this.recs[ia], rb = this.recs[ib];
    for (let i = ia; i <= ib; i++) if (this.recs[i].parent !== ra.parent || !this.pm(this.recs[i])) return null;
    const pa = this.pm(ra)!, pb = this.pm(rb)!;
    if (!lines.length) lines = [""];
    const del = this.recs.slice(ia, ib + 1);
    if (ia === ib && lines.length === 1) {
      const n = replaceText(pa, a.off, b.off, lines[0], b.off > a.off ? "at" : "before");
      return { chg: { at: ia, del, ins: [this.one(ra, n)] }, caret: { id: ra.id, off: a.off + lines[0].length } };
    }
    const head = splitToks(pa.toks, a.off)[0], tail = splitToks(pb.toks, b.off)[1];
    const line = (s: string): PM["toks"] => (s ? [{ k: "r", open: "<w:r>", rpr: "", text: s }] : []);
    const firstPm = replaceText({ open: pa.open, ppr: pa.ppr, toks: head }, textOf({ open: "", ppr: "", toks: head }).length, textOf({ open: "", ppr: "", toks: head }).length, lines[0]);
    if (lines.length === 1) {
      const m = joinParas(firstPm, { open: "<w:p>", ppr: pb.ppr, toks: tail });
      return { chg: { at: ia, del, ins: [this.one(ra, m)] }, caret: { id: ra.id, off: a.off + lines[0].length } };
    }
    const follow = followPpr(pa.ppr, this.styleFor("p"), this.isHeading(pa));
    const ins: Rec[] = [this.one(ra, firstPm)];
    for (let k = 1; k < lines.length - 1; k++) ins.push(this.fresh(ra.parent, { open: "<w:p>", ppr: follow, toks: line(lines[k]) }));
    const lastPpr = ia === ib ? follow : pb.ppr;
    const last = this.fresh(ra.parent, { open: "<w:p>", ppr: lastPpr, toks: [...line(lines[lines.length - 1]), ...tail] });
    ins.push(last);
    return { chg: { at: ia, del, ins }, caret: { id: last.id, off: lines[lines.length - 1].length } };
  }
  private isHeading(pm: PM): boolean { const k = this.info(pm)?.style; return !!k && k !== "p" && k !== "quote" && k !== "code"; }

  /* ---------- character formats ---------- */
  hasFmt(rpr: string, f: Fmt): boolean {
    if (rpr) {
      const own = childXml(rpr, "w:" + f);
      if (own) { const v = attrIn(own, "w:val"); return !(v !== undefined && /^(0|false|off|none)$/.test(v)); }
      const rs = childXml(rpr, "w:rStyle"), id = rs && attrIn(rs, "w:val"), st = id ? this.env.styles().get(id) : undefined;
      if (st && st.name !== "hyperlink") return !!({ b: st.b, i: st.i, u: st.u } as Record<Fmt, boolean | undefined>)[f];
    }
    return false;
  }
  private formatPm(pm: PM, from: number, to: number, f: Fmt, on: boolean): PM {
    return formatRange(pm, from, to, f, on, rpr => this.hasFmt(rpr, f));
  }
  /** Bold, italic or underline for the selection: on unless everything selected has it already. */
  format(a: Pos, b: Pos, f: Fmt): Chg | null {
    let ia = this.index(a.id), ib = this.index(b.id);
    if (ia < 0 || ib < 0) return null;
    if (ia > ib || (ia === ib && a.off > b.off)) { [a, b] = [b, a]; [ia, ib] = [ib, ia]; }
    const parts: { r: Rec; pm: PM; from: number; to: number }[] = [];
    for (let i = ia; i <= ib; i++) {
      const r = this.recs[i], pm = this.pm(r);
      if (!pm) continue;
      parts.push({ r, pm, from: i === ia ? a.off : 0, to: i === ib ? b.off : textOf(pm).length });
    }
    const live = parts.filter(p => p.to > p.from);
    if (!live.length) return null;
    const all = live.every(p => allHave(p.pm, p.from, p.to, rpr => this.hasFmt(rpr, f)));
    const map = new Map<number, Rec>();
    for (const p of live) map.set(p.r.id, this.one(p.r, this.formatPm(p.pm, p.from, p.to, f, !all)));
    return this.range(map);
  }
  /** Is the selection all in this format? (for the bar's buttons) */
  allFmt(a: Pos, b: Pos, f: Fmt): boolean {
    const r = this.rec(a.id), pm = r && this.pm(r);
    if (!pm || a.id !== b.id) return false;
    return allHave(pm, Math.min(a.off, b.off), Math.max(a.off, b.off), rpr => this.hasFmt(rpr, f));
  }

  /* ---------- paragraph kind and lists ---------- */
  setKind(ids: number[], kind: Kind): Chg | null {
    const style = this.styleFor(kind), map = new Map<number, Rec>();
    for (const id of ids) {
      const r = this.rec(id), pm = r && this.raw(r);
      if (!r || !pm || imagesOf(pm)) continue;
      const ppr = setStyle(pm.ppr, style);
      if (ppr !== pm.ppr) map.set(id, this.one(r, { ...pm, ppr }));
    }
    return this.range(map);
  }
  isList(id: number, type?: ListType): boolean {
    const r = this.rec(id), k = r && this.kindOf(r);
    if (!k?.list) return false;
    return !type || this.listType(k.list.num) === type;
  }
  private listType(numId: string): ListType | null {
    const n = this.env.numbering(), num = n.nums.get(numId), lv = num && n.abstract.get(num.abs)?.[0];
    return lv ? (lv.fmt === "bullet" ? "bullet" : "number") : null;
  }
  /** The list on for `type`, or off when every paragraph already is in one. */
  setList(ids: number[], type: ListType | null): Chg | null {
    const recs = ids.map(i => this.rec(i)).filter((r): r is Rec => !!r && !!this.raw(r) && !imagesOf(this.raw(r)!));
    if (!recs.length) return null;
    const off = type === null || recs.every(r => this.isList(r.id, type));
    const numId = off ? null : this.numFor(type!);
    const map = new Map<number, Rec>();
    for (const r of recs) {
      const pm = this.raw(r)!, k = this.kindOf(r);
      let ppr = setNum(pm.ppr, numId, numOf(pm.ppr)?.level ?? k?.list?.level ?? 0);
      if (off) {
        ppr = setNum(pm.ppr, null);
        const still = this.info({ ...pm, ppr });
        if (still?.list) ppr = setNum(ppr, "0");
      }
      if (ppr !== pm.ppr) map.set(r.id, this.one(r, { ...pm, ppr }));
    }
    return this.range(map);
  }

  /* ---------- pictures ---------- */
  deleteImage(id: number, ord: number): Chg | null {
    const r = this.rec(id), pm = r && this.raw(r), n = pm && removeImage(pm, ord);
    return r && n ? { at: this.index(id), del: [r], ins: [this.one(r, n)] } : null;
  }

  /* ---------- tracked changes ---------- */
  /** How many insertions and deletions the document holds. */
  countChanges(): number {
    let n = 0;
    for (const r of this.recs) {
      if (!r.pm && !this.tracked.has(r.id)) continue;
      const pm = this.raw(r);
      if (pm) n += changesOf(pm).length;
    }
    return n;
  }
  /** Accept or reject all changes, or one (`tid` in paragraph `id`). */
  resolve(accept: boolean, one?: { id: number; tid: string }): Chg | null {
    const map = new Map<number, Rec>();
    for (const r of this.recs) {
      if (one && r.id !== one.id) continue;
      if (!r.pm && !this.tracked.has(r.id)) continue;
      const pm = this.raw(r);
      if (!pm) continue;
      const n = resolveChanges(pm, accept, one?.tid);
      if (n !== pm) map.set(r.id, this.one(r, n));
    }
    return this.range(map);
  }

  /* ---------- find and replace ---------- */
  /** Every match replaced, the text in the formatting of the run where the match starts. */
  replaceMany(items: { id: number; from: number; to: number }[], text: string): Chg | null {
    const by = new Map<number, { from: number; to: number }[]>();
    for (const it of items) { const l = by.get(it.id) ?? []; l.push(it); by.set(it.id, l); }
    const map = new Map<number, Rec>();
    for (const [id, list] of by) {
      const r = this.rec(id), pm0 = r && this.pm(r);
      if (!r || !pm0) continue;
      let pm = pm0;
      for (const m of list.sort((x, y) => y.from - x.from)) pm = replaceText(pm, m.from, m.to, text, "at");
      map.set(id, this.one(r, pm));
    }
    return this.range(map);
  }

  /* ---------- styles and numbering ---------- */
  private ensurePart(name: string, ctype: string, rel: string, initial: string) {
    if (this.parts.has(name)) return;
    this.parts.set(name, initial); this.changed.add(name);
    const ct = this.parts.get("[Content_Types].xml");
    if (ct && !ct.includes(`PartName="/${name}"`)) { this.parts.set("[Content_Types].xml", ct.replace("</Types>", `<Override PartName="/${name}" ContentType="${ctype}"/></Types>`)); this.changed.add("[Content_Types].xml"); }
    const rn = "word/_rels/document.xml.rels";
    let rels = this.parts.get(rn) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    let id = "rIdMonet1";
    for (let k = 2; rels.includes(`Id="${id}"`); k++) id = "rIdMonet" + k;
    rels = rels.replace("</Relationships>", `<Relationship Id="${id}" Type="${REL}${rel}" Target="${name.replace(/^word\//, "")}"/></Relationships>`);
    this.parts.set(rn, rels); this.changed.add(rn);
  }
  private put(name: string, xml: string) { this.parts.set(name, xml); this.changed.add(name); }

  /** The id of the style the document has for `kind`, or one added to styles.xml. null for body text. */
  styleFor(kind: Kind): string | null {
    if (kind === "p") return null;
    const level = kind === "h1" ? 1 : kind === "h2" ? 2 : kind === "h3" ? 3 : 0;
    const want = (n: string) => kind === "title" ? n === "title" : kind === "quote" ? n === "quote" : new RegExp(`^(?:heading|überschrift)\\s*${level}$`).test(n);
    const st = this.env.styles();
    for (const [id, d] of st) if (d.type === "paragraph" && want(d.name)) return id;
    this.ensurePart("word/styles.xml", CT + "styles+xml", "styles", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W_NS}></w:styles>`);
    let xml = this.parts.get("word/styles.xml")!;
    let id = kind === "title" ? "Title" : kind === "quote" ? "Quote" : "Heading" + level;
    while (st.has(id)) id += "x";
    let def: string | null = null;
    for (const m of xml.matchAll(/<w:style\b([^>]*)>/g)) if (/w:type="paragraph"/.test(m[1]) && /w:default="(1|true)"/.test(m[1])) def = attrIn(m[1], "w:styleId") ?? null;
    const base = def ? `<w:basedOn w:val="${def}"/><w:next w:val="${def}"/>` : "";
    const name = kind === "title" ? "Title" : kind === "quote" ? "Quote" : "heading " + level;
    const props = kind === "title" ? '<w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr>'
      : kind === "quote" ? '<w:pPr><w:ind w:left="720" w:right="720"/></w:pPr><w:rPr><w:i/><w:iCs/></w:rPr>'
      : `<w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="${level === 1 ? 32 : level === 2 ? 28 : 24}"/><w:szCs w:val="${level === 1 ? 32 : level === 2 ? 28 : 24}"/></w:rPr>`;
    xml = xml.replace("</w:styles>", `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${base}<w:qFormat/>${props}</w:style></w:styles>`);
    this.put("word/styles.xml", xml);
    this.env.setStyles(xml);
    return id;
  }

  /** A numId whose first level is a bullet (or a plain number) in the document, or a new one added to numbering.xml. */
  numFor(type: ListType): string {
    const n = this.env.numbering();
    for (const [id, num] of n.nums) {
      const lv = n.abstract.get(num.abs)?.[0];
      if (!lv || num.start.size) continue;
      if (type === "bullet" ? lv.fmt === "bullet" : lv.fmt === "decimal" && lv.text.includes("%1")) return id;
    }
    this.ensurePart("word/numbering.xml", CT + "numbering+xml", "numbering", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W_NS}></w:numbering>`);
    let xml = this.parts.get("word/numbering.xml")!;
    const absId = Math.max(-1, ...[...n.abstract.keys()].map(Number).filter(Number.isFinite)) + 1;
    const numId = Math.max(0, ...[...n.nums.keys()].map(Number).filter(Number.isFinite)) + 1;
    const lvls = Array.from({ length: 9 }, (_, i) => {
      const ind = `<w:pPr><w:ind w:left="${720 + 360 * i}" w:hanging="360"/></w:pPr>`;
      if (type === "bullet") return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${i % 3 === 1 ? "o" : i % 3 === 2 ? "▪" : "•"}"/><w:lvlJc w:val="left"/>${ind}</w:lvl>`;
      const fmt = ["decimal", "lowerLetter", "lowerRoman"][i % 3], txt = ["%" + (i + 1) + ".", "%" + (i + 1) + ")", "%" + (i + 1) + "."][i % 3];
      return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${txt}"/><w:lvlJc w:val="left"/>${ind}</w:lvl>`;
    }).join("");
    const abs = `<w:abstractNum w:abstractNumId="${absId}"><w:multiLevelType w:val="hybridMultilevel"/>${lvls}</w:abstractNum>`;
    const num = `<w:num w:numId="${numId}"><w:abstractNumId w:val="${absId}"/></w:num>`;
    const firstNum = xml.search(/<w:num[\s>]/);
    xml = firstNum >= 0 ? xml.slice(0, firstNum) + abs + xml.slice(firstNum) : xml.replace("</w:numbering>", abs + "</w:numbering>");
    const mac = xml.indexOf("<w:numIdMacAtCleanup");
    xml = mac >= 0 ? xml.slice(0, mac) + num + xml.slice(mac) : xml.replace("</w:numbering>", num + "</w:numbering>");
    this.put("word/numbering.xml", xml);
    this.env.setNumbering(xml);
    return String(numId);
  }

  /* ---------- saving ---------- */
  /** word/document.xml with the records written back; everything outside the changed paragraphs is the original text. */
  documentXml(): string {
    const x = this.xml, out: string[] = [];
    const present = new Set<number>();
    for (const r of this.recs) if (r.orig >= 0) present.add(r.orig);
    let cur = 0, prevEnd = 0;
    this.lastDrop = 0;
    const drop = (upTo: number) => { // originals that are gone, up to (not including) span `upTo`
      for (let i = this.lastDrop; i < upTo; i++) if (!present.has(i)) { out.push(x.slice(cur, this.spans[i].s)); cur = this.spans[i].e; }
      this.lastDrop = Math.max(this.lastDrop, upTo);
    };
    for (const r of this.recs) {
      if (r.orig < 0) { out.push(x.slice(cur, prevEnd), serPara(r.pm!)); cur = prevEnd; continue; }
      drop(r.orig);
      const sp = this.spans[r.orig];
      if (r.pm) { out.push(x.slice(cur, sp.s), serPara(r.pm)); cur = sp.e; }
      prevEnd = sp.e;
      this.lastDrop = Math.max(this.lastDrop, r.orig + 1);
    }
    drop(this.spans.length);
    out.push(x.slice(cur));
    return out.join("");
  }
  private lastDrop = 0;

  async toBytes(): Promise<Uint8Array> {
    const changes = new Map<string, Uint8Array | null>();
    changes.set("word/document.xml", enc.encode(this.documentXml()));
    for (const n of this.changed) changes.set(n, enc.encode(this.parts.get(n)!));
    return patchZip(this.src, this.zip, changes);
  }
}
