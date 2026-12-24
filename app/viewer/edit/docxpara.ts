// One paragraph of a docx as the editor sees it: a flat list of tokens. Runs are text with the w:rPr they had;
// everything else (bookmarks, fields, pictures, comment anchors) is an opaque token that is written back as it was.
// Pure functions: a paragraph model goes in, a new one comes out, nothing is mutated.
import { escText, kids, type XEl } from "./docxml";

export type Tok =
  /** a text run: `open` is its start tag, `rpr` the whole `<w:rPr>` (or ""), `raw` the original XML while untouched */
  | { k: "r"; open: string; rpr: string; text: string; raw?: string }
  /** an inline element kept as it was; `img` counts the pictures in it */
  | { k: "x"; xml: string; img: number }
  /** the start tag of a container (hyperlink, ins, del, ...) and its end */
  | { k: "o"; name: string; xml: string }
  | { k: "c"; name: string };
export interface PM { open: string; ppr: string; toks: Tok[] }

const CONT = new Set(["w:hyperlink", "w:ins", "w:del", "w:moveTo", "w:smartTag", "w:fldSimple", "w:sdt", "w:sdtContent", "w:customXml", "w:dir", "w:bdo"]);

/* ---------- reading ---------- */

const countImg = (xml: string) => {
  const t = xml.replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, "");
  return (t.match(/<a:blip\b[^>]*\br:embed=/g)?.length ?? 0) + (t.match(/<v:imagedata\b/g)?.length ?? 0);
};
const decode = (s: string) => s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, g: string) => {
  if (g[0] === "#") { try { return String.fromCodePoint(g[1] === "x" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10)); } catch { return ""; } }
  return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[g];
});
const attrOf = (a: string, n: string) => { const m = new RegExp("\\s" + n + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')").exec(a); return m ? decode(m[1] ?? m[2]) : undefined; };

function parseRun(x: string, el: XEl, out: Tok[]) {
  const open = x.slice(el.s, el.ts);
  if (el.self) { out.push({ k: "r", open: `<w:r${el.attrs}>`, rpr: "", text: "", raw: x.slice(el.s, el.e) }); return; }
  let rpr = "", mixed = false;
  const ks = kids(x, el.ts, el.te);
  const pieces: Tok[] = [];
  let acc = "", has = false;
  const flush = () => { if (has) { pieces.push({ k: "r", open: open, rpr, text: acc }); acc = ""; has = false; } };
  for (const c of ks) {
    if (c.name === "w:rPr") { rpr = x.slice(c.s, c.e); continue; }
    if (c.name === "w:t" || c.name === "w:delText") { acc += c.self ? "" : decode(x.slice(c.ts, c.te)); has = true; }
    else if (c.name === "w:tab") { acc += "\t"; has = true; }
    else if (c.name === "w:cr") { acc += "\n"; has = true; }
    else if (c.name === "w:br" && (!/w:type\s*=/.test(c.attrs) || /w:type\s*=\s*["']textWrapping["']/.test(c.attrs))) { acc += "\n"; has = true; }
    else {
      flush(); mixed = true;
      const xml = `${open}${rpr}${x.slice(c.s, c.e)}</w:r>`;
      pieces.push({ k: "x", xml, img: countImg(xml) });
    }
  }
  flush();
  if (!mixed) { out.push(pieces[0] ? { ...(pieces[0] as Extract<Tok, { k: "r" }>), raw: x.slice(el.s, el.e) } : { k: "r", open, rpr, text: "", raw: x.slice(el.s, el.e) }); return; }
  // a run holding text and something else is cut into runs, each with the same properties
  for (const p of pieces) out.push(p);
}

function parseInline(x: string, from: number, to: number, out: Tok[]) {
  for (const c of kids(x, from, to)) {
    if (c.name === "w:r") parseRun(x, c, out);
    else if (CONT.has(c.name) && !c.self) {
      out.push({ k: "o", name: c.name, xml: x.slice(c.s, c.ts) });
      parseInline(x, c.ts, c.te, out);
      out.push({ k: "c", name: c.name });
    } else out.push({ k: "x", xml: x.slice(c.s, c.e), img: countImg(x.slice(c.s, c.e)) });
  }
}

/** The paragraph at x[s, e). Throws when it holds text between elements or is not a paragraph. */
export function parsePara(x: string, s: number, e: number): PM {
  const [p] = kids(x, s, e);
  if (!p || p.name !== "w:p") throw new Error("w:p");
  if (p.self) return { open: x.slice(p.s, p.e).replace(/\/>$/, ">"), ppr: "", toks: [] };
  const ks = kids(x, p.ts, p.te);
  let ppr = "";
  if (ks[0]?.name === "w:pPr") ppr = x.slice(ks[0].s, ks[0].e);
  const toks: Tok[] = [];
  const from = ppr ? ks[0].e : p.ts;
  parseInline(x, from, p.te, toks);
  return { open: x.slice(p.s, p.ts), ppr, toks };
}

/* ---------- writing ---------- */

function runXml(t: Extract<Tok, { k: "r" }>, inDel: boolean): string {
  if (t.raw !== undefined) {
    if (inDel) return t.raw.replace(/<w:t(\s|>)/g, "<w:delText$1").replace(/<\/w:t>/g, "</w:delText>");
    return t.raw.includes("<w:delText") ? t.raw.replace(/<w:delText(\s|>)/g, "<w:t$1").replace(/<\/w:delText>/g, "</w:t>") : t.raw;
  }
  const name = inDel ? "w:delText" : "w:t";
  let body = "";
  for (const part of t.text.split(/(\t|\n)/)) {
    if (part === "\t") body += "<w:tab/>";
    else if (part === "\n") body += "<w:br/>";
    else if (part) body += `<${name}${/^\s|\s$|\s\s/.test(part) ? ' xml:space="preserve"' : ""}>${escText(part)}</${name}>`;
  }
  return `${t.open}${t.rpr}${body}</w:r>`;
}
export function serPara(pm: PM): string {
  let out = pm.open + pm.ppr, del = 0;
  for (const t of pm.toks) {
    if (t.k === "r") out += runXml(t, del > 0);
    else if (t.k === "x") out += t.xml;
    else if (t.k === "o") { out += t.xml; if (t.name === "w:del") del++; }
    else { out += `</${t.name}>`; if (t.name === "w:del") del--; }
  }
  return out + "</w:p>";
}

/* ---------- text ---------- */

export const textOf = (pm: PM) => pm.toks.reduce((a, t) => (t.k === "r" ? a + t.text : a), "");
export const imagesOf = (pm: PM) => pm.toks.reduce((a, t) => (t.k === "x" ? a + t.img : a), 0);

/** A token boundary at text offset `off`: the run holding it is cut in two. Returns the index of the first token at or after `off`. */
function cut(toks: Tok[], off: number): number {
  let pos = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== "r") continue;
    if (off <= pos) return i;
    if (off < pos + t.text.length) {
      const a: Tok = { k: "r", open: t.open, rpr: t.rpr, text: t.text.slice(0, off - pos) };
      const b: Tok = { k: "r", open: t.open, rpr: t.rpr, text: t.text.slice(off - pos) };
      toks.splice(i, 1, a, b);
      return i + 1;
    }
    pos += t.text.length;
  }
  return toks.length;
}

/** The text from `from` to `to` becomes `ins`, in the formatting of the run before `from` (`at`: of the run at `from`). */
type R = Extract<Tok, { k: "r" }>;
export function replaceText(pm: PM, from: number, to: number, ins: string, fmt: "before" | "at" = "before"): PM {
  let pos = 0, src: R | null = null, first: R | null = null, last: R | null = null, srcAt = -1, srcEnd = 0;
  for (const [i, t] of pm.toks.entries()) {
    if (t.k !== "r") continue;
    const end = pos + t.text.length;
    first ??= t; last = t;
    if (!src && (fmt === "before" ? from > pos && from <= end : from >= pos && from < end)) { src = t; srcAt = i; srcEnd = end; }
    pos = end;
  }
  src ??= fmt === "before" ? first : last;
  // typing at the end of a run goes into that run, not behind the bookmark or field mark that follows it
  if (ins && to === from && fmt === "before" && src && srcAt >= 0 && srcEnd === from) {
    const toks = pm.toks.slice();
    toks[srcAt] = { k: "r", open: src.open, rpr: src.rpr, text: src.text + ins };
    return { ...pm, toks };
  }
  const toks = pm.toks.slice();
  const a = cut(toks, from);
  const b = to > from ? cut(toks, to) : a;
  toks.splice(a, b - a);
  if (ins) {
    const open = src?.open ?? "<w:r>", rpr = src?.rpr ?? "";
    const prev = toks[a - 1], next = toks[a];
    if (prev && prev.k === "r" && prev.open === open && prev.rpr === rpr) toks[a - 1] = { k: "r", open, rpr, text: prev.text + ins };
    else if (next && next.k === "r" && next.open === open && next.rpr === rpr) toks[a] = { k: "r", open, rpr, text: ins + next.text };
    else toks.splice(a, 0, { k: "r", open, rpr, text: ins });
  }
  return { ...pm, toks: toks.filter(t => t.k !== "r" || t.text !== "" || t.raw !== undefined) };
}

/** A paragraph cut at text offset `off` in two token lists; open containers are closed in the first and reopened in the second. */
export function splitToks(toks: Tok[], off: number): [Tok[], Tok[]] {
  const t = toks.slice();
  const i = cut(t, off);
  const head = t.slice(0, i), tail = t.slice(i);
  const open: Extract<Tok, { k: "o" }>[] = [];
  for (const k of head) { if (k.k === "o") open.push(k); else if (k.k === "c") open.pop(); }
  for (let j = open.length - 1; j >= 0; j--) head.push({ k: "c", name: open[j].name });
  return [head, [...open, ...tail]];
}

/* ---------- properties as XML children ---------- */

const PPR = "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange".split(" ");
const RPR = "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange".split(" ");

/** `<w:pPr>` or `<w:rPr>` text with the child `name` replaced by `xml` (null removes it), put where the schema wants it. */
export function setChild(holder: string, tag: "w:pPr" | "w:rPr", name: string, xml: string | null): string {
  const order = tag === "w:pPr" ? PPR : RPR;
  let open = `<${tag}>`, ks: XEl[] = [], x = holder;
  if (holder) {
    const [el] = kids(holder, 0, holder.length);
    open = holder.slice(0, el.ts); ks = el.self ? [] : kids(holder, el.ts, el.te); x = holder;
    if (el.self) open = open.replace(/\/>$/, ">");
  }
  const mine = order.indexOf(name.replace(/^w:/, ""));
  const parts: string[] = [];
  let placed = xml === null;
  for (const k of ks) {
    if (k.name === name) continue;
    const o = order.indexOf(k.name.replace(/^w:/, ""));
    if (!placed && o > mine) { parts.push(xml!); placed = true; }
    parts.push(x.slice(k.s, k.e));
  }
  if (!placed) parts.push(xml!);
  return parts.length ? `${open}${parts.join("")}</${tag}>` : "";
}
export function hasChild(holder: string, name: string): boolean {
  if (!holder) return false;
  const [el] = kids(holder, 0, holder.length);
  return !el.self && kids(holder, el.ts, el.te).some(k => k.name === name);
}
export function childXml(holder: string, name: string): string | null {
  if (!holder) return null;
  const [el] = kids(holder, 0, holder.length);
  if (el.self) return null;
  const k = kids(holder, el.ts, el.te).find(c => c.name === name);
  return k ? holder.slice(k.s, k.e) : null;
}

/** Bold, italic or underline on [from, to): `on` adds it, otherwise it is removed; `inherited` says the run stays bold through a style. */
export type Fmt = "b" | "i" | "u";
const FMT_XML: Record<Fmt, string> = { b: "<w:b/>", i: "<w:i/>", u: '<w:u w:val="single"/>' };
const FMT_OFF: Record<Fmt, string> = { b: '<w:b w:val="0"/>', i: '<w:i w:val="0"/>', u: '<w:u w:val="none"/>' };
export function formatRange(pm: PM, from: number, to: number, f: Fmt, on: boolean, stillOn: (rpr: string) => boolean): PM {
  if (to <= from) return pm;
  const toks = pm.toks.slice();
  const a = cut(toks, from), b = cut(toks, to);
  for (let i = a; i < b; i++) {
    const t = toks[i];
    if (t.k !== "r") continue;
    let rpr = setChild(t.rpr, "w:rPr", "w:" + f, on ? FMT_XML[f] : null);
    if (!on && stillOn(rpr)) rpr = setChild(rpr, "w:rPr", "w:" + f, FMT_OFF[f]);
    toks[i] = { k: "r", open: t.open, rpr, text: t.text };
  }
  return { ...pm, toks };
}
/** Does every run in [from, to) have the format (by `has` on its w:rPr)? An empty range asks the run before. */
export function allHave(pm: PM, from: number, to: number, has: (rpr: string) => boolean): boolean {
  let pos = 0, seen = false;
  for (const t of pm.toks) {
    if (t.k !== "r") continue;
    const end = pos + t.text.length;
    if (end > from && pos < to && !has(t.rpr)) return false;
    if (end > from && pos < to) seen = true;
    pos = end;
  }
  return seen;
}

/* ---------- paragraph properties ---------- */

export function setStyle(ppr: string, styleId: string | null): string {
  let p = setChild(ppr, "w:pPr", "w:outlineLvl", null);
  p = setChild(p, "w:pPr", "w:pStyle", styleId ? `<w:pStyle w:val="${styleId}"/>` : null);
  return p;
}
export function setNum(ppr: string, numId: string | null, level = 0): string {
  return setChild(ppr, "w:pPr", "w:numPr", numId === null ? null : `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
}
export const styleIdOf = (ppr: string): string | undefined => { const k = childXml(ppr, "w:pStyle"); return k ? attrOf(k, "w:val") : undefined; };
export const numOf = (ppr: string): { id: string; level: number } | null => {
  const n = childXml(ppr, "w:numPr");
  if (!n) return null;
  return { id: /<w:numId[^>]*w:val="([^"]*)"/.exec(n)?.[1] ?? "0", level: +(/<w:ilvl[^>]*w:val="([^"]*)"/.exec(n)?.[1] ?? 0) };
};

/* ---------- splitting and joining ---------- */

/** The paragraph properties of the paragraph after an Enter: the same, but a heading or title is followed by body text. */
export function followPpr(ppr: string, bodyStyle: string | null, isHeading: boolean): string {
  let p = ppr;
  if (childXml(p, "w:sectPr")) p = setChild(p, "w:pPr", "w:sectPr", null);
  if (isHeading) p = setStyle(p, bodyStyle);
  return p;
}
export function splitPara(pm: PM, off: number, tailPpr: string): [PM, PM] {
  const [h, t] = splitToks(pm.toks, off);
  const sect = childXml(pm.ppr, "w:sectPr");
  const headPpr = sect ? setChild(pm.ppr, "w:pPr", "w:sectPr", null) : pm.ppr;
  return [{ open: pm.open, ppr: headPpr, toks: h }, { open: "<w:p>", ppr: sect ? setChild(tailPpr, "w:pPr", "w:sectPr", sect) : tailPpr, toks: t }];
}
export function joinParas(a: PM, b: PM): PM {
  const empty = textOf(a) === "" && !imagesOf(a);
  let ppr = empty ? b.ppr : a.ppr;
  const sect = childXml(b.ppr, "w:sectPr");
  if (sect && !childXml(ppr, "w:sectPr")) ppr = setChild(ppr, "w:pPr", "w:sectPr", sect);
  return { open: a.open, ppr, toks: [...a.toks, ...b.toks] };
}

/* ---------- pictures ---------- */

export function removeImage(pm: PM, ord: number): PM | null {
  let n = 0;
  for (let i = 0; i < pm.toks.length; i++) {
    const t = pm.toks[i];
    if (t.k !== "x" || !t.img) continue;
    if (ord < n + t.img) { const toks = pm.toks.slice(); toks.splice(i, 1); return { ...pm, toks }; }
    n += t.img;
  }
  return null;
}

/* ---------- tracked changes ---------- */

export interface Change { kind: "ins" | "del"; tid: string }
export function changesOf(pm: PM): Change[] {
  const out: Change[] = [];
  for (const t of pm.toks) if (t.k === "o" && (t.name === "w:ins" || t.name === "w:del")) out.push({ kind: t.name === "w:ins" ? "ins" : "del", tid: attrOf(t.xml, "w:id") ?? "" });
  return out;
}
/** Accepts or rejects the changes of one paragraph (`tid`: only that one). Returns the same model when nothing applies. */
export function resolveChanges(pm: PM, accept: boolean, tid?: string): PM {
  const out: Tok[] = [];
  let changed = false;
  const stack: { name: string; drop: boolean; unwrap: boolean }[] = [];
  const dropping = () => stack.some(s => s.drop);
  for (const t of pm.toks) {
    if (t.k === "o") {
      const ch = (t.name === "w:ins" || t.name === "w:del") && (tid === undefined || attrOf(t.xml, "w:id") === tid);
      if (ch) {
        changed = true;
        const keep = (t.name === "w:ins") === accept; // accept ins, reject del: the content stays
        stack.push({ name: t.name, drop: !keep, unwrap: true });
      } else { stack.push({ name: t.name, drop: false, unwrap: false }); if (!dropping()) out.push(t); }
      continue;
    }
    if (t.k === "c") {
      const s = stack.pop();
      if (s && !s.unwrap && !dropping()) out.push(t);
      continue;
    }
    if (!dropping()) out.push(t);
  }
  return changed ? { ...pm, toks: out } : pm;
}
