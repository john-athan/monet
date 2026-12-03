// The reading view: a docx as a column of text (blocks in groups of 50 with content-visibility), and markdown the
// same way. Links are shown, never followed; pictures load when they come near the screen.
import type { Block, Doc, Run, TextDoc } from "../types";
import { parseMarkdown, inline, type Block as MdBlock, type Inline } from "../../client/lib/markdown";
import { splitTables } from "./mdtable";
import { h, errorBox } from "./dom";
import { DomFinder, findBar } from "./find";
import type { Entry } from "./entries";
import type { View } from "./view";
import type { Cmd } from "./keys";

const GROUP = 50;

function lum(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}
const isDark = () => document.documentElement.dataset.light === "nacht";

/** Blocks go into sections of 50; a section outside the screen is not laid out. */
class Groups {
  cur: HTMLElement | null = null;
  n = 0;
  constructor(private col: HTMLElement) {}
  add(el: Node) {
    if (!this.cur || this.n >= GROUP) { this.cur = h("section", { class: "grp" }); this.col.append(this.cur); this.n = 0; }
    this.cur.append(el); this.n++;
  }
}

function scaffold(extraClass = "") {
  const scroller = h("div", { class: "reading", tabindex: 0 });
  const col = h("article", { class: "rcol " + extraClass });
  scroller.append(col);
  const side = h("nav", { class: "outline", "aria-label": "Gliederung" });
  const root = h("div", { class: "readwrap" }, side, scroller);
  const finder = new DomFinder(col);
  const bar = findBar(q => finder.run(q), d => finder.step(d), () => { finder.clear(); scroller.focus(); });
  root.append(bar.el);
  const key = (cmd: Cmd): boolean => {
    if (cmd === "find") { bar.open(); return true; }
    if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
    if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
    return false;
  };
  return { root, scroller, col, side, key, bar };
}

/* ---------- docx ---------- */

function runNode(r: Run): Node {
  if (r.text === "\n") return h("br");
  const st: string[] = [];
  if (r.b) st.push("font-weight:600");
  if (r.i) st.push("font-style:italic");
  const dec = [r.u ? "underline" : "", r.s ? "line-through" : ""].filter(Boolean).join(" ");
  if (dec) st.push("text-decoration:" + dec);
  if (r.color) { const l = lum(r.color); if (!(isDark() && l < 0.35) && !(!isDark() && l > 0.85)) st.push("color:" + r.color); }
  if (r.mark) st.push(`background:${r.mark};color:#22252B`);
  let n: HTMLElement = h("span", st.length ? { style: st.join(";") } : null, r.text);
  if (r.href) { n.className = "lnk"; n.title = r.href; }
  if (r.sup) n = h("sup", null, n);
  if (r.sub) n = h("sub", null, n);
  return n;
}

function blockEl(b: Block, imgs: (img: HTMLImageElement, id: string) => void): HTMLElement {
  if (b.t === "break") return h("hr", { class: "pb" });
  if (b.t === "img") {
    const img = h("img", { alt: b.alt ?? "", decoding: "async" });
    img.style.aspectRatio = `${b.w || 4} / ${b.h || 3}`;
    img.style.width = `min(100%, ${b.w > 0 && b.w < 4000 ? b.w : 600}px)`;
    imgs(img, b.id);
    return h("figure", { class: "im" }, img);
  }
  if (b.t === "table") {
    const t = h("table", null, ...b.rows.map(r => h("tr", null, ...r.cells.map(c => {
      const td = h("td", c.span && c.span > 1 ? { colspan: c.span } : null);
      for (const x of c.blocks) td.append(blockEl(x, imgs));
      return td;
    }))));
    return h("div", { class: "tbl" }, t);
  }
  const tag = b.style === "p" || b.style === "title" ? (b.style === "title" ? "h1" : "p") : b.style === "quote" ? "blockquote" : b.style === "code" ? "pre" : b.style;
  const el = h(tag as "p", { class: `${b.style === "title" ? "title " : ""}${b.list ? "li" : ""}`.trim() || null, style: [b.align ? `text-align:${b.align}` : "", b.list ? `--lv:${b.list.level}` : ""].filter(Boolean).join(";") || null });
  if (b.list) el.append(h("span", { class: "mk" }, b.list.marker));
  const body = b.list ? h("span", { class: "lt" }) : el;
  for (const r of b.runs) body.append(runNode(r));
  if (b.list) el.append(body);
  if (!b.runs.length || b.runs.every(r => r.text === "")) el.append(h("br"));
  return el;
}

export function docxView(e: Entry): View {
  const { root, scroller, col, side, key } = scaffold();
  const groups = new Groups(col), els: HTMLElement[] = [], urls: string[] = [];
  let rendered = 0, outlineN = -1, destroyed = false, queued = false;
  const io = new IntersectionObserver(list => {
    for (const x of list) {
      if (!x.isIntersecting) continue;
      const img = x.target as HTMLImageElement, id = img.dataset.id!;
      io.unobserve(img);
      (e.data as Doc).image(id).then(b => { if (b && !destroyed) { const u = URL.createObjectURL(b); urls.push(u); img.src = u; } }).catch(() => {});
    }
  }, { root: scroller, rootMargin: "800px 0px" });
  const lazy = (img: HTMLImageElement, id: string) => { img.dataset.id = id; io.observe(img); };
  let firstDone!: () => void;
  const ready = new Promise<void>(r => (firstDone = r));

  function render() {
    queued = false;
    if (destroyed) return;
    if (e.err && !rendered) { root.replaceChildren(errorBox()); firstDone(); return; }
    const d = e.data as Doc | null;
    if (!d) return;
    for (; rendered < d.blocks.length; rendered++) {
      const el = blockEl(d.blocks[rendered], lazy);
      els[rendered] = el; groups.add(el);
    }
    if (d.outline.length !== outlineN) {
      outlineN = d.outline.length;
      side.replaceChildren(...d.outline.map(o => h("button", { type: "button", class: "ol", style: `--lv:${Math.max(0, o.level - 1)}`, onclick: () => { els[o.block]?.scrollIntoView({ block: "start" }); scroller.focus({ preventScroll: true }); } }, o.text)));
      root.classList.toggle("has-outline", outlineN > 0);
    }
    firstDone();
  }
  const onProgress = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };
  e.subs.add(onProgress);
  e.ready.then(render);
  return {
    el: root, ready, key, focus: () => scroller.focus({ preventScroll: true }),
    destroy() { destroyed = true; e.subs.delete(onProgress); io.disconnect(); urls.forEach(u => URL.revokeObjectURL(u)); },
  };
}

/* ---------- markdown ---------- */

function inlineEls(list: Inline[]): Node[] {
  return list.map((x): Node => {
    switch (x.t) {
      case "text": return document.createTextNode(x.v);
      case "code": return h("code", null, x.v);
      case "em": return h("em", null, ...inlineEls(x.c));
      case "strong": return h("strong", null, ...inlineEls(x.c));
      case "br": return h("br");
      case "link": return h("span", { class: "lnk", title: x.href }, ...inlineEls(x.c));
    }
  });
}
function mdEl(b: MdBlock): HTMLElement {
  switch (b.t) {
    case "h": return h(("h" + Math.min(6, Math.max(1, b.level))) as "h1", null, ...inlineEls(b.c));
    case "p": return h("p", null, ...inlineEls(b.c));
    case "code": return h("pre", null, h("code", null, b.v));
    case "quote": return h("blockquote", null, ...b.c.map(mdEl));
    case "hr": return h("hr");
    case "list": {
      const l = h(b.ordered ? "ol" : "ul", b.ordered && b.start !== 1 ? { start: b.start } : null);
      for (const it of b.items) l.append(h("li", null, ...it.map(mdEl)));
      return l;
    }
  }
}

export function markdownView(e: Entry): View {
  const { root, scroller, col, key } = scaffold("md");
  let destroyed = false, lastN = 0;
  let firstDone!: () => void;
  const ready = new Promise<void>(r => (firstDone = r));
  function render() {
    if (destroyed) return;
    if (e.err && !lastN) { root.replaceChildren(errorBox()); firstDone(); return; }
    const t = e.data as TextDoc | null;
    if (!t) return;
    // re-render when the text doubled, and once at the end
    if (!(t.done ? lastN !== -1 : t.lines.length >= Math.max(1, lastN * 2))) return;
    lastN = t.done ? -1 : t.lines.length;
    col.replaceChildren();
    const groups = new Groups(col);
    for (const seg of splitTables(t.lines)) {
      if (seg.t === "md") { for (const b of parseMarkdown(seg.src)) groups.add(mdEl(b)); continue; }
      const cell = (tag: "th" | "td", x: string, a: string) => h(tag, a ? { style: `text-align:${a}` } : null, ...inlineEls(inline(x)));
      groups.add(h("div", { class: "tbl" }, h("table", { class: "md-t" },
        h("thead", null, h("tr", null, ...seg.head.map((x, c) => cell("th", x, seg.align[c])))),
        h("tbody", null, ...seg.rows.map(r => h("tr", null, ...seg.head.map((_, c) => cell("td", r[c] ?? "", seg.align[c]))))))));
    }
    firstDone();
  }
  e.subs.add(render);
  e.ready.then(render);
  return {
    el: root, ready, key, focus: () => scroller.focus({ preventScroll: true }),
    destroy() { destroyed = true; e.subs.delete(render); },
  };
}
