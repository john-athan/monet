// The strip of thumbnails at the bottom and the Lichttisch: both are virtual, so a folder of thousands of files costs
// a few dozen elements. A thumbnail the system cannot make (404) becomes the drawing of its kind.
import type { FileRef, Kind } from "../types";
import { kindOfFile } from "../read/kind";
import { h } from "./dom";
import { icon, iconBtn } from "./icon";
import { thumbUrl } from "./bridge";
import { glyph } from "./glyph";
import { stripRange } from "./gridmath";

export const TILE = 62; // 56 px tile and 6 px gap

function thumb(item: FileRef, w: number, big = false): HTMLElement {
  const kind: Kind = kindOfFile(item);
  const box = h("div", { class: big ? "thumb big" : "thumb" });
  const img = h("img", { alt: "", draggable: false, decoding: "async" });
  img.src = thumbUrl(item.i, Math.round(w * (devicePixelRatio || 1)));
  img.onerror = () => { img.remove(); box.innerHTML = glyph(kind); box.classList.add("glyph"); if (big) box.append(h("span", { class: "ext" }, (item.name.split(".").pop() ?? "").slice(0, 5))); };
  box.append(img);
  return box;
}

export interface Strip { el: HTMLElement; set(cur: number): void; refresh(items: FileRef[], cur: number): void }
export function makeStrip(items: FileRef[], go: (idx: number) => void): Strip {
  let list = items, cur = 0;
  const sizer = h("div", { class: "ssizer" });
  const el = h("nav", { class: "strip", "aria-label": "Dateien" }, sizer);
  const live = new Map<number, HTMLElement>();
  function render() {
    const [a, b] = stripRange(el.scrollLeft, el.clientWidth, list.length, TILE);
    for (const [i, t] of live) if (i < a || i >= b) { t.remove(); live.delete(i); }
    for (let i = a; i < b; i++) {
      let t = live.get(i);
      if (!t) {
        const it = list[i];
        t = h("button", { type: "button", class: "stile", style: `left:${i * TILE + 3}px`, title: it.name, "aria-label": it.name, onclick: () => go(i) }, thumb(it, 56));
        live.set(i, t); sizer.append(t);
      }
      t.classList.toggle("on", i === cur);
      if (i === cur) t.setAttribute("aria-current", "true"); else t.removeAttribute("aria-current");
    }
  }
  el.addEventListener("scroll", render, { passive: true });
  new ResizeObserver(render).observe(el);
  return {
    el,
    set(c) { cur = c; el.scrollLeft = Math.max(0, c * TILE - (el.clientWidth - TILE) / 2); render(); },
    refresh(its, c) { list = its; cur = c; for (const t of live.values()) t.remove(); live.clear(); sizer.style.width = list.length * TILE + "px"; render(); this.set(c); },
  };
}

export interface Tisch { el: HTMLElement; key(name: "left" | "right" | "up" | "down" | "enter" | "pageup" | "pagedown" | "home" | "end"): void; destroy(): void }
const CELL_W = 160, CELL_H = 188, GAP = 12;
/** Columns of the Lichttisch for a width. */
export const tischCols = (w: number) => Math.max(1, Math.floor((w - GAP) / (CELL_W + GAP)));

/** `merge` gets the chosen PDFs in the order they were chosen; the shell shows the result. */
export function makeTisch(items: FileRef[], cur: number, open: (idx: number) => void, merge?: (pdfs: FileRef[]) => Promise<void>): Tisch {
  let sel = cur;
  /** indexes of the chosen tiles, in the order of choosing (⌘-click or Shift-click) */
  const chosen: number[] = [];
  let busy = false;
  const pdfs = () => chosen.map(i => items[i]).filter(it => kindOfFile(it) === "pdf");
  const mergeBtn = iconBtn("zusammen", "Zu einem PDF zusammenfügen", async () => {
    if (busy || !merge) return;
    busy = true; mergeBtn.textContent = "…";
    try { await merge(pdfs()); } finally { busy = false; update(); }
  }, "primary tmerge", { hidden: true });
  const bar = h("div", { class: "tbar" }, mergeBtn);
  function update() {
    const n = pdfs().length;
    mergeBtn.hidden = !merge || n < 2;
    mergeBtn.replaceChildren(icon("zusammen"), h("span", { class: "in" }, String(n)));
    render();
  }
  function toggle(i: number) {
    const at = chosen.indexOf(i);
    if (at >= 0) chosen.splice(at, 1); else chosen.push(i);
    sel = i; update();
  }
  const sizer = h("div", { class: "tsizer" });
  const el = h("div", { class: "tisch", tabindex: 0, role: "group", "aria-label": "Lichttisch" }, bar, sizer);
  const live = new Map<number, HTMLElement>();
  const cols = () => tischCols(el.clientWidth);
  function render() {
    const c = cols(), rows = Math.ceil(items.length / c), pitch = CELL_H + GAP;
    sizer.style.height = rows * pitch + GAP + "px";
    const left = Math.max(GAP, (el.clientWidth - (c * (CELL_W + GAP) - GAP)) / 2);
    const r0 = Math.max(0, Math.floor(el.scrollTop / pitch) - 1), r1 = Math.min(rows, Math.ceil((el.scrollTop + el.clientHeight) / pitch) + 1);
    const a = r0 * c, b = Math.min(items.length, r1 * c);
    for (const [i, t] of live) if (i < a || i >= b) { t.remove(); live.delete(i); }
    for (let i = a; i < b; i++) {
      const x = left + (i % c) * (CELL_W + GAP), y = GAP + Math.floor(i / c) * pitch;
      let t = live.get(i);
      if (!t) {
        const it = items[i];
        t = h("button", { type: "button", class: "ttile", title: it.name, tabindex: -1, "aria-pressed": "false", onclick: (e: MouseEvent) => { if (e.metaKey || e.shiftKey || e.ctrlKey) toggle(i); else open(i); } },
          thumb(it, CELL_W, true), h("span", { class: "tname" }, it.name), h("span", { class: "tnum", "aria-hidden": "true" }));
        live.set(i, t); sizer.append(t);
      }
      t.style.left = x + "px"; t.style.top = y + "px";
      t.classList.toggle("on", i === sel);
      const order = chosen.indexOf(i) + 1;
      t.classList.toggle("chosen", order > 0);
      t.setAttribute("aria-pressed", String(order > 0));
      (t.lastElementChild as HTMLElement).textContent = order > 0 ? String(order) : "";
    }
  }
  function reveal() {
    const c = cols(), pitch = CELL_H + GAP, y = GAP + Math.floor(sel / c) * pitch;
    if (y < el.scrollTop) el.scrollTop = y - GAP; else if (y + CELL_H > el.scrollTop + el.clientHeight) el.scrollTop = y + CELL_H - el.clientHeight + GAP;
    render();
  }
  el.addEventListener("scroll", render, { passive: true });
  const ro = new ResizeObserver(render); ro.observe(el);
  queueMicrotask(() => { render(); reveal(); });
  return {
    el, destroy() { ro.disconnect(); },
    key(name) {
      const c = cols(), n = items.length;
      if (name === "enter") return open(sel);
      const page = Math.max(1, Math.floor(el.clientHeight / (CELL_H + GAP)) - 1) * c;
      const d = name === "left" ? -1 : name === "right" ? 1 : name === "up" ? -c : name === "down" ? c : name === "pageup" ? -page : name === "pagedown" ? page : 0;
      sel = name === "home" ? 0 : name === "end" ? n - 1 : Math.max(0, Math.min(n - 1, sel + d));
      reveal();
    },
  };
}
