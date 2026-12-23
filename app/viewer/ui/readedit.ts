// Editing in the reading view: the article becomes one contenteditable column. The browser types; this file reads the
// text back (a diff against the paragraph model), turns it into ops on the EditLog, and does everything structural
// itself: Enter, joining, pasting, formats, kinds, lists, pictures, tracked changes. The browser's own undo never runs.
import type { Block, Doc } from "../types";
import { EditLog, type Op } from "../edit/log";
import { DocxEdit, type Chg, type Kind, type Pos, type Rec } from "../edit/docx";
import type { Fmt } from "../edit/docxpara";
import { h } from "./dom";
import { iconBtn } from "./icon";
import type { Replacer } from "./find";
import type { Ctx } from "./view";

const NOEDIT = "Diesen Absatz kannst du hier nicht bearbeiten.";
export interface Host {
  col: HTMLElement; scroller: HTMLElement; doc: Doc; model: DocxEdit; ctx?: Ctx;
  render(b: Block): HTMLElement;
  /** headings may have changed */ outline(): void;
}
export interface Sel { a: Pos; b: Pos }
export interface Keep { top: { pi: number; dy: number } | null; scroll: number; sel: Sel | null; focus: boolean }

/* ---------- text of a paragraph element and positions in it ---------- */
const textHost = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(":scope > .lt") ?? el;
const soleBr = (hst: Node) => hst.childNodes.length === 1 && hst.firstChild!.nodeName === "BR";
export function domText(hst: HTMLElement): string {
  let s = "";
  const empty = soleBr(hst);
  const walk = (p: Node) => {
    for (const c of p.childNodes) {
      if (c.nodeType === 3) s += (c as Text).data;
      else if (c.nodeName === "BR") { if (!empty) s += "\n"; }
      else if (c instanceof Element && !c.classList.contains("mk")) walk(c);
    }
  };
  walk(hst);
  return s;
}
function offsetIn(hst: HTMLElement, node: Node, off: number): number {
  let n = 0, done = false;
  const empty = soleBr(hst);
  const walk = (p: Node) => {
    for (let i = 0; i <= p.childNodes.length && !done; i++) {
      if (p === node && i === off) { done = true; return; }
      const c = p.childNodes[i];
      if (!c) break;
      if (c === node && c.nodeType === 3) { n += off; done = true; return; }
      if (c.nodeType === 3) n += (c as Text).data.length;
      else if (c.nodeName === "BR") { if (!empty) n++; }
      else if (c instanceof Element && !c.classList.contains("mk")) walk(c);
    }
  };
  walk(hst);
  return n;
}
function locate(hst: HTMLElement, off: number): [Node, number] {
  let n = 0, res: [Node, number] | null = null;
  const empty = soleBr(hst);
  const walk = (p: Node): boolean => {
    for (let i = 0; i < p.childNodes.length; i++) {
      const c = p.childNodes[i];
      if (c.nodeType === 3) { const l = (c as Text).data.length; if (off <= n + l) { res = [c, off - n]; return true; } n += l; }
      else if (c.nodeName === "BR") { if (!empty) { if (off <= n) { res = [p, i]; return true; } n++; } }
      else if (c instanceof Element && !c.classList.contains("mk") && walk(c)) return true;
    }
    return false;
  };
  walk(hst);
  return res ?? [hst, empty ? 0 : hst.childNodes.length];
}
/** Typing as the page did it: the span [from, from+removed) of the old text became `added`. The change sits at the caret. */
export function diff(a: string, b: string, caret: number): { from: number; removed: number; added: string } {
  let s = 0;
  const maxS = Math.min(a.length, b.length);
  while (s < maxS && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (caret >= 0 && caret <= b.length && b.length - caret <= s) s = b.length - caret;
  let p = 0;
  const maxP = Math.min(a.length, b.length) - s;
  while (p < maxP && a[p] === b[p]) p++;
  return { from: p, removed: a.length - s - p, added: b.slice(p, b.length - s) };
}

interface TypingOp extends Op { t?: { id: number; from: number; removed: number; added: string }; at: number; chg: Chg; after: Sel | null }

export function editing(o: Host) {
  const { col, scroller, model, doc } = o;
  const env = doc.env!;
  const log = new EditLog();
  const status = (s: string) => o.ctx?.status(s, true);
  let lastSel: Sel | null = null, good: Sel | null = null, pending: { f: Fmt; on: boolean; id: number; off: number } | null = null;
  let selImg: { pi: number; ord: number } | null = null;

  col.contentEditable = "true";
  col.dataset.viewer = "1";
  col.setAttribute("role", "textbox"); col.setAttribute("aria-multiline", "true"); col.setAttribute("aria-label", "Dokument");
  col.classList.add("editing");

  /* ----- elements of records ----- */
  const els = (id: number) => [...col.querySelectorAll<HTMLElement>(`[data-pi="${id}"],[data-img="${id}"]`)];
  const para = (id: number) => col.querySelector<HTMLElement>(`[data-pi="${id}"]`);
  const hostOf = (n: Node | null): HTMLElement | null => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[data-pi]") ?? null;

  /* ----- the selection as positions ----- */
  function pos(node: Node, off: number): Pos | null {
    const el = hostOf(node);
    if (!el || !col.contains(el)) return null;
    return { id: +el.dataset.pi!, off: offsetIn(textHost(el), node, off) };
  }
  function getSel(): Sel | null {
    const s = getSelection();
    if (!s || !s.anchorNode || !s.focusNode) return null;
    const a = pos(s.anchorNode, s.anchorOffset), b = pos(s.focusNode, s.focusOffset);
    return a && b ? { a, b } : null;
  }
  function setSel(s: Sel) {
    const ea = para(s.a.id), eb = para(s.b.id);
    if (!ea || !eb) return;
    const [an, ao] = locate(textHost(ea), s.a.off), [fn, fo] = locate(textHost(eb), s.b.off);
    getSelection()?.setBaseAndExtent(an, ao, fn, fo);
  }
  /** start and end in document order */
  function ordered(s: Sel): { s: Pos; e: Pos } {
    const ia = model.index(s.a.id), ib = model.index(s.b.id);
    return ia < ib || (ia === ib && s.a.off <= s.b.off) ? { s: s.a, e: s.b } : { s: s.b, e: s.a };
  }

  /* ----- the document and the page in step ----- */
  function sync(from: Rec[], to: Rec[]) {
    const fromMap = new Map(from.map(r => [r.id, r]));
    const toIds = new Set(to.map(r => r.id));
    for (const r of from) if (!toIds.has(r.id)) for (const e of els(r.id)) e.remove();
    let last: HTMLElement | null = null;
    const first = to.length ? model.index(to[0].id) : -1;
    if (first > 0) last = els(model.recs[first - 1].id).pop() ?? null;
    for (const r of to) {
      const prev = fromMap.get(r.id);
      if (prev === r && els(r.id).length) { last = els(r.id).pop() ?? last; continue; }
      const blocks = env.fragment(model.ser(r));
      const fresh = blocks.map(b => { if (b.t === "p" || b.t === "img") b.pi = r.id; return o.render(b); });
      const old = els(r.id);
      if (old.length) { old[0].replaceWith(...fresh); old.slice(1).forEach(e => e.remove()); }
      else if (last) last.after(...fresh);
      else col.firstElementChild?.prepend(...fresh);
      last = fresh[fresh.length - 1] ?? last;
    }
    renumber();
    scheduleOutline();
    refreshTc();
  }
  function renumber() {
    const list = [...col.querySelectorAll<HTMLElement>("[data-num]")];
    if (!list.length) return;
    const ms = env.markers(list.map(e => ({ num: e.dataset.num!, level: +(e.dataset.lv ?? 0) })));
    list.forEach((e, i) => { const mk = e.querySelector(":scope > .mk"); if (mk && ms[i] !== null && mk.textContent !== ms[i]) mk.textContent = ms[i]; });
  }
  let outlineT = 0;
  const scheduleOutline = () => { clearTimeout(outlineT); outlineT = window.setTimeout(() => o.outline(), 400); };

  function op(label: string, chg: Chg, before: Sel | null, after: Sel | null, domDone = false): TypingOp {
    let skip = domDone;
    const x: TypingOp = {
      label, at: Date.now(), chg, after,
      do() {
        model.apply(x.chg);
        if (skip) { skip = false; return; }
        sync(x.chg.del, x.chg.ins);
        if (x.after) setSel(x.after);
      },
      undo() {
        model.revert(x.chg);
        sync(x.chg.ins, x.chg.del);
        if (before) setSel(before);
      },
    };
    return x;
  }
  /** Typing: coalesced per word, and when the pause is under a second. */
  function typingOp(chg: Chg, t: NonNullable<TypingOp["t"]>, before: Sel | null, after: Sel | null, domDone: boolean): TypingOp {
    const x = op("Tippen", chg, before, after, domDone);
    x.t = t;
    x.merge = next => {
      const n = next as TypingOp, a = x.t, b = n.t;
      if (!a || !b || a.id !== b.id || n.at - x.at > 1000) return false;
      if (!a.removed && !b.removed && b.from === a.from + a.added.length && a.added && b.added) {
        if (/\s$/.test(a.added) && !/^\s/.test(b.added)) return false; // a new word starts its own op
        x.t = { id: a.id, from: a.from, removed: 0, added: a.added + b.added };
      } else if (!a.added && !b.added && b.from + b.removed === a.from) x.t = { id: a.id, from: b.from, removed: a.removed + b.removed, added: "" }; // Backspace
      else if (!a.added && !b.added && b.from === a.from) x.t = { id: a.id, from: a.from, removed: a.removed + b.removed, added: "" }; // Delete
      else return false;
      x.chg = { at: x.chg.at, del: x.chg.del, ins: n.chg.ins };
      x.after = n.after; x.at = n.at;
      return true;
    };
    return x;
  }
  const push = (label: string, c: Chg | null, after?: Sel | null): boolean => {
    if (!c) { status(NOEDIT); return false; }
    const before = getSel() ?? good;
    log.seal();
    log.push(op(label, c, before, after === undefined ? before : after));
    log.seal();
    return true;
  };

  /* ----- replacing a range: Enter, joining, deleting, pasting ----- */
  function replace(a: Pos, b: Pos, lines: string[], label: string): boolean {
    const r = model.replaceRange(a, b, lines);
    if (!r) { status(NOEDIT); return false; }
    const before = getSel() ?? good;
    log.seal();
    log.push(op(label, r.chg, before, { a: r.caret, b: r.caret }));
    log.seal();
    return true;
  }
  const recAt = (id: number, d: number): Rec | undefined => model.recs[model.index(id) + d];

  function enter(s: Pos, e: Pos) {
    const rec = model.rec(s.id);
    // Enter in an empty list item ends the list
    if (rec && s.id === e.id && s.off === e.off && model.text(rec) === "" && model.isList(s.id)) { if (push("Liste beenden", model.setList([s.id], null))) setSel({ a: s, b: s }); return; }
    replace(s, e, ["", ""], "Neuer Absatz");
  }
  function back(s: Pos) {
    if (model.isList(s.id)) { if (push("Liste beenden", model.setList([s.id], null))) setSel({ a: s, b: s }); return; }
    const prev = recAt(s.id, -1);
    if (!prev || prev.parent !== model.rec(s.id)!.parent) return;
    replace({ id: prev.id, off: model.text(prev).length }, s, [""], "Absätze verbinden");
  }
  function forward(s: Pos) {
    const next = recAt(s.id, 1);
    if (!next || next.parent !== model.rec(s.id)!.parent) return;
    replace(s, { id: next.id, off: 0 }, [""], "Absätze verbinden");
  }
  const editableAt = (p: Pos) => { const r = model.rec(p.id); return !!r && !!model.pm(r); };

  col.addEventListener("beforeinput", ev => {
    const t = ev.inputType;
    if (t === "historyUndo" || t === "historyRedo") { ev.preventDefault(); if (t === "historyUndo") log.undo(); else log.redo(); return; }
    if (t.startsWith("format") || t === "insertFromDrop") { ev.preventDefault(); return; }
    const sel = getSel();
    lastSel = sel;
    if (!sel) { ev.preventDefault(); return; }
    const { s, e } = ordered(sel);
    selImg = null; col.querySelector(".im.sel")?.classList.remove("sel");
    if (!editableAt(s) || !editableAt(e)) { ev.preventDefault(); status(NOEDIT); return; }
    const collapsed = s.id === e.id && s.off === e.off, cross = s.id !== e.id;
    const rec = model.rec(s.id)!;
    if (t === "insertParagraph") { ev.preventDefault(); enter(s, e); return; }
    if (t === "insertLineBreak") { ev.preventDefault(); replace(s, e, ["\n"], "Zeilenumbruch"); return; }
    if (t === "insertFromPaste" || t === "insertFromYank") { ev.preventDefault(); return; } // the paste event has the text
    if (/^delete.*Backward$/.test(t) || t === "deleteContentBackward") {
      if (collapsed && s.off === 0) { ev.preventDefault(); back(s); return; }
      if (cross) { ev.preventDefault(); replace(s, e, [""], "Löschen"); }
      return;
    }
    if (/^delete.*Forward$/.test(t)) {
      if (collapsed && s.off === model.text(rec).length) { ev.preventDefault(); forward(s); return; }
      if (cross) { ev.preventDefault(); replace(s, e, [""], "Löschen"); }
      return;
    }
    if (cross) { ev.preventDefault(); replace(s, e, [t === "insertText" && ev.data ? ev.data : ""], "Tippen"); }
  });

  col.addEventListener("input", () => {
    if (!lastSel) return;
    const id = lastSel.a.id, el = para(id), rec = model.rec(id);
    if (!el || !rec) return;
    const old = model.text(rec), nw = domText(textHost(el));
    if (old === nw) return;
    const now = getSel();
    const caret = now && now.a.id === id ? now.a.off : -1;
    const d = diff(old, nw, caret);
    const f = pending && pending.id === id && pending.off === d.from && d.added ? { f: pending.f, on: pending.on } : undefined;
    const chg = model.setText(id, d.from, d.removed, d.added, f);
    if (!chg) { status(NOEDIT); sync([rec], [rec]); return; }
    pending = null;
    const after: Sel | null = now;
    log.push(typingOp(chg, { id, ...d }, lastSel, after, !f));
    if (f) { sync([rec], chg.ins); if (after) setSel(after); } // the new text got a format the page does not show yet
  });
  col.addEventListener("drop", e => e.preventDefault());
  col.addEventListener("dragstart", e => e.preventDefault());

  /* ----- pictures and tracked changes by click ----- */
  const pop = h("div", { class: "tcpop", hidden: true });
  scroller.append(pop);
  const closePop = () => { pop.hidden = true; };
  col.addEventListener("click", ev => {
    const t = ev.target as HTMLElement;
    col.querySelector(".im.sel")?.classList.remove("sel"); selImg = null;
    const fig = t.closest<HTMLElement>("figure.im[data-img]");
    if (fig) { fig.classList.add("sel"); selImg = { pi: +fig.dataset.img!, ord: +(fig.dataset.ord ?? 0) }; closePop(); return; }
    const tc = t.closest<HTMLElement>(".tc");
    const host = tc && hostOf(tc);
    if (tc && host && tc.dataset.tid !== undefined) {
      const id = +host.dataset.pi!, tid = tc.dataset.tid;
      const r = tc.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
      pop.replaceChildren(
        iconBtn("check", "Annehmen", () => { closePop(); resolve(true, { id, tid }); }),
        iconBtn("x", "Ablehnen", () => { closePop(); resolve(false, { id, tid }); }));
      pop.style.top = r.bottom - sr.top + scroller.scrollTop + 4 + "px"; pop.style.left = Math.max(8, r.left - sr.left) + "px";
      pop.hidden = false;
    } else closePop();
  });
  col.addEventListener("mousedown", e => { if ((e.target as HTMLElement).closest("figure.im")) e.preventDefault(); });
  col.addEventListener("keydown", ev => {
    if (selImg && (ev.key === "Delete" || ev.key === "Backspace")) {
      ev.preventDefault();
      const c = model.deleteImage(selImg.pi, selImg.ord);
      selImg = null;
      push("Bild löschen", c, null);
      return;
    }
    if (ev.key.startsWith("Arrow") || ev.key.length === 1) { col.querySelector(".im.sel")?.classList.remove("sel"); selImg = null; }
    if (ev.key === "Escape") closePop();
  });

  function resolve(accept: boolean, one?: { id: number; tid: string }) {
    const c = model.resolve(accept, one);
    if (!c) { status("Keine Änderungen."); return; }
    push(accept ? "Änderung annehmen" : "Änderung ablehnen", c, null);
  }

  /* ----- formats, kinds, lists ----- */
  const FMT_LABEL: Record<Fmt, string> = { b: "Fett", i: "Kursiv", u: "Unterstrichen" };
  function format(f: Fmt): boolean {
    const sel = getSel() ?? good;
    if (!sel) return false;
    const { s, e } = ordered(sel);
    if (s.id === e.id && s.off === e.off) { // no selection: the next typed text gets it
      const r = model.rec(s.id), pm = r && model.pm(r);
      if (!pm) { status(NOEDIT); return true; }
      const on = !(pending && pending.f === f ? pending.on : stateAtCaret(f));
      pending = { f, on, id: s.id, off: s.off };
      updateBar();
      return true;
    }
    push(FMT_LABEL[f], model.format(s, e, f), sel);
    return true;
  }
  function stateAtCaret(f: Fmt): boolean {
    const n = getSelection()?.anchorNode, el = n instanceof Element ? n : n?.parentElement;
    if (!el) return false;
    const cs = getComputedStyle(el);
    return f === "b" ? +cs.fontWeight >= 600 : f === "i" ? cs.fontStyle === "italic" : cs.textDecorationLine.includes("underline");
  }
  function selectedIds(): number[] {
    const sel = getSel() ?? good;
    if (!sel) return [];
    const { s, e } = ordered(sel), a = model.index(s.id), b = model.index(e.id);
    return a < 0 || b < 0 ? [] : model.recs.slice(a, b + 1).map(r => r.id);
  }
  function setKind(k: Kind) {
    const sel = getSel() ?? good;
    const c = model.setKind(selectedIds(), k);
    if (c) push("Absatzart", c, sel);
  }
  function setList(t: "bullet" | "number") {
    const sel = getSel() ?? good;
    push(t === "bullet" ? "Aufzählung" : "Nummerierung", model.setList(selectedIds(), t), sel);
  }

  /* ----- the format bar ----- */
  const KINDS: [Kind, string][] = [["title", "Titel"], ["h1", "Überschrift 1"], ["h2", "Überschrift 2"], ["h3", "Überschrift 3"], ["p", "Text"], ["quote", "Zitat"]];
  const select = h("select", { "aria-label": "Absatzart" }, ...KINDS.map(([k, l]) => h("option", { value: k }, l))) as HTMLSelectElement;
  select.addEventListener("change", () => { setKind(select.value as Kind); focusBack(); });
  const keepFocus = (e: Event) => e.preventDefault();
  const held = (b: HTMLButtonElement) => { b.addEventListener("mousedown", keepFocus); return b; };
  /** B, I and U are their own symbols. */
  const btn = (label: string, aria: string, on: () => void, cls = "") => {
    const b = h("button", { type: "button", class: cls, title: aria, "aria-label": aria, "aria-pressed": "false", onclick: on }, label);
    return held(b);
  };
  const bBul = held(iconBtn("liste", "Aufzählung", () => setList("bullet"), "", { "aria-pressed": "false" })), bNum = held(iconBtn("nummern", "Nummerierung", () => setList("number"), "", { "aria-pressed": "false" }));
  const bB = btn("B", "Fett", () => format("b"), "fb"), bI = btn("I", "Kursiv", () => format("i"), "fi"), bU = btn("U", "Unterstrichen", () => format("u"), "fu");
  const tcAll = h("span", { class: "wtc", hidden: true }, h("span", null, "Änderungen:"),
    held(iconBtn("check", "Alle annehmen", () => resolve(true))), held(iconBtn("x", "Alle ablehnen", () => resolve(false))));
  const bar = h("div", { class: "wbar", hidden: true }, select, bBul, bNum, h("span", { class: "wsep" }), bB, bI, bU, tcAll);
  const barWrap = h("div", { class: "wbarw" }, bar);
  scroller.prepend(barWrap);
  function focusBack() { col.focus({ preventScroll: true }); if (good) setSel(good); }
  function refreshTc() { tcAll.hidden = model.countChanges() === 0; syncBar(); }
  function updateBar() {
    const sel = getSel();
    if (sel) good = sel;
    const host = sel && para(sel.b.id);
    if (host) {
      const k = host.dataset.k === "p" ? "p" : host.dataset.k ?? "p";
      select.value = KINDS.some(([x]) => x === k) ? k : "p";
      const num = host.dataset.num, bul = !!num && model.isList(sel!.b.id, "bullet");
      bBul.setAttribute("aria-pressed", String(!!num && bul)); bNum.setAttribute("aria-pressed", String(!!num && !bul));
    }
    const on = (f: Fmt) => (pending && pending.f === f && sel && sel.a.id === pending.id && sel.a.off === pending.off ? pending.on : stateAtCaret(f));
    bB.setAttribute("aria-pressed", String(on("b"))); bI.setAttribute("aria-pressed", String(on("i"))); bU.setAttribute("aria-pressed", String(on("u")));
  }
  const syncBar = () => { bar.hidden = !(col.contains(document.activeElement) || barWrap.contains(document.activeElement) || !tcAll.hidden); };
  document.addEventListener("selectionchange", () => {
    if (!col.contains(getSelection()?.anchorNode ?? null)) return;
    const s = getSel();
    if (pending && (!s || s.a.id !== pending.id || s.a.off !== pending.off)) pending = null;
    updateBar();
  });
  col.addEventListener("focusin", syncBar);
  barWrap.addEventListener("focusin", syncBar);
  col.addEventListener("focusout", () => setTimeout(syncBar, 0));
  barWrap.addEventListener("focusout", () => setTimeout(syncBar, 0));
  refreshTc();

  /* ----- find and replace over the paragraphs' text ----- */
  interface Match { id: number; from: number; to: number }
  let matches: Match[] = [], cur = -1, query = "";
  const rangeOf = (m: Match): Range | null => {
    const el = para(m.id);
    if (!el) return null;
    const r = document.createRange(), t = textHost(el);
    const [a, ao] = locate(t, m.from), [b, bo] = locate(t, m.to);
    r.setStart(a, ao); r.setEnd(b, bo);
    return r;
  };
  const light = () => {
    const H = (CSS as any).highlights, Hl = (globalThis as any).Highlight;
    if (!H || !Hl) return;
    const rs = matches.slice(0, 5000).map(rangeOf).filter((r): r is Range => !!r);
    if (rs.length) H.set("find", new Hl(...rs)); else H.delete("find");
  };
  function run(q: string): string {
    query = q.trim().toLowerCase(); matches = []; cur = -1;
    const H = (CSS as any).highlights;
    if (H) { H.delete("find"); H.delete("find-cur"); }
    if (!query) return "";
    for (const el of col.querySelectorAll<HTMLElement>("[data-pi]")) {
      const t = domText(textHost(el)).toLowerCase();
      for (let i = t.indexOf(query); i >= 0 && matches.length < 50000; i = t.indexOf(query, i + query.length)) matches.push({ id: +el.dataset.pi!, from: i, to: i + query.length });
    }
    if (!matches.length) return "Nichts gefunden";
    light();
    return step(1);
  }
  function step(dir: 1 | -1): string {
    const n = matches.length;
    if (!n) return query ? "Nichts gefunden" : "";
    cur = (cur + dir + n) % n;
    const r = rangeOf(matches[cur]);
    if (r) {
      const s = getSelection(); s?.removeAllRanges(); s?.addRange(r);
      const H = (CSS as any).highlights, Hl = (globalThis as any).Highlight;
      if (H && Hl) H.set("find-cur", new Hl(r));
      (r.startContainer.parentElement ?? col).scrollIntoView({ block: "center", inline: "nearest" });
    }
    return `${cur + 1} / ${n}`;
  }
  const replacer: Replacer = {
    one(w: string): string {
      if (!query) return "";
      if (cur < 0) return step(1);
      const m = matches[cur];
      const c = model.replaceMany([m], w);
      if (!c) { status(NOEDIT); return step(1); }
      const keepAt = cur;
      push("Ersetzen", c, null);
      const msg = run(query);
      if (matches.length) { cur = Math.min(keepAt, matches.length) - 1; return step(1); }
      return msg;
    },
    all(w: string): string {
      if (!query || !matches.length) return "Nichts gefunden";
      const n = matches.length;
      const c = model.replaceMany(matches, w);
      if (!c) { status(NOEDIT); return ""; }
      push("Alle ersetzen", c, null);
      run(query);
      return n === 1 ? "1 ersetzt" : `${n} ersetzt`;
    },
  };
  const clearFind = () => { matches = []; cur = -1; query = ""; const H = (CSS as any).highlights; if (H) { H.delete("find"); H.delete("find-cur"); } };

  /* ----- what the view hands the shell ----- */
  function selectionText(s: Pos, e: Pos): string {
    const a = model.index(s.id), b = model.index(e.id);
    const out: string[] = [];
    for (let i = a; i <= b; i++) {
      const el = para(model.recs[i].id);
      const t = el ? domText(textHost(el)) : "";
      out.push(t.slice(i === a ? s.off : 0, i === b ? e.off : t.length));
    }
    return out.join("\n");
  }
  return {
    log, replacer, run, step, clearFind,
    armed: true,
    key(cmd: string): boolean {
      const inCol = col.contains(document.activeElement);
      if (cmd === "escape") { closePop(); if (inCol) { scroller.focus({ preventScroll: true }); return true; } return false; }
      if (!inCol) return false;
      if (cmd === "undo") { log.undo(); return true; }
      if (cmd === "redo") { log.redo(); return true; }
      if (cmd === "bold") return format("b");
      if (cmd === "italic") return format("i");
      if (cmd === "underline") return format("u");
      return false;
    },
    paste(text: string): boolean {
      const sel = getSel();
      if (!sel || !col.contains(document.activeElement)) return false;
      const { s, e } = ordered(sel);
      const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
      replace(s, e, lines, "Einfügen");
      return true;
    },
    cut(): string | null {
      const sel = getSel();
      if (!sel || !col.contains(document.activeElement)) return null;
      const { s, e } = ordered(sel);
      if (s.id === e.id && s.off === e.off) return null;
      const t = selectionText(s, e);
      return replace(s, e, [""], "Ausschneiden") ? t : null;
    },
    keep(): Keep {
      const sr = scroller.getBoundingClientRect();
      const cr = col.getBoundingClientRect();
      let top: HTMLElement | null | undefined = null;
      for (const dy of [6, 24, 48, 80]) { top = document.elementFromPoint(cr.left + cr.width / 2, sr.top + dy)?.closest<HTMLElement>("[data-pi],[data-img]"); if (top) break; }
      if (top?.dataset.img !== undefined) top = para(+top.dataset.img);
      const sel = getSel();
      const conv = (p: Pos) => ({ id: model.index(p.id), off: p.off });
      return {
        top: top ? { pi: model.index(+top.dataset.pi!), dy: top.getBoundingClientRect().top - sr.top } : null,
        scroll: scroller.scrollTop,
        sel: sel ? { a: conv(sel.a), b: conv(sel.b) } : null,
        focus: col.contains(document.activeElement),
      };
    },
    restoreSel(s: Sel) { setSel(s); col.focus({ preventScroll: true }); setSel(s); },
    destroy() { clearTimeout(outlineT); clearFind(); },
  };
}
