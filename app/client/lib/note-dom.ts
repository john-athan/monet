// A note's blocks as elements and back (docs/notes.md, "The editor"). Every block is one child of the page; photo rows,
// cards and rules are islands the caret goes round. Text only ever goes into text nodes.
import { isOwn, isWeb, marks, runsText, tidyRuns, webParts, type Block, type Run } from "../../shared/note";
import type { NoteRef } from "../../shared/types";
import { iconSvg } from "../../shared/icons";
import { cut, isAtom, type Pos } from "./note-edit";

export interface Paint {
  ref: (href: string) => NoteRef | undefined;
  /** the address of an own path for whoever reads (another person's library: /bei/<id>/...) */
  to: (href: string) => string;
  srcset: (id: number, w: number, h: number, square: boolean) => string;
  /** the second line of a card, and the format of a file */
  sub: (r: NoteRef) => string; sign: (r: NoteRef) => string;
  edit: boolean;
  theme: () => string;
}
/** An invisible letter beside a reference at the edge of a line, or the caret could not stand there. */
const Z = "\u200b";
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag); if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};
const text = (parent: HTMLElement, cls: string, t: string) => { const e = h("span", cls); e.textContent = t; parent.append(e); return e; };
const ICON: Record<NoteRef["kind"], string> = { foto: "bild", datei: "dokumente", notiz: "notiz", person: "personen", ort: "ort", album: "album", moment: "kalender", serie: "folge", ordner: "ordner", suche: "suche" };
const icon = (p: Paint, name: string, size: number) => { const e = h("span", "ic", { "aria-hidden": "true" }); e.innerHTML = iconSvg(name, p.theme() as never, size, 1.7); return e; };
const link = (p: Paint, href: string, cls: string) => { const own = isOwn(href), a = h("a", cls, { href: own ? p.to(href) : href, "data-href": href }); if (!own) { a.target = "_blank"; a.rel = "noopener noreferrer"; } a.draggable = false; return a; };

function img(p: Paint, id: number, w: number, ht: number, color: string, square: boolean, sizes: string, alt = "") {
  const i = h("img", "", { width: String(w || 4), height: String(ht || 3), alt, loading: "lazy", decoding: "async", draggable: "false", sizes });
  i.style.background = color; i.srcset = p.srcset(id, w || 4, ht || 3, square); i.src = `/media/${id}/m`;
  i.onerror = () => { i.style.visibility = "hidden"; };
  return i;
}
/** The small picture that stands for a reference: a photo, a face, the cover of a file, else its icon. */
function thumb(p: Paint, r: NoteRef | undefined, href: string, size: number): HTMLElement {
  const box = h("span", `th${r?.kind === "person" ? " round" : ""}`, { "aria-hidden": "true" });
  if (!r) box.append(icon(p, isWeb(href) ? "extern" : "verbinden", Math.round(size * 0.46)));
  else if (r.face != null && !r.gone) { const i = h("img", "", { alt: "", width: String(size), height: String(size), draggable: "false", src: `/media/face/${r.face}` }); box.append(i); }
  else if (r.item && !r.gone) box.append(img(p, r.item.id, r.item.w, r.item.h, r.item.color, true, `${size}px`));
  else if (r.doc && r.doc.kind !== "note" && !r.gone) {
    const s = text(box, "sg", p.sign(r));
    if (r.doc.state === "ok" && r.doc.w > 0) { const i = h("img", "", { alt: "", draggable: "false", src: `/media/doc/${r.doc.id}/c`, loading: "lazy" }); i.onerror = () => i.remove(); s.after(i); }
  } else box.append(icon(p, ICON[r.kind], Math.round(size * 0.46)));
  return box;
}
const GONE = "Gibt es nicht mehr";

export function runNodes(p: Paint, runs: Run[]): Node[] {
  const out: Node[] = [];
  runs.forEach((r, k) => {
    let nodes: Node[] = [];
    if (r.href && isOwn(r.href)) {
      const ref = p.ref(r.href), a = link(p, r.href, `chip${ref?.gone ? " gone" : ""}`);
      a.dataset.t = r.t; if (p.edit) a.contentEditable = "false";
      a.append(thumb(p, ref, r.href, 20)); text(a, "ct", (!ref?.gone && ref?.title) || r.t || GONE);
      if (ref?.gone) a.title = GONE;
      const edge = (x: Run | undefined, start: boolean) => !x || (x.href && isOwn(x.href)) || (start ? x.t.startsWith("\n") : x.t.endsWith("\n"));
      if (p.edit && k === 0) nodes.push(document.createTextNode(Z));
      nodes.push(a);
      if (p.edit && edge(runs[k + 1], true)) nodes.push(document.createTextNode(Z));
    } else {
      r.t.split("\n").forEach((t, i) => { if (i) nodes.push(h("br")); if (t) nodes.push(document.createTextNode(t)); });
      const wrap = (e: HTMLElement) => { e.append(...nodes); nodes = [e]; };
      if (r.m?.includes("c")) wrap(h("code"));
      if (r.href) wrap(link(p, r.href, "lk"));
      if (r.m?.includes("s")) wrap(h("s"));
      if (r.m?.includes("i")) wrap(h("em"));
      if (r.m?.includes("b")) wrap(h("strong"));
    }
    out.push(...nodes);
  });
  // a line that is empty or ends in a break needs a last one that only holds it open
  if (!runs.length || runsText(runs).endsWith("\n")) out.push(h("br"));
  return out;
}

const TAG: Partial<Record<Block["k"], keyof HTMLElementTagNameMap>> = { h1: "h2", h2: "h3", quote: "blockquote" };
const kept = new WeakMap<Element, Block>();
export function blockEl(p: Paint, b: Block): HTMLElement {
  if (isAtom(b)) return atomEl(p, b);
  const e = h(TAG[b.k] ?? "div", `nb ${b.k}`, { "data-k": b.k });
  if (b.d !== undefined) { e.dataset.d = String(b.d); e.style.setProperty("--d", String(b.d)); }
  if (b.n) e.dataset.n0 = String(b.n);
  if (b.k === "todo") {
    e.toggleAttribute("data-done", !!b.done);
    if (!p.edit) { e.setAttribute("role", "checkbox"); e.setAttribute("aria-checked", String(!!b.done)); e.setAttribute("aria-readonly", "true"); }
  }
  e.append(...runNodes(p, b.runs ?? []));
  return e;
}
function atomEl(p: Paint, b: Block): HTMLElement {
  const e = h("div", `nb atom ${b.k}`, { "data-k": b.k });
  if (p.edit) e.contentEditable = "false";
  kept.set(e, b);
  const rm = (parent: HTMLElement, label: string, i?: number) => {
    if (!p.edit) return;
    const x = h("button", "rm", { type: "button", "aria-label": label, title: label, tabindex: "-1", ...(i !== undefined ? { "data-i": String(i) } : {}) });
    x.innerHTML = iconSvg("x", p.theme() as never, 14, 2.4); parent.append(x);
  };
  if (b.k === "hr") { e.append(h("span", "dab stroke", { "aria-hidden": "true" })); e.setAttribute("role", "separator"); return e; }
  if (b.k === "photos") {
    const one = b.photos!.length === 1;
    b.photos!.forEach((x, i) => {
      const href = `/foto/${x.id}`, r = p.ref(href), w = r?.item?.w || 4, ht = r?.item?.h || 3, a = link(p, href, `ph${r?.gone ? " gone" : ""}`), f = h("span", "fr");
      const ratio = Math.min(3, Math.max(0.4, w / ht));
      f.style.setProperty("--r", String(ratio));
      if (r?.item) a.append(img(p, x.id, w, ht, r.item.color, false, one ? "(min-width: 760px) 700px, 100vw" : "(min-width: 760px) 350px, 60vw", x.alt || r.title));
      else text(a, "no", r?.gone ? "Dieses Foto gibt es nicht mehr" : "");
      if (r?.item?.kind === "video") { const v = icon(p, "play", 22); v.classList.add("pl"); a.append(v); }
      f.append(a); rm(f, "Foto aus der Notiz nehmen", i); e.append(f);
    });
    e.classList.toggle("one", one);
    return e;
  }
  const r = p.ref(b.href!), a = link(p, b.href!, `cd${r?.gone ? " gone" : ""}`), web = isWeb(b.href!) ? webParts(b.href!) : null, t = h("span", "tx");
  a.append(thumb(p, r, b.href!, 52));
  text(t, "tt", web ? b.title || web.host : (!r?.gone && r?.title) || b.title || GONE);
  const second = web ? (b.title ? web.host : web.rest) : r?.gone ? GONE : r ? p.sub(r) : "";
  if (second) text(t, "ts", second);
  a.append(t); if (web) a.append(icon(p, "extern", 18));
  e.append(a); rm(e, "Aus der Notiz nehmen");
  return e;
}

/* ---------- reading ---------- */
const chip = (n: Node): n is HTMLElement => n instanceof HTMLElement && n.classList.contains("chip");
const words = (t: string) => t.replaceAll(Z, "").replace(/\u00a0/g, " ");
/** What carries text inside a block, in order: text nodes, breaks and references. */
function* leaves(n: Node): Generator<Node> {
  for (const c of n.childNodes) { if (c.nodeType === 3 || c.nodeName === "BR" || chip(c)) yield c; else yield* leaves(c); }
}
const size = (n: Node) => n.nodeType === 3 ? words((n as Text).data).length : n.nodeName === "BR" ? 1 : (n as HTMLElement).dataset.t!.length;
const M: Record<string, string> = { STRONG: "b", B: "b", EM: "i", I: "i", S: "s", DEL: "s", STRIKE: "s", CODE: "c" };
export function readBlock(e: HTMLElement): Block {
  const own = kept.get(e);
  if (own) return own;
  const runs: Run[] = [], all = [...leaves(e)], last = all.at(-1);
  for (const n of all) {
    if (n === last && n.nodeName === "BR") break;
    if (chip(n)) { runs.push({ t: n.dataset.t!, href: n.dataset.href! }); continue; }
    let m = "", href: string | undefined;
    for (let a = n.parentElement; a && a !== e; a = a.parentElement) { m += M[a.nodeName] ?? ""; if (a.nodeName === "A" && a.dataset.href) href = a.dataset.href; }
    // a link whose words were its address follows them while they are changed; without words it is gone
    runs.push({ t: n.nodeName === "BR" ? "\n" : words((n as Text).data).replace(/\n/g, " "), ...(m ? { m: marks(m) } : {}), ...(href ? { href } : {}) });
  }
  const k = (e.dataset.k ?? "p") as Block["k"];
  return { k, ...(e.dataset.d !== undefined ? { d: Number(e.dataset.d) } : {}), ...(k === "todo" ? { done: e.hasAttribute("data-done") } : {}), ...(e.dataset.n0 ? { n: Number(e.dataset.n0) } : {}), runs: tidyRuns(runs) };
}
/** Numbers of the numbered lists, and which quotes stand together: what depends on the neighbours. */
export function renumber(els: HTMLElement[]) {
  const count: number[] = [];
  els.forEach((e, i) => {
    const k = e.dataset.k, d = Number(e.dataset.d ?? 0);
    if (k === "ol") { count.length = Math.min(count.length, d + 1); while (count.length < d) count.push(0); count[d] = count[d] === undefined ? Number(e.dataset.n0 ?? 1) : count[d] + 1; const n = `${count[d]}.`; if (e.dataset.n !== n) e.dataset.n = n; }
    else count.length = k === "ul" || k === "todo" ? Math.min(count.length, d) : 0;
    e.classList.toggle("on-q", k === "quote" && els[i - 1]?.dataset.k === "quote");
  });
}

/* ---------- places ---------- */
/** A place of the DOM's selection as block and offset. */
export function posOf(root: HTMLElement, els: HTMLElement[], node: Node, offset: number): Pos | null {
  if (node === root) { const b = Math.min(offset, els.length - 1); return b < 0 ? null : offset > b ? { b, o: Infinity } : { b, o: 0 }; }
  let top: Node | null = node;
  while (top && top.parentNode !== root) top = top.parentNode;
  const b = els.indexOf(top as HTMLElement);
  if (b < 0) return null;
  if (kept.has(top as Element)) return { b, o: 0 };
  let o = 0;
  const stop = node.nodeType === 3 ? null : node.childNodes[offset] ?? null;
  for (const l of leaves(top!)) {
    if (l === node) return { b, o: o + words((l as Text).data.slice(0, offset)).length };
    if (chip(l) && l.contains(node)) return { b, o: o + size(l) };
    if (node.nodeType !== 3) {
      if (stop && (stop === l || stop.contains(l))) return { b, o };
      // past the end of the element the place is in
      if (!stop && (node.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING) && !node.contains(l)) return { b, o };
    }
    o += size(l);
  }
  const all = [...leaves(top!)];
  return { b, o: all.at(-1)?.nodeName === "BR" ? Math.max(0, o - 1) : o };
}
/** The other way: where in the DOM a place is. */
export function domOf(els: HTMLElement[], p: Pos): { node: Node; offset: number } {
  const e = els[Math.max(0, Math.min(p.b, els.length - 1))];
  if (kept.has(e)) return { node: e.parentNode!, offset: els.indexOf(e) };
  let o = p.o;
  const all = [...leaves(e)];
  for (const [k, l] of all.entries()) {
    const n = size(l);
    if (l.nodeType === 3) {
      const next = all[k + 1];
      // the end of a text is the place, except in front of the invisible letter that belongs to the next line's end
      if (o < n || (o === n && !(next && next.nodeType === 3 && (next as Text).data === Z && n > 0))) {
        const t = (l as Text).data; let i = 0, left = o;
        while (i < t.length && (left > 0 || t[i] === Z)) { if (t[i] !== Z) left--; i++; }
        return { node: l, offset: i };
      }
    } else if (o === 0) return { node: l.parentNode!, offset: [...l.parentNode!.childNodes].indexOf(l as ChildNode) };
    o -= n;
  }
  return { node: e, offset: e.childNodes.length && all.at(-1)?.nodeName === "BR" ? e.childNodes.length - 1 : e.childNodes.length };
}

/* ---------- a paste from a page ---------- */
const BLOCKY = /^(P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|FIGURE|FIGCAPTION|TABLE|TBODY|THEAD|TR|UL|OL|LI|DL|DT|DD|PRE|ADDRESS|H[1-6]|BLOCKQUOTE|HR)$/;
/** The words of a page with their headings, lists, marks and links. Pictures of other sites stay there. */
export function fromHtml(html: string, clean: (href: string) => string | null): Block[] {
  const body = new DOMParser().parseFromString(html, "text/html").body, out: Block[] = [];
  let cur: Block | null = null, budget = 20_000;
  const flush = () => { if (cur) { const r = squeeze(cur.runs!); if (r.length || cur.k === "todo") out.push({ ...cur, runs: r }); } cur = null; };
  const walk = (n: Node, as: Omit<Block, "runs">, m: string, href?: string) => {
    if (!budget--) return;
    if (n.nodeType === 3) { const t = (n as Text).data.replace(/[\s\u200b]+/g, " "); if (t !== " " || cur) { cur ??= { ...as, runs: [] }; cur.runs!.push({ t, ...(m ? { m: marks(m) } : {}), ...(href ? { href } : {}) }); } return; }
    if (!(n instanceof HTMLElement) || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|TITLE|IFRAME|SVG|HEAD|BUTTON|SELECT|TEXTAREA)$/i.test(n.nodeName)) return;
    const T = n.nodeName, inner = () => n.childNodes.forEach(c => walk(c, as, m, href));
    if (T === "BR") { if (cur) cur.runs!.push({ t: "\n" }); return; }
    if (T === "HR") { flush(); out.push({ k: "hr" }); return; }
    if (T === "INPUT") { if ((n as HTMLInputElement).type === "checkbox") { as = { k: "todo", d: as.d ?? 0, done: n.hasAttribute("checked") }; if (cur) Object.assign(cur, as); else cur = { ...as, runs: [] }; } return; }
    if (T === "TD" || T === "TH") { inner(); if (cur && n.nextElementSibling) cur.runs!.push({ t: " · " }); return; }
    if (T === "A") { const to = clean(n.getAttribute("href") ?? ""); n.childNodes.forEach(c => walk(c, as, m, to ?? href)); return; }
    const w = n.style?.fontWeight, mk = (M[T] ?? "") + (w && (w === "bold" || Number(w) >= 600) ? "b" : "") + (n.style?.fontStyle === "italic" ? "i" : "");
    if (!BLOCKY.test(T)) { const keep = T === "B" && w === "normal" ? "" : mk; n.childNodes.forEach(c => walk(c, as, m + keep, href)); return; }
    flush();
    let next = as;
    if (T === "H1") next = { k: "h1" }; else if (/^H[2-6]$/.test(T)) next = { k: "h2" }; else if (T === "BLOCKQUOTE") next = { k: "quote" };
    else if (T === "UL" || T === "OL") next = { k: T === "OL" ? "ol" : "ul", d: as.k === "ul" || as.k === "ol" || as.k === "todo" ? Math.min(3, (as.d ?? 0) + 1) : 0 };
    n.childNodes.forEach(c => walk(c, next, m, href));
    flush();
  };
  walk(body, { k: "p" }, "");
  flush();
  return out;
}
function squeeze(runs: Run[]): Run[] {
  const out: Run[] = [];
  let end = " ";
  for (const r of runs) { let t = r.t; if (/[ \n]$/.test(end)) t = t.replace(/^ +/, ""); if (!t) continue; if (t === "\n" && out.length) out[out.length - 1].t = out.at(-1)!.t.replace(/ +$/, ""); end = t; out.push({ ...r, t }); }
  const all = tidyRuns(out), n = runsText(all).length, from = n - runsText(all).trimStart().length, to = runsText(all).trimEnd().length;
  return tidyRuns(cut(all, from, Math.max(from, to)));
}
