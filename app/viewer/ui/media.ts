// What images and PDFs share: the neighbours fetched ahead, the PDF page sizes, the swipe, and the card for what the
// viewer does not draw. The views are imageview.ts and pdfview.ts; both stand on the dark ground.
import type { FileRef } from "../types";
import { h, errorBox, debounce } from "./dom";
import { imageUrl, pdfPageUrl, pdfUrl, platform } from "./bridge";
import type { Ctx, View } from "./view";

export const dpr = () => devicePixelRatio || 1;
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
export const take = (url: string) => { const i = pre.get(url); if (i) pre.delete(url); else { const n = new Image(); n.decoding = "async"; n.src = url; return n; } return i!; };
const pdfPages = new Map<number, Promise<[number, number][]>>();
export function pdfInfo(i: number): Promise<[number, number][]> {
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

/* ---------- other (Android and the dev server: a card; the Mac lays Quick Look over the page) ---------- */
export function otherView(ctx: Ctx, card: boolean): View {
  if (!card) return { el: h("div", { class: "otherview" }), ready: Promise.resolve(), destroy() {} };
  const el = h("div", { class: "otherview" }, h("div", { class: "card" },
    h("p", { class: "lead" }, "Das zeigt Monet nicht selbst."),
    ...(platform === "web" ? [h("button", { type: "button", class: "btn primary", onclick: () => ctx.edit() }, "Herunterladen")] : [
      h("button", { type: "button", class: "btn primary", onclick: () => ctx.upload() }, "In Monet hochladen und ansehen"),
      h("button", { type: "button", class: "btn", onclick: () => ctx.edit() }, "Mit anderer App öffnen")])));
  return { el, ready: Promise.resolve(), destroy() {} };
}
