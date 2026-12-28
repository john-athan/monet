// Plain text, code, logs, json: lines in a monospace face, only the visible ones in the DOM.
import type { TextDoc } from "../types";
import { h, errorBox } from "./dom";
import { findBar } from "./find";
import type { Entry } from "./entries";
import type { Ctx, View } from "./view";
import type { Cmd } from "./keys";
import { EditLog, type Op } from "../edit/log";
import { saveBytes } from "../edit/editor";
import { diff, encodeText, textFormat, type TextFormat } from "../edit/text";
import { fileBytes } from "./bridge";
import { colourLines, colours } from "./color";
import { extOf } from "../../server/docsniff";

const LH = 20, OVER = 12, MAXCH = 4000;
/** Larger files are shown, not edited: a textarea of more than this gets slow to type in. */
export const EDIT_MAX = 5 * 1024 * 1024;

/** One typing step: the span [from, from + removed.length) became `added`. */
function typingOp(ta: HTMLTextAreaElement, d: { from: number; removed: string; added: string }, already: boolean): Op {
  let applied = already;
  const op: Op & { d: typeof d } = {
    label: "Tippen", d,
    do() {
      if (applied) { applied = false; return; }
      ta.value = ta.value.slice(0, op.d.from) + op.d.added + ta.value.slice(op.d.from + op.d.removed.length);
      ta.setSelectionRange(op.d.from + op.d.added.length, op.d.from + op.d.added.length);
    },
    undo() {
      ta.value = ta.value.slice(0, op.d.from) + op.d.removed + ta.value.slice(op.d.from + op.d.added.length);
      ta.setSelectionRange(op.d.from, op.d.from + op.d.removed.length);
    },
    merge(next) {
      const n = (next as typeof op).d;
      if (!n || op.d.removed || n.removed || n.added.includes("\n") || n.from !== op.d.from + op.d.added.length) return false;
      op.d = { from: op.d.from, removed: "", added: op.d.added + n.added };
      return true;
    },
  };
  return op;
}

export function textView(e: Entry, ctx?: Ctx): View {
  const scroller = h("div", { class: "scroller textscroll", tabindex: 0, "aria-label": "Text" });
  const sizer = h("div", { class: "sizer" });
  const win = h("div", { class: "twin" });
  const gutter = h("pre", { class: "gut", "aria-hidden": "true" });
  const code = h("pre", { class: "code" });
  const marks = h("div", { class: "marks", "aria-hidden": "true" });
  win.append(gutter, h("div", { class: "cwrap" }, marks, code));
  sizer.append(win); scroller.append(sizer);
  const root = h("div", { class: "textview" }, scroller);
  let destroyed = false, maxLen = 0, seen = 0, cw = 7.8, query = "", cur = -1, curCol = 0;
  let firstDone!: () => void;
  const ready = new Promise<void>(r => (firstDone = r));
  let queued = false;
  const ext = extOf(e.item.name);

  function measure() {
    const c = h("canvas").getContext("2d")!;
    c.font = `13px ${getComputedStyle(code).fontFamily}`;
    const w = c.measureText("0000000000").width / 10;
    if (w > 3) cw = w;
  }

  function render() {
    queued = false;
    const t = e.data as TextDoc | null;
    if (!t) return;
    const n = t.lines.length;
    for (; seen < n; seen++) if (t.lines[seen].length > maxLen) maxLen = t.lines[seen].length;
    const digits = String(Math.max(n, 1)).length;
    const gw = digits * cw + 24;
    root.style.setProperty("--gw", gw + "px");
    sizer.style.height = n * LH + 16 + "px";
    sizer.style.width = gw + Math.min(maxLen, MAXCH) * cw + 40 + "px";
    const vh = scroller.clientHeight, first = Math.max(0, Math.floor(scroller.scrollTop / LH) - OVER), last = Math.min(n, Math.ceil((scroller.scrollTop + vh) / LH) + OVER);
    win.style.top = first * LH + "px";
    const part = t.lines.slice(first, last);
    const shown = part.map(l => (l.length > MAXCH ? l.slice(0, MAXCH) : l)).join("\n");
    if (colours(ext)) code.replaceChildren(...colourLines(shown, ext!)); else code.textContent = shown;
    gutter.textContent = part.map((_, i) => first + i + 1).join("\n");
    marks.replaceChildren();
    if (query) {
      for (let i = 0; i < part.length; i++) {
        const low = part[i].toLowerCase();
        for (let k = low.indexOf(query); k >= 0 && k < MAXCH; k = low.indexOf(query, k + query.length)) {
          const on = first + i === cur && k === curCol;
          marks.append(h("i", { class: on ? "on" : "", style: `top:${i * LH}px;left:${k * cw}px;width:${query.length * cw}px` }));
        }
      }
    }
  }
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };
  const onProgress = () => {
    if (destroyed) return;
    if (e.err && !seen) { root.replaceChildren(errorBox()); firstDone(); return; }
    schedule();
    if (e.data) firstDone();
  };
  e.subs.add(onProgress);
  scroller.addEventListener("scroll", render, { passive: true });
  const ro = new ResizeObserver(render);
  ro.observe(scroller);
  e.ready.then(() => { measure(); onProgress(); render(); });

  let find = function find(dir: 1 | -1, fresh: boolean): string {
    const t = e.data as TextDoc;
    if (!t || !query) return "";
    const n = t.lines.length;
    let line = cur < 0 ? (dir > 0 ? 0 : n - 1) : cur, from = fresh ? curCol : curCol + (dir > 0 ? 1 : -1);
    if (cur < 0) from = dir > 0 ? 0 : -1;
    for (let step = 0; step <= n; step++) {
      const low = t.lines[line].toLowerCase();
      const k = dir > 0 ? low.indexOf(query, Math.max(0, from)) : (from < 0 ? -1 : low.lastIndexOf(query, from));
      if (k >= 0) {
        cur = line; curCol = k;
        scroller.scrollTop = Math.max(0, line * LH - scroller.clientHeight / 3);
        scroller.scrollLeft = Math.max(0, (k * cw) - scroller.clientWidth / 2 + 80) * (k * cw > scroller.clientWidth - 200 ? 1 : 0);
        render();
        return `${line + 1}:${k + 1}`;
      }
      line = (line + dir + n) % n; from = dir > 0 ? 0 : (t.lines[line].length);
    }
    render();
    return "Nichts gefunden";
  }
  const bar = findBar(
    q => { query = q.trim().toLowerCase(); cur = -1; curCol = 0; if (!query) { render(); return ""; } return find(1, true); },
    d => find(d, false),
    () => { query = ""; cur = -1; render(); (ta ?? scroller).focus(); },
    () => replacer());
  root.append(bar.el);

  /* ---------- editing: the whole text in one textarea (docs/viewer.md, "Editing") ---------- */
  let ta: HTMLTextAreaElement | null = null, fmt: TextFormat | null = null, last = "";
  const log = new EditLog();
  const editable = () => { const t = e.data as TextDoc | null; return !!t && !ctx?.row.ro && e.done && !t.truncated && e.item.size <= EDIT_MAX; };
  async function loadFormat() {
    const b = fileBytes(e.item);
    const head = await b.read(0, Math.min(b.size, 65536));
    const tail = b.size ? (await b.read(b.size - 1, 1))[0] : null;
    fmt = textFormat(head, tail ?? null);
  }
  /** A key that came before the file was read to its end: the edit it asked for, run once the editor is armed. */
  let wanted: (() => void) | null = null;
  function enterEdit(at?: { line: number; col: number }, insertText?: string): boolean {
    if (ta) return true;
    if (editable() && !fmt || !e.done && e.item.size <= EDIT_MAX) { wanted = () => enterEdit(at, insertText); return true; }
    if (!editable() || !fmt) { if (e.done && e.item.size > EDIT_MAX) ctx?.status("Zu groß zum Bearbeiten.", true); return false; }
    const t = e.data as TextDoc;
    ta = h("textarea", { class: "tedit", spellcheck: "false", autocomplete: "off", wrap: "off", "aria-label": "Text bearbeiten", "data-viewer": "1" }) as HTMLTextAreaElement;
    ta.value = t.lines.join("\n") + (fmt.finalEol && t.lines.length ? "\n" : "");
    last = ta.value;
    const top = scroller.scrollTop;
    scroller.hidden = true;
    root.insertBefore(ta, bar.el);
    ta.scrollTop = top;
    let pos = 0;
    const line = at?.line ?? Math.floor(top / LH);
    for (let i = 0; i < line && i < t.lines.length; i++) pos += t.lines[i].length + 1;
    pos += Math.min(at?.col ?? 0, t.lines[line]?.length ?? 0);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(pos, pos);
    ta.addEventListener("input", () => {
      const d = diff(last, ta!.value);
      last = ta!.value;
      if (d.removed || d.added) log.push(typingOp(ta!, d, true));
    });
    // after undo and redo the textarea holds what the op set: keep `last` in step
    log.onChange(() => { if (ta) last = ta.value; });
    ta.addEventListener("pointerdown", () => log.seal());
    if (insertText) { ta.setRangeText(insertText, pos, pos, "end"); ta.dispatchEvent(new Event("input")); }
    return true;
  }
  const lineHeight = () => parseFloat(getComputedStyle(ta!).lineHeight) || LH;
  function taFind(dir: 1 | -1, fresh: boolean): string {
    if (!ta || !query) return "";
    const low = ta.value.toLowerCase();
    const from = fresh ? ta.selectionStart : dir > 0 ? ta.selectionEnd : ta.selectionStart - 1;
    let k = dir > 0 ? low.indexOf(query, from) : low.lastIndexOf(query, Math.max(0, from));
    if (k < 0) k = dir > 0 ? low.indexOf(query) : low.lastIndexOf(query);
    if (k < 0) return "Nichts gefunden";
    ta.setSelectionRange(k, k + query.length);
    const line = low.slice(0, k).split("\n").length - 1;
    ta.scrollTop = Math.max(0, line * lineHeight() - ta.clientHeight / 3);
    return `${line + 1}:${k - low.lastIndexOf("\n", k - 1)}`;
  }
  const replacer = () => (!editable() ? null : {
    one(w: string): string {
      if (!ta && !enterEdit()) return "";
      const sel = ta!.value.slice(ta!.selectionStart, ta!.selectionEnd);
      if (!query || sel.toLowerCase() !== query) return taFind(1, true);
      log.seal();
      ta!.setRangeText(w, ta!.selectionStart, ta!.selectionEnd, "end");
      ta!.dispatchEvent(new Event("input")); log.seal();
      return taFind(1, false);
    },
    all(w: string): string {
      if (!ta && !enterEdit()) return "";
      if (!query) return "";
      const low = ta!.value.toLowerCase();
      let out = "", p = 0, n = 0;
      for (let k = low.indexOf(query); k >= 0; k = low.indexOf(query, k + query.length)) { out += ta!.value.slice(p, k) + w; p = k + query.length; n++; }
      if (!n) return "Nichts gefunden";
      log.seal();
      ta!.value = out + ta!.value.slice(p);
      ta!.dispatchEvent(new Event("input")); log.seal();
      return n === 1 ? "1 ersetzt" : `${n} ersetzt`;
    },
  });

  // the find bar walks the textarea once it is there
  const viewFind = find;
  find = (dir: 1 | -1, fresh: boolean) => (ta ? taFind(dir, fresh) : viewFind(dir, fresh));

  scroller.addEventListener("dblclick", ev => {
    const r = code.getBoundingClientRect();
    const line = Math.floor((ev.clientY - r.top) / LH) + Math.max(0, Math.floor(scroller.scrollTop / LH) - OVER);
    enterEdit({ line, col: Math.max(0, Math.round((ev.clientX - r.left) / cw)) });
  });

  const v: View = {
    el: root, ready, focus: () => (ta ?? scroller).focus({ preventScroll: true }),
    key(cmd: Cmd) {
      if (cmd === "find") { bar.open(); return true; }
      if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
      if (cmd === "escape" && ta && document.activeElement === ta) { ta.blur(); root.focus(); return true; }
      if ((cmd === "enter" || cmd === "f2") && !ta && document.activeElement !== bar.el.querySelector("input")) return enterEdit();
      if (cmd === "pagedown" || cmd === "pageup") { (ta ?? scroller).scrollBy(0, (cmd === "pagedown" ? 1 : -1) * (ta ?? scroller).clientHeight * 0.9); return !!ta; }
      return false;
    },
    typed: ch => enterEdit(undefined, ch),
    keep: () => ({ top: ta ? ta.scrollTop : scroller.scrollTop, editing: !!ta, sel: ta ? [ta.selectionStart, ta.selectionEnd] : null }),
    destroy() { destroyed = true; e.subs.delete(onProgress); ro.disconnect(); },
  };
  e.ready.then(async () => {
    await loadFormat().catch(() => {});
    const k = ctx?.keep as { top: number; editing: boolean; sel: [number, number] | null } | undefined;
    const arm = () => {
      if (!editable() || !fmt || v.editor) return;
      v.editor = { log, save: saveBytes(async () => encodeText(ta ? ta.value.split("\n") : (e.data as TextDoc).lines, ta ? { ...fmt!, finalEol: false } : fmt!)) };
      ctx?.changed();
      if (wanted) { const q = wanted; wanted = null; q(); }
      if (k) {
        if (k.editing && enterEdit()) { ta!.scrollTop = k.top; if (k.sel) ta!.setSelectionRange(k.sel[0], k.sel[1]); }
        else scroller.scrollTop = k.top;
      }
    };
    if (e.done) arm(); else e.subs.add(() => { if (e.done) arm(); });
  });
  return v;
}
