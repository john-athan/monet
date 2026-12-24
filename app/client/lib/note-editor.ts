// The editor of a note (docs/notes.md, "The editor"): one editable page whose children are the note's blocks. The browser
// types inside a line (so keyboards, dictation and correction work as everywhere); whatever changes more than one line
// goes through the steps of lib/note-edit.ts, and only the blocks a step changed are painted again.
import { cleanHref, isOwn, linkify, ownPath, parse, runsText, write, type Block, type BlockKind } from "../../shared/note";
import { asking, at, backAtStart, between, collapsed, cut, deleteAtEnd, dropAtom, dropPhoto, enter, family, fromText, indent, insertBlocks, insertPhotos, insertRef, insertRuns, isAtom, len, marksAt, move, ordered, remove, setKind, signs, tickAt, toggleMark, toText, withTail, type Pos, type Sel, type Step } from "./note-edit";
import { blockEl, domOf, fromHtml, posOf, readBlock, renumber, type Paint } from "./note-dom";

export interface Caret { kind: BlockKind | null; marks: string; depth: number; /** the web link the caret is in */ link: string | null; asking: { q: string } | null; undo: boolean; redo: boolean; block: HTMLElement | null }
export interface Options {
  paint: Paint;
  onchange: (doc: Block[]) => void;
  oncaret: (c: Caret) => void;
  /** a reference or a photo was pressed */
  onopen: (href: string, e: MouseEvent) => void;
  onfiles: (files: File[]) => void;
  /** paths that came in with a paste: looked up, then painted (`repaint`) */
  onpaths: (hrefs: string[]) => void;
  onlink: () => void;
  origin: string;
}
const MIME = "text/x-monet-note";
const MAC = /Mac|iP(hone|ad)/.test(navigator.platform);
type Snap = { doc: Block[]; sel: Sel };

export class NoteEditor {
  doc: Block[];
  private els: HTMLElement[] = [];
  private sel: Sel = at(0, 0);
  private pick: number | null = null;
  private undos: Snap[] = []; private redos: Snap[] = [];
  private typedAt = 0; private composing = false; private off: AbortController; private frame = 0;
  private quietAsk = "";

  constructor(private root: HTMLElement, blocks: Block[], private o: Options) {
    this.doc = withTail(blocks);
    this.off = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void) => root.addEventListener(t, f as EventListener, { signal: this.off.signal });
    on("beforeinput", e => this.before(e as InputEvent)); on("input", e => this.input(e as InputEvent)); on("keydown", e => this.key(e));
    on("compositionstart", () => { if (!collapsed(this.sel) && this.sel.a.b !== this.sel.f.b) this.step(remove(this.doc, this.sel)); this.composing = true; });
    on("compositionend", () => { this.composing = false; this.read(); this.rules(); });
    on("copy", e => this.copy(e)); on("cut", e => { this.copy(e); if (this.pick != null) this.step(dropAtom(this.doc, this.pick)); else if (!collapsed(this.sel)) this.step(remove(this.doc, this.sel)); });
    on("paste", e => this.paste(e)); on("dragstart", e => e.preventDefault());
    // the browser puts the caret at the start when the focus comes back (from a sheet, by Tab); it belongs where it was
    // (not when only the window was away: then the browser kept it)
    let byHand = false, away = false;
    on("pointerdown", e => { byHand = true; this.press(e); }); on("click", e => { byHand = false; this.click(e); }); on("pointercancel", () => { byHand = false; });
    on("focus", () => { if (away && !byHand && this.pick == null) this.place(this.sel); away = false; this.moved(); });
    on("blur", () => { away = !this.focused; if (this.pick == null) this.sel = this.here(); });
    document.addEventListener("selectionchange", () => { cancelAnimationFrame(this.frame); this.frame = requestAnimationFrame(() => this.moved()); }, { signal: this.off.signal });
    this.paint(this.doc, true);
  }
  destroy() { this.off.abort(); cancelAnimationFrame(this.frame); }

  /* ---------- painting ---------- */
  /** Puts `doc` on the page: the blocks that stayed keep their elements, so the caret and running transitions do too. */
  private paint(doc: Block[], all = false) {
    const old = this.doc, els = this.els;
    let a = 0, z = 0;
    const same = (x: Block, y: Block) => x === y || JSON.stringify(x) === JSON.stringify(y);
    if (!all) {
      while (a < old.length && a < doc.length && same(old[a], doc[a])) a++;
      while (z < old.length - a && z < doc.length - a && same(old[old.length - 1 - z], doc[doc.length - 1 - z])) z++;
    }
    const fresh = doc.slice(a, doc.length - z).map(b => blockEl(this.o.paint, b));
    if (all) this.root.replaceChildren(...fresh);
    else {
      for (const e of els.slice(a, els.length - z)) e.remove();
      const before = z ? els[els.length - z] : null;
      for (const e of fresh) this.root.insertBefore(e, before);
    }
    this.els = [...els.slice(0, a), ...fresh, ...(z ? els.slice(els.length - z) : [])];
    this.doc = doc;
    renumber(this.els);
    this.root.toggleAttribute("data-empty", doc.length === 1 && doc[0].k === "p" && !len(doc[0]));
  }
  /** References that were looked up show their names. */
  repaint(hrefs: string[]) {
    const s = new Set(hrefs), hit = (b: Block) => !!(b.href && s.has(b.href)) || !!b.photos?.some(p => s.has(`/foto/${p.id}`)) || !!b.runs?.some(r => r.href && s.has(r.href));
    let any = false;
    this.doc.forEach((b, i) => { if (!hit(b)) return; const e = blockEl(this.o.paint, b); this.els[i].replaceWith(e); this.els[i] = e; any = true; });
    if (any) { renumber(this.els); this.mark(this.pick); if (this.focused) this.place(this.sel); }
  }
  /** Another content (the newer one from the server); what was here stays one undo away. */
  replace(blocks: Block[]) { this.push(); this.pick = null; this.paint(withTail(blocks), true); this.sel = at(0, 0); if (this.focused) this.place(this.sel); this.tell(); }

  get focused() { return document.activeElement === this.root; }
  focus(end = true) { this.root.focus({ preventScroll: true }); if (end) { const b = this.doc.length - 1; this.place(at(b, len(this.doc[b]))); } }
  private place(s: Sel) {
    const d = getSelection(); if (!d) return;
    const a = domOf(this.els, s.a), f = collapsed(s) ? a : domOf(this.els, s.f);
    d.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
    this.sel = s;
  }
  private mark(b: number | null) {
    this.pick = b;
    this.els.forEach((e, i) => e.classList.toggle("on", i === b));
    this.root.classList.toggle("picking", b != null);
  }
  private show() {
    const e = this.pick != null ? this.els[this.pick] : this.els[this.sel.f.b], r = this.pick == null && getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).getBoundingClientRect() : null;
    const box = r && r.height ? r : e?.getBoundingClientRect(), sc = this.root.closest<HTMLElement>("[data-scroll]");
    if (!box || !sc) return;
    const v = sc.getBoundingClientRect();
    if (box.bottom > v.bottom - 24) sc.scrollTop += box.bottom - v.bottom + 60; else if (box.top < v.top + 8) sc.scrollTop += box.top - v.top - 40;
  }

  /* ---------- changing ---------- */
  private push() { this.undos.push({ doc: this.doc, sel: this.sel }); if (this.undos.length > 300) this.undos.shift(); this.redos = []; this.typedAt = 0; }
  /** One step of lib/note-edit.ts: remembered, painted, the caret put where it belongs. */
  step(s: Step, quiet = false) {
    const changed = s.doc !== this.doc;
    if (changed) { this.push(); this.paint(withTail(s.doc)); }
    if (s.pick != null) { this.sel = s.sel; this.mark(s.pick); } else { this.mark(null); if (!quiet || this.focused) { if (!this.focused) this.root.focus({ preventScroll: true }); this.place(s.sel); } else this.sel = s.sel; }
    if (!quiet) this.show();
    if (changed) this.o.onchange(this.doc);
    this.tell();
  }
  undo(back = true) {
    const from = back ? this.undos : this.redos, to = back ? this.redos : this.undos, s = from.pop();
    if (!s) return;
    to.push({ doc: this.doc, sel: this.sel }); this.typedAt = 0;
    this.mark(null); this.paint(s.doc); this.root.focus({ preventScroll: true }); this.place(s.sel); this.show();
    this.o.onchange(this.doc); this.tell();
  }
  /** What the browser typed, taken from the page. Usually that is one line. */
  private read() {
    const kids = [...this.root.children] as HTMLElement[], s = getSelection();
    let next: Block[];
    if (kids.length === this.els.length && kids.every((e, i) => e === this.els[i]) && this.root.childNodes.length === kids.length) {
      const p = s?.anchorNode ? posOf(this.root, this.els, s.anchorNode, s.anchorOffset) : null;
      next = p && !isAtom(this.doc[p.b]) ? this.doc.map((b, i) => i === p.b ? readBlock(this.els[i]) : b) : kids.map(readBlock);
    } else {
      // the browser built something itself (some keyboards join lines on their own): read all of it, paint it properly
      const p = s?.anchorNode ? posOf(this.root, kids, s.anchorNode, s.anchorOffset) : null;
      next = [...this.root.childNodes].flatMap(n => n instanceof HTMLElement ? [readBlock(n)] : n.textContent?.trim() ? [{ k: "p" as const, runs: [{ t: n.textContent }] }] : []);
      this.remember(); this.paint(withTail(next), true); if (p) this.place({ a: p, f: p });
      this.o.onchange(this.doc); return;
    }
    if (JSON.stringify(next) === JSON.stringify(this.doc)) return;
    this.remember();
    this.doc = next;
    this.root.toggleAttribute("data-empty", next.length === 1 && next[0].k === "p" && !len(next[0]));
    this.o.onchange(next);
  }
  /** Typing is undone in stretches, not letter by letter. */
  private remember() { const t = performance.now(); if (t - this.typedAt > 1200 || !this.typedAt) this.push(); this.redos = []; this.typedAt = t; }
  private here(): Sel {
    const s = getSelection();
    if (!s?.anchorNode || !s.focusNode || !this.root.contains(s.anchorNode) || !this.root.contains(s.focusNode)) return this.sel;
    const a = posOf(this.root, this.els, s.anchorNode, s.anchorOffset), f = posOf(this.root, this.els, s.focusNode, s.focusOffset);
    if (!a || !f) return this.sel;
    const fit = (p: Pos) => ({ b: p.b, o: isAtom(this.doc[p.b]) ? 0 : Math.min(p.o, len(this.doc[p.b])) });
    return { a: fit(a), f: fit(f) };
  }

  /* ---------- keys ---------- */
  private before(e: InputEvent) {
    const t = e.inputType, stop = () => e.preventDefault();
    if (t === "historyUndo" || t === "historyRedo") { stop(); this.undo(t === "historyUndo"); return; }
    if (t.startsWith("format")) { stop(); const m = ({ formatBold: "b", formatItalic: "i", formatStrikeThrough: "s" } as const)[t as "formatBold"]; if (m) this.step(toggleMark(this.doc, this.here(), m)); return; }
    if (t === "insertFromPaste" || t === "insertFromDrop" || t === "insertFromYank") { stop(); return; }
    if (e.isComposing && !t.startsWith("delete")) return;
    const s = this.sel = this.here(), { b, o } = s.a, cur = this.doc[b];
    if (this.pick != null) {
      if (t.startsWith("delete")) { stop(); this.step(dropAtom(this.doc, this.pick)); return; }
      if (t.startsWith("insert")) { stop(); const p = this.pick; this.step(insertRuns(this.doc, at(p, 0), t === "insertText" && e.data ? [{ t: e.data }] : [])); return; }
    }
    if (t === "insertParagraph") { stop(); this.step(enter(this.doc, s)); return; }
    if (t === "insertLineBreak") { stop(); this.step(insertRuns(this.doc, s, [{ t: "\n" }])); return; }
    if (!collapsed(s) && (s.a.b !== s.f.b || isAtom(cur))) {
      if (t.startsWith("delete")) { stop(); this.step(remove(this.doc, s)); }
      else if (t === "insertText") { stop(); this.step(insertRuns(this.doc, s, e.data ? [{ t: e.data }] : [])); }
      return;
    }
    if (isAtom(cur)) { stop(); if (t === "insertText" && e.data) this.step(insertRuns(this.doc, s, [{ t: e.data }])); return; }
    if (t.startsWith("delete") && collapsed(s)) {
      const back = /Backward$/.test(t);
      if (back && o === 0) { stop(); this.step(backAtStart(this.doc, b)); return; }
      if (!back && o === len(cur)) { stop(); this.step(deleteAtEnd(this.doc, b)); return; }
      // a reference goes in one piece
      let i = 0;
      for (const r of cur.runs ?? []) { const z = i + r.t.length; if (r.href && isOwn(r.href) && (back ? z === o : i === o)) { stop(); this.step(remove(this.doc, { a: { b, o: i }, f: { b, o: z } })); return; } i = z; }
    }
    // behind a link one writes on without it
    if (t === "insertText" && e.data && collapsed(s)) {
      let i = 0;
      for (const r of cur.runs ?? []) { i += r.t.length; if (i === o && r.href && !(r.t === r.href && /[^\s.,;:!?)]/.test(e.data))) { stop(); this.typed(insertRuns(this.doc, s, [{ t: e.data }])); return; } }
    }
  }
  /** A step that counts as typing: undone together with the letters around it. */
  private typed(s: Step) { this.remember(); this.paint(withTail(s.doc)); this.place(s.sel); this.o.onchange(this.doc); this.rules(); this.tell(); }
  private input(e: InputEvent) { this.read(); if (!this.composing && !e.isComposing) this.rules(e.inputType.startsWith("delete")); this.show(); }
  /** The signs that turn into something ("- ", "[] ", an address and a space). */
  private rules(deleting = false) {
    this.sel = this.here();
    if (deleting || !collapsed(this.sel)) return;
    const s = signs(this.doc, this.sel.a);
    if (s) this.step(s);
  }
  private key(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented) return;
    const mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, k = e.key.toLowerCase(), stop = () => { e.preventDefault(); e.stopPropagation(); };
    const s = this.here();
    if (mod && !e.altKey) {
      if (k === "z") { stop(); this.undo(!e.shiftKey); return; }
      if (k === "y" && !MAC) { stop(); this.undo(false); return; }
      if (k === "b" || k === "i" || k === "e") { stop(); this.mark1(k === "e" ? "c" : k); return; }
      if (k === "x" && e.shiftKey) { stop(); this.mark1("s"); return; }
      if (k === "k") { stop(); this.o.onlink(); return; }
      if (e.key === "Enter") { stop(); this.tickHere(); return; }
      return;
    }
    if (this.pick != null && !e.metaKey && !e.ctrlKey) {
      const p = this.pick;
      if (e.key === "Backspace" || e.key === "Delete") { stop(); this.step(dropAtom(this.doc, p)); return; }
      if (e.key === "Enter") { stop(); this.step({ doc: [...this.doc.slice(0, p + 1), { k: "p", runs: [] }, ...this.doc.slice(p + 1)], sel: at(p + 1, 0) }); return; }
      if (e.key === "ArrowUp" || e.key === "ArrowLeft") { stop(); if (!p) this.step({ doc: [{ k: "p", runs: [] }, ...this.doc], sel: at(0, 0) }); else this.go(p - 1, false); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowRight") { stop(); this.go(p + 1, true); return; }
      if (e.key === "Escape") { stop(); this.mark(null); this.tell(); return; }
      if (e.key.length === 1 && !e.altKey) { stop(); this.step(insertRuns(this.doc, at(p, 0), [{ t: e.key }])); return; }
      return;
    }
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && !mod) {
      stop();
      const [x, y] = ordered(s), to = family(this.doc, y.b), up = e.key === "ArrowUp";
      if (up ? x.b > 0 : to < this.doc.length - 1) {
        // over the whole line above, with what hangs below it
        let into = up ? x.b - 1 : family(this.doc, to + 1) + 1;
        if (up) while (into > 0 && (this.doc[into].d ?? 0) > (this.doc[x.b].d ?? 0)) into--;
        this.step(move(this.doc, x.b, to, into, s));
      }
      return;
    }
    if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey && this.doc[s.a.b]?.d !== undefined) { stop(); this.step(indent(this.doc, s, e.shiftKey ? -1 : 1)); return; }
    if (e.shiftKey || !collapsed(s) || e.metaKey || e.ctrlKey || e.altKey) return;
    const { b, o } = s.a, edge = (up: boolean) => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(), q = this.els[b].getBoundingClientRect(); return !r.height || (up ? r.top - q.top < r.height : q.bottom - r.bottom < r.height); };
    if ((e.key === "ArrowLeft" && o === 0 || e.key === "ArrowUp" && edge(true)) && isAtom(this.doc[b - 1])) { stop(); this.mark(b - 1); this.show(); this.tell(); }
    else if ((e.key === "ArrowRight" && o === len(this.doc[b]) || e.key === "ArrowDown" && edge(false)) && isAtom(this.doc[b + 1])) { stop(); this.mark(b + 1); this.show(); this.tell(); }
  }
  private go(b: number, start: boolean) { if (isAtom(this.doc[b])) { this.mark(b); this.show(); this.tell(); } else { this.mark(null); this.place(at(b, start ? 0 : len(this.doc[b]))); this.show(); this.tell(); } }

  /* ---------- the tools ---------- */
  kind(k: BlockKind) {
    // one key for headings: large, small, text
    const s = this.here(), cur = this.doc[s.a.b]?.k;
    this.step(setKind(this.doc, s, k === "h1" && cur === "h1" ? "h2" : k === "h1" && cur === "h2" ? "h2" : k));
  }
  mark1(m: "b" | "i" | "s" | "c") {
    const s = this.here();
    if (!collapsed(s)) { this.step(toggleMark(this.doc, s, m)); return; }
    // without a selection: the word the caret is in
    const t = runsText(this.doc[s.a.b]?.runs), l = /[\p{L}\p{N}_-]*$/u.exec(t.slice(0, s.a.o))![0].length, r = /^[\p{L}\p{N}_-]*/u.exec(t.slice(s.a.o))![0].length;
    if (l + r) this.step({ ...toggleMark(this.doc, { a: { b: s.a.b, o: s.a.o - l }, f: { b: s.a.b, o: s.a.o + r } }, m), sel: s });
  }
  tickHere() { const s = this.here(), [x, y] = ordered(s), list = this.doc.slice(x.b, y.b + 1); if (!list.some(b => b.k === "todo")) { this.kind("todo"); return; } const done = !list.filter(b => b.k === "todo").every(b => b.done); let d = this.doc; for (let i = x.b; i <= y.b; i++) if (d[i].k === "todo") d = tickAt(d, i, done); this.step({ doc: d, sel: s }); }
  shift(by: 1 | -1) { this.step(indent(this.doc, this.here(), by)); }
  put(r: { href: string; title: string }) {
    const s = this.here(), ask = asking(this.doc, s);
    this.step(insertRef(this.doc, ask ? { a: ask.from, f: s.f } : this.pick != null ? at(this.pick, 0) : s, r));
  }
  photos(ids: number[]) { if (ids.length) this.step(insertPhotos(this.doc, this.pick != null ? at(this.pick, 0) : this.here(), ids, this.pick ?? undefined)); }
  /** Takes a web link away, its words stay. */
  unlink() {
    const { b, o } = this.here().a; let i = 0;
    const runs = (this.doc[b].runs ?? []).map(r => { const z = i + r.t.length, hit = r.href && i <= o && o <= z; i = z; return hit ? { t: r.t, ...(r.m ? { m: r.m } : {}) } : r; });
    this.step({ doc: this.doc.map((x, k) => k === b ? { ...x, runs } : x), sel: at(b, o) });
  }
  /** The popup for "@" was closed: it stays away until another one is typed. */
  hush() { const a = asking(this.doc, this.here()); this.quietAsk = a ? `${a.from.b}:${a.from.o}` : ""; this.tell(); }
  /** The words that are selected, for a link over them. */
  selected(): string { const s = this.here(); return s.a.b === s.f.b && !isAtom(this.doc[s.a.b]) ? runsText(cut(this.doc[s.a.b].runs, Math.min(s.a.o, s.f.o), Math.max(s.a.o, s.f.o))) : ""; }
  linkTo(href: string) { const s = this.here(), t = this.selected(); if (t && !isOwn(href)) this.step(insertRuns(this.doc, s, [{ t, href }])); else if (isOwn(href)) { this.o.onpaths([href]); this.put({ href, title: "" }); } else if (!runsText(this.doc[s.a.b].runs).trim()) this.step(insertBlocks(this.doc, s, [{ k: "card", href, title: "" }])); else this.step(insertRuns(this.doc, s, [{ t: href, href }, { t: " " }])); }

  /* ---------- the grip ---------- */
  blockAt(y: number): number | null { for (const [i, e] of this.els.entries()) { const r = e.getBoundingClientRect(); if (y >= r.top - 3 && y < r.bottom + 3) return i; } return null; }
  rect(b: number) { return this.els[b]?.getBoundingClientRect(); }
  /** The gap a drag at height `y` would drop into. */
  gap(y: number): { into: number; y: number } {
    let into = this.els.length, at = this.els.at(-1)!.getBoundingClientRect().bottom;
    for (const [i, e] of this.els.entries()) { const r = e.getBoundingClientRect(); if (y < r.top + r.height / 2) { into = i; at = i ? (this.els[i - 1].getBoundingClientRect().bottom + r.top) / 2 : r.top; break; } }
    return { into, y: at };
  }
  drag(b: number, into: number) { this.step(move(this.doc, b, family(this.doc, b), into, at(b, 0)), true); }

  /* ---------- pointer, copy and paste ---------- */
  private press(e: PointerEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-k=todo]");
    // the box is painted in the margin of its line: pressing there ticks, without opening the keyboard
    if (el && e.button === 0 && e.clientX < el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)) {
      e.preventDefault(); const b = this.els.indexOf(el), had = this.focused;
      this.root.addEventListener("mousedown", x => x.preventDefault(), { once: true, signal: this.off.signal });
      const s = this.here(); this.step({ doc: tickAt(this.doc, b), sel: had ? s : at(b, len(this.doc[b])) }, true);
    }
  }
  private click(e: MouseEvent) {
    const t = e.target as HTMLElement, el = t.closest<HTMLElement>(".nb"), b = el ? this.els.indexOf(el) : -1;
    const x = t.closest<HTMLElement>(".rm");
    if (x && b >= 0) { e.preventDefault(); this.step(x.dataset.i !== undefined ? dropPhoto(this.doc, b, Number(x.dataset.i)) : dropAtom(this.doc, b), true); return; }
    const a = t.closest<HTMLAnchorElement>("a[data-href]");
    if (a) { if (a.classList.contains("lk")) { if (e.metaKey || e.ctrlKey) window.open(a.href, "_blank", "noopener,noreferrer"); e.preventDefault(); } else this.o.onopen(a.dataset.href!, e); return; }
    if (b >= 0 && isAtom(this.doc[b])) { if (!this.focused) this.root.focus({ preventScroll: true }); this.mark(b); this.tell(); }
  }
  private copy(e: ClipboardEvent) {
    const s = this.here();
    if (this.pick == null && collapsed(s)) return;
    e.preventDefault();
    const part = this.pick != null ? [this.doc[this.pick]] : between(this.doc, s);
    const name = (href: string, t: string) => this.o.paint.ref(href)?.title || t;
    e.clipboardData!.setData("text/plain", toText(part, name, this.o.origin)); e.clipboardData!.setData(MIME, write(part));
  }
  private paste(e: ClipboardEvent) {
    e.preventDefault();
    const d = e.clipboardData!, own = d.getData(MIME), plain = d.getData("text/plain"), html = d.getData("text/html"), files = [...d.files];
    // a picture from another program often carries a page around it: the picture is what was copied
    if (files.length && !own && !plain.trim()) { this.o.onfiles(files); return; }
    const s = this.pick != null ? at(this.pick, 0) : this.here(), clean = (h: string) => ownPath(h, this.o.origin) ?? (h.startsWith("/") || h.startsWith("#") ? null : cleanHref(h));
    const one = plain.trim(), href = one && !/\s/.test(one) ? ownPath(one, this.o.origin) ?? (/^(https?:|mailto:|tel:)/i.test(one) ? cleanHref(one) : null) : null;
    if (href && !own) { this.linkTo(href); return; }
    let blocks = own ? parse(own) : html && !/<!--StartFragment--><meta charset|vscode|<pre/i.test(html) ? fromHtml(html, clean) : [];
    if (!blocks.length || !blocks.some(b => isAtom(b) || runsText(b.runs).trim())) blocks = fromText(plain);
    if (!blocks.length) return;
    blocks = blocks.map(b => b.runs ? { ...b, runs: linkify(b.runs) } : b);
    const paths = blocks.flatMap(b => [b.href, ...(b.photos ?? []).map(p => `/foto/${p.id}`), ...(b.runs ?? []).map(r => r.href)]).filter((h): h is string => !!h && isOwn(h));
    if (paths.length) this.o.onpaths(paths);
    this.step(insertBlocks(this.doc, s, blocks));
  }

  /* ---------- what the tools show ---------- */
  private moved() {
    if (!this.focused || this.composing) { if (!this.focused) this.tell(); return; }
    const s = this.here();
    if (this.pick != null && JSON.stringify(s) !== JSON.stringify(this.sel)) this.mark(null);
    if (this.pick == null) this.sel = s;
    // a selection shows on the photos and cards inside it, which the browser leaves blank
    const [x, y] = ordered(s);
    this.els.forEach((e, i) => { if (e.classList.contains("atom")) e.classList.toggle("in", !collapsed(s) && i >= x.b && i <= y.b); });
    this.tell();
  }
  private tell() {
    const { b, o } = this.sel.f, cur = this.pick != null ? this.doc[this.pick] : this.doc[b], ask = this.focused && this.pick == null ? asking(this.doc, this.sel) : null;
    if (!ask || `${ask.from.b}:${ask.from.o}` !== this.quietAsk) this.quietAsk = "";
    let link: string | null = null, i = 0;
    if (this.focused && this.pick == null && collapsed(this.sel)) for (const r of cur?.runs ?? []) { const z = i + r.t.length; if (r.href && !isOwn(r.href) && i <= o && o <= z) link = r.href; i = z; }
    this.o.oncaret({ kind: cur?.k ?? null, marks: cur && !isAtom(cur) ? marksAt(this.doc, collapsed(this.sel) ? this.sel.f : ordered(this.sel)[1]) : "", depth: cur?.d ?? 0, link, asking: ask && !this.quietAsk ? { q: ask.q } : null, undo: this.undos.length > 0, redo: this.redos.length > 0, block: this.focused ? this.els[this.pick ?? b] ?? null : null });
  }
  /** Where the caret is on the screen, for what pops up beside it. */
  caretRect(): DOMRect | null { const s = getSelection(); if (!s?.rangeCount) return null; const r = s.getRangeAt(0).getBoundingClientRect(); return r.height ? r : this.els[this.sel.f.b]?.getBoundingClientRect() ?? null; }
}
