// The reading view: a docx as a column of text (blocks in groups of 50 with content-visibility), and markdown the
// same way. Links are shown, never followed; pictures load when they come near the screen.
import type { Block, Doc, Run, TextDoc } from "../types";
import { parseMarkdown, inline, type Block as MdBlock, type Inline } from "../../client/lib/markdown";
import { splitTables } from "./mdtable";
import { h, errorBox } from "./dom";
import { DomFinder, findBar, type Replacer } from "./find";
import type { Entry } from "./entries";
import type { View } from "./view";
import type { Cmd } from "./keys";
import type { Ctx } from "./view";
import { DocxEdit } from "../edit/docx";
import { saveBytes } from "../edit/editor";
import { fileBytes } from "./bridge";
import { editing, type Keep } from "./readedit";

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
  const col = h("div", { class: "rcol " + extraClass });
  scroller.append(col);
  const side = h("nav", { class: "outline", "aria-label": "Gliederung" });
  const root = h("div", { class: "readwrap" }, side, scroller);
  const finder = new DomFinder(col);
  function outline(headings: { target: HTMLElement; level: number; text: string }[]) {
    side.replaceChildren(h("div", { class: "outline-title" }, "Gliederung"));
    for (const { target, level, text } of headings) {
      const button = h("button", { type: "button", class: "ol", style: `--lv:${Math.max(0, level - 1)}`,
        onclick: () => {
          side.querySelector("[aria-current]")?.removeAttribute("aria-current");
          button.setAttribute("aria-current", "location");
          target.scrollIntoView({ block: "start" });
          scroller.focus({ preventScroll: true });
        },
      }, text);
      side.append(button);
    }
    root.classList.toggle("has-outline", headings.length > 0);
  }
  function outlineFromDom() {
    const hs = [...col.querySelectorAll<HTMLElement>("h1:not(.title),h2,h3,h4,h5,h6")].filter(x => !x.closest("td") && x.textContent?.trim());
    outline(hs.map(target => ({ target, level: +target.tagName[1], text: target.textContent!.trim().slice(0, 200) })));
  }
  // a view that edits swaps these for its own finder (matches across runs) and gives the bar a replacer
  const impl = { run: (q: string) => finder.run(q), step: (d: 1 | -1) => finder.step(d), clear: () => finder.clear(), replacer: (): Replacer | null => null };
  const bar = findBar(q => impl.run(q), d => impl.step(d), () => { impl.clear(); scroller.focus(); }, () => impl.replacer());
  root.append(bar.el);
  const key = (cmd: Cmd): boolean => {
    if (cmd === "find") { bar.open(); return true; }
    if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
    if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
    return false;
  };
  return { root, scroller, col, outline, outlineFromDom, key, bar, impl, dispose: () => finder.clear() };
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
  if (r.tc) n = h(r.tc === "ins" ? "ins" : "del", { class: "tc", "data-tid": r.tid ?? "" }, n);
  return n;
}

export function blockEl(b: Block, imgs: (img: HTMLImageElement, id: string) => void): HTMLElement {
  if (b.t === "break") return h("hr", { class: "pb" });
  if (b.t === "img") {
    const img = h("img", { alt: b.alt ?? "", decoding: "async" });
    img.style.aspectRatio = `${b.w || 4} / ${b.h || 3}`;
    img.style.width = `min(100%, ${b.w > 0 && b.w < 4000 ? b.w : 600}px)`;
    imgs(img, b.id);
    return h("figure", { class: "im", ...(b.pi !== undefined ? { "data-img": b.pi, "data-ord": b.ord ?? 0, contenteditable: "false" } : {}) }, img);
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
  const el = h(tag as "p", { "data-pi": b.pi, "data-k": b.style, "data-num": b.list ? b.num : null, "data-lv": b.list ? b.list.level : null, class: `${b.style === "title" ? "title " : ""}${b.list ? "li" : ""}`.trim() || null, style: [b.align ? `text-align:${b.align}` : "", b.list ? `--lv:${b.list.level}` : ""].filter(Boolean).join(";") || null });
  if (b.list) el.append(h("span", { class: "mk", contenteditable: "false" }, b.list.marker));
  const body = b.list ? h("span", { class: "lt" }) : el;
  for (const r of b.runs) body.append(runNode(r));
  if (b.list) el.append(body);
  if (!b.runs.length || b.runs.every(r => r.text === "")) el.append(h("br"));
  return el;
}

export function docxView(e: Entry, ctx?: Ctx): View {
  const { root, scroller, col, outline, outlineFromDom, key, bar, impl, dispose } = scaffold();
  const groups = new Groups(col), els: HTMLElement[] = [], urls: string[] = [];
  let rendered = 0, outlineN = -1, destroyed = false, queued = false, armed: ReturnType<typeof editing> | null = null, arming = false;
  let wanted = ctx?.keep as Keep | undefined;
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

  /** Comes back to where the view was before a save: the paragraph at the top, and the caret. */
  function applyKeep() {
    if (!wanted) return;
    const k = wanted;
    const target = k.top ? col.querySelector<HTMLElement>(`[data-pi="${k.top.pi}"]`) : null;
    const d = e.data as Doc;
    if (k.top && !target && !d.done) return;
    wanted = undefined;
    if (target && k.top) {
      // sections that were not laid out have a guessed height: place the paragraph again until the layout stops moving
      const dy = k.top.dy;
      let calm = 0, left = 40, mine = false;
      const stop = () => { if (!mine) left = 0; };
      scroller.addEventListener("wheel", stop, { once: true, passive: true }); scroller.addEventListener("touchstart", stop, { once: true, passive: true });
      const place = () => {
        if (destroyed || left-- <= 0) return;
        const delta = target.getBoundingClientRect().top - (scroller.getBoundingClientRect().top + dy);
        if (Math.abs(delta) > 1) { calm = 0; mine = true; scroller.scrollTop += delta; mine = false; } else calm++;
        if (calm < 4) requestAnimationFrame(place);
      };
      place();
    } else scroller.scrollTop = k.scroll;
  }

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
    if (d.outline.length !== outlineN && !armed) {
      outlineN = d.outline.length;
      outline(d.outline.map(o => ({ target: els[o.block], level: o.level, text: o.text })));
    }
    applyKeep();
    if (e.done && d.done && d.env && !arming && !armed && !ctx?.row.ro) void arm(d);
    firstDone();
  }

  async function arm(d: Doc) {
    arming = true;
    try {
      const model = await DocxEdit.open(fileBytes(e.item), d.env!);
      if (destroyed) return;
      const ed = editing({ col, scroller, doc: d, model, ctx, render: b => blockEl(b, lazy), outline: outlineFromDom });
      armed = ed;
      impl.run = ed.run; impl.step = ed.step; impl.clear = () => ed.clearFind(); impl.replacer = () => ed.replacer;
      v.editor = { log: ed.log, save: saveBytes(() => model.toBytes()) };
      const k = ctx?.keep as Keep | undefined;
      if (k?.sel && k.focus) {
        const id = (i: number) => model.recs[i]?.id;
        const a = id(k.sel.a.id), b = id(k.sel.b.id);
        if (a !== undefined && b !== undefined) ed.restoreSel({ a: { id: a, off: k.sel.a.off }, b: { id: b, off: k.sel.b.off } });
      }
      ctx?.changed();
    } catch { /* the file stays read only */ } finally { arming = false; }
  }
  const onProgress = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };
  e.subs.add(onProgress);
  e.ready.then(render);
  const v: View = {
    el: root, ready,
    key(cmd: Cmd) {
      if (cmd === "find") { bar.open(); return true; }
      if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
      if (armed?.key(cmd)) return true;
      if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
      return key(cmd);
    },
    focus: () => { if (!armed || !wanted) scroller.focus({ preventScroll: true }); },
    paste: t => armed?.paste(t) ?? false,
    cut: () => armed?.cut() ?? null,
    keep: () => (armed ? armed.keep() : { top: null, scroll: scroller.scrollTop, sel: null, focus: false } as Keep),
    destroy() { destroyed = true; dispose(); armed?.destroy(); e.subs.delete(onProgress); io.disconnect(); urls.forEach(u => URL.revokeObjectURL(u)); },
  };
  return v;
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
  const { root, scroller, col, outlineFromDom, key, dispose } = scaffold("md");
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
    if (t.done) outlineFromDom();
    firstDone();
  }
  e.subs.add(render);
  e.ready.then(render);
  return {
    el: root, ready, key, focus: () => scroller.focus({ preventScroll: true }),
    destroy() { destroyed = true; dispose(); e.subs.delete(render); },
  };
}
