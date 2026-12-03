// Plain text, code, logs, json: lines in a monospace face, only the visible ones in the DOM.
import type { TextDoc } from "../types";
import { h, errorBox } from "./dom";
import { findBar } from "./find";
import type { Entry } from "./entries";
import type { View } from "./view";
import type { Cmd } from "./keys";

const LH = 20, OVER = 12, MAXCH = 4000;

export function textView(e: Entry): View {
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
    code.textContent = part.map(l => (l.length > MAXCH ? l.slice(0, MAXCH) : l)).join("\n");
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

  function find(dir: 1 | -1, fresh: boolean): string {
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
    () => { query = ""; cur = -1; render(); scroller.focus(); });
  root.append(bar.el);

  return {
    el: root, ready, focus: () => scroller.focus({ preventScroll: true }),
    key(cmd: Cmd) {
      if (cmd === "find") { bar.open(); return true; }
      if (cmd === "escape" && bar.isOpen()) { bar.close(); return true; }
      if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
      return false;
    },
    destroy() { destroyed = true; e.subs.delete(onProgress); ro.disconnect(); },
  };
}
