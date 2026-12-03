// Images and PDFs: the system decodes, the page shows. Both stand on the dark ground.
import type { FileRef } from "../types";
import { h, errorBox, debounce } from "./dom";
import { imageUrl, pdfPageUrl, pdfUrl } from "./bridge";
import type { Ctx, View } from "./view";

const dpr = () => devicePixelRatio || 1;
export const screenW = () => Math.min(4096, Math.round(Math.max(innerWidth, innerHeight) * dpr()));
export const pageW = () => Math.round(Math.min(innerWidth - 24, 900));

/* Images fetched ahead for the neighbours; a view takes the one it needs. */
const pre = new Map<string, HTMLImageElement>();
function hold(url: string): HTMLImageElement {
  let img = pre.get(url);
  if (!img) {
    img = new Image(); img.decoding = "async"; img.src = url;
    pre.set(url, img);
    while (pre.size > 6) pre.delete(pre.keys().next().value!);
  }
  return img;
}
const take = (url: string) => { const i = pre.get(url); if (i) pre.delete(url); else { const n = new Image(); n.decoding = "async"; n.src = url; return n; } return i!; };
const pdfPages = new Map<number, Promise<[number, number][]>>();
function pdfInfo(i: number): Promise<[number, number][]> {
  let p = pdfPages.get(i);
  if (!p) {
    p = fetch(pdfUrl(i), { cache: "no-store" }).then(r => { if (!r.ok) throw new Error("pdf"); return r.json(); }).then(j => j.pages);
    pdfPages.set(i, p);
    while (pdfPages.size > 4) pdfPages.delete(pdfPages.keys().next().value!);
    p.catch(() => pdfPages.delete(i));
  }
  return p;
}
export function resetMedia() { pre.clear(); pdfPages.clear(); }
export function preloadMedia(item: FileRef, kind: "image" | "pdf") {
  if (kind === "image") hold(imageUrl(item.i, screenW()));
  else pdfInfo(item.i).then(pages => { if (pages[0]) hold(pdfPageUrl(item.i, 0, pageW() * dpr())); }).catch(() => {});
}

/** A horizontal swipe on touch moves through the row. */
export function swipe(el: HTMLElement, step: (d: -1 | 1) => void, enabled: () => boolean = () => true) {
  let x = 0, y = 0, t = 0, on = false;
  el.addEventListener("pointerdown", e => { if (e.pointerType === "mouse") return; on = true; x = e.clientX; y = e.clientY; t = e.timeStamp; });
  el.addEventListener("pointerup", e => {
    if (!on) return; on = false;
    const dx = e.clientX - x, dy = e.clientY - y;
    if (enabled() && Math.abs(dx) > 60 && Math.abs(dy) < Math.abs(dx) * 0.6 && e.timeStamp - t < 700) step(dx < 0 ? 1 : -1);
  });
  el.addEventListener("pointercancel", () => { on = false; });
}

/* ---------- image ---------- */
export function imageView(item: FileRef, ctx: Ctx): View {
  const url = imageUrl(item.i, screenW());
  const img = take(url);
  img.alt = item.name; img.draggable = false;
  const root = h("div", { class: "imgview", tabindex: 0 }, img);
  let zoomed = false, destroyed = false;
  const ready = new Promise<void>(res => {
    const ok = () => res();
    const bad = () => { if (!destroyed) root.replaceChildren(errorBox()); res(); };
    if (img.complete && img.naturalWidth) ok();
    else if (img.complete && !img.naturalWidth && img.src) bad();
    else { img.addEventListener("load", ok, { once: true }); img.addEventListener("error", bad, { once: true }); }
  });

  function zoom(ev: MouseEvent) {
    const r = img.getBoundingClientRect(), fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
    const big = new Image();
    big.onload = () => {
      if (destroyed) return;
      zoomed = true; root.classList.add("zoomed");
      img.src = big.src;
      const w = big.naturalWidth / dpr();
      img.style.width = w + "px"; img.style.height = (big.naturalHeight / dpr()) + "px";
      root.scrollLeft = fx * w - root.clientWidth / 2; root.scrollTop = fy * (big.naturalHeight / dpr()) - root.clientHeight / 2;
    };
    big.src = imageUrl(item.i, 8192);
  }
  function unzoom() { zoomed = false; root.classList.remove("zoomed"); img.removeAttribute("style"); img.src = url; }
  let drag: { x: number; y: number; sl: number; st: number; moved: boolean } | null = null;
  root.addEventListener("pointerdown", e => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, sl: root.scrollLeft, st: root.scrollTop, moved: false };
    root.setPointerCapture(e.pointerId);
  });
  root.addEventListener("pointermove", e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (zoomed && drag.moved) { root.scrollLeft = drag.sl - dx; root.scrollTop = drag.st - dy; }
  });
  root.addEventListener("pointerup", e => {
    const d = drag; drag = null;
    if (e.pointerType === "mouse" && d && !d.moved) { if (zoomed) unzoom(); else zoom(e); }
  });
  root.addEventListener("click", e => { if ((e as PointerEvent).pointerType === "touch" || (e as any).sourceCapabilities?.firesTouchEvents) { if (zoomed) unzoom(); else zoom(e); } });
  swipe(root, ctx.step, () => !zoomed);
  return { el: root, ready, focus: () => root.focus({ preventScroll: true }), destroy() { destroyed = true; } };
}

/* ---------- pdf ---------- */
export function pdfView(item: FileRef, ctx: Ctx): View {
  const root = h("div", { class: "pdfview", tabindex: 0 });
  const col = h("div", { class: "pcol" });
  root.append(col);
  let destroyed = false, pages: [number, number][] = [], w = 0, io: IntersectionObserver | null = null;
  const els: HTMLElement[] = [];
  const load = (el: HTMLElement, on: boolean) => {
    const p = +el.dataset.p!;
    if (on && !el.firstChild) {
      const url = pdfPageUrl(item.i, p, w * dpr());
      const img = take(url);
      img.alt = `Seite ${p + 1}`; img.draggable = false;
      img.addEventListener("error", () => img.remove(), { once: true });
      el.append(img);
    } else if (!on && el.firstChild) el.replaceChildren();
  };
  function layout() {
    w = Math.max(200, Math.min(pageW(), root.clientWidth - 24 || pageW()));
    io?.disconnect();
    io = new IntersectionObserver(l => { for (const x of l) load(x.target as HTMLElement, x.isIntersecting); }, { root, rootMargin: "150% 0px" });
    els.forEach((el, i) => { el.style.width = w + "px"; el.style.height = Math.round(w * pages[i][1] / pages[i][0]) + "px"; el.replaceChildren(); io!.observe(el); });
  }
  const ready = pdfInfo(item.i).then(p => {
    if (destroyed) return;
    pages = p;
    if (!pages.length) throw new Error("empty");
    pages.forEach((_, i) => { const el = h("div", { class: "pg", "data-p": i }); els.push(el); col.append(el); });
    layout();
    const first = els[0].querySelector("img") as HTMLImageElement | null;
    return new Promise<void>(res => {
      const t = setTimeout(res, 3000); // a slow first page must not hold the timing for ever
      const poll = () => { const im = els[0].querySelector("img") as HTMLImageElement | null; if (im?.complete) { clearTimeout(t); res(); } else if (!destroyed) setTimeout(poll, 10); else res(); };
      void first; poll();
    });
  }).catch(() => { if (!destroyed) root.replaceChildren(errorBox()); });
  const onResize = debounce(() => { if (pages.length && Math.abs(Math.min(pageW(), root.clientWidth - 24) - w) > 2) layout(); }, 150);
  addEventListener("resize", onResize);
  swipe(root, ctx.step);
  return {
    el: root, ready, focus: () => root.focus({ preventScroll: true }),
    key(cmd) { if (cmd === "pagedown" || cmd === "pageup") { root.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * root.clientHeight * 0.9); } return false; },
    destroy() { destroyed = true; io?.disconnect(); removeEventListener("resize", onResize); },
  };
}

/* ---------- other (Android and the dev server: a card; the Mac lays Quick Look over the page) ---------- */
export function otherView(ctx: Ctx, card: boolean): View {
  if (!card) return { el: h("div", { class: "otherview" }), ready: Promise.resolve(), destroy() {} };
  const el = h("div", { class: "otherview" }, h("div", { class: "card" },
    h("p", { class: "lead" }, "Das zeigt Monet nicht selbst."),
    h("button", { type: "button", class: "btn primary", onclick: () => ctx.upload() }, "In Monet hochladen und ansehen"),
    h("button", { type: "button", class: "btn", onclick: () => ctx.edit() }, "Mit anderer App öffnen")));
  return { el, ready: Promise.resolve(), destroy() {} };
}
