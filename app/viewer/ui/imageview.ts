// An image: the system decodes, the page shows; a click zooms to the full size. With the tool bar open the page also
// turns, crops, straightens and shrinks it: the preview is this page's own picture under CSS transforms, nothing is
// re-encoded until the file is saved (docs/viewer.md, "Editing", images).
import type { FileRef } from "../types";
import { h, errorBox } from "./dom";
import { act, fileBytes, imageUrl, writeFile, type SaveResult } from "./bridge";
import { dpr, screenW, swipe, take } from "./media";
import type { Cmd } from "./keys";
import type { Ctx, View } from "./view";
import { EditLog } from "../edit/log";
import type { SaveMode } from "../edit/editor";
import { imageSize, turnJpeg } from "../edit/exif";
import {
  ASPECTS, aspectRatio, fitCrop, fractionRatio, initialState, isPlain, isTurnOnly, layout, moveCrop, resizeCrop, saveArgs,
  stateOp, turnState, type Aspect, type Crop, type Handle, type ImgState, type Layout, type Model,
} from "../edit/image";

const RAW = /\.(dng|cr2|cr3|nef|arw|raf|orf|rw2)$/i;
const SIZES = [3840, 2560, 1920, 1280, 800];
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
type Tool = "crop" | "straighten" | "shrink";

/** Files this page wrote: the page's picture cache would show the old bytes under the same url, so their urls carry the mtime. */
const written = new Set<number>();

export function imageView(item: FileRef, ctx: Ctx): View {
  const src = (w: number) => imageUrl(item.i, w) + (written.has(item.i) ? "&v=" + item.mtime : "");
  const url = src(screenW());
  const img = take(url);
  img.alt = item.name; img.draggable = false;
  const root = h("div", { class: "imgview", tabindex: 0 }, img);
  let zoomed = false, destroyed = false, nw = 0, nh = 0;
  const ready = new Promise<void>(res => {
    const ok = () => { nw = img.naturalWidth; nh = img.naturalHeight; res(); };
    const bad = () => { if (!destroyed) root.replaceChildren(errorBox()); res(); };
    if (img.complete && img.naturalWidth) ok();
    else if (img.complete && !img.naturalWidth && img.src) bad();
    else { img.addEventListener("load", ok, { once: true }); img.addEventListener("error", bad, { once: true }); }
  });

  /* ---------- zoom (unchanged: only while no edit is on the picture) ---------- */
  function zoom(ev: MouseEvent) {
    if (editing()) return;
    const r = img.getBoundingClientRect(), fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
    const big = new Image();
    big.onload = () => {
      if (destroyed || editing()) return;
      zoomed = true; root.classList.add("zoomed");
      img.src = big.src;
      const w = big.naturalWidth / dpr();
      img.style.width = w + "px"; img.style.height = (big.naturalHeight / dpr()) + "px";
      root.scrollLeft = fx * w - root.clientWidth / 2; root.scrollTop = fy * (big.naturalHeight / dpr()) - root.clientHeight / 2;
    };
    big.src = src(8192);
  }
  function unzoom() { zoomed = false; root.classList.remove("zoomed"); img.removeAttribute("style"); img.src = url; }
  let drag: { x: number; y: number; sl: number; st: number; moved: boolean } | null = null;
  root.addEventListener("pointerdown", e => {
    if (e.pointerType !== "mouse" || e.button !== 0 || editing()) return;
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
  swipe(root, ctx.step, () => !zoomed && !editing());

  /* ---------- editing ---------- */
  const model: Model = { state: initialState() };
  const log = new EditLog();
  let tool: Tool | null = null, open = false, aspect: Aspect = "Frei", draft: Crop = [0, 0, 1, 1], live: number | null = null, orig: [number, number] | null = null;
  const prev = ctx.keep as { open?: boolean } | undefined;

  const win = h("div", { class: "imgwin" });
  const grid = h("div", { class: "imggrid", "aria-hidden": "true" });
  const frame = h("div", { class: "imgframe" });
  for (const hd of HANDLES) frame.append(h("i", { class: "imgh " + hd, "data-h": hd }));
  const editing = () => tool !== null || !isPlain(model.state);

  const wrap = h("div", { class: "imgwrap" });
  const bar = h("div", { class: "imgtools", role: "toolbar", "aria-label": "Bild bearbeiten" });
  const sub = h("div", { class: "imgsub" });
  const openBtn = h("button", { type: "button", class: "btn imgopen", hidden: "" }, "Bild bearbeiten");
  wrap.append(bar, sub, root, openBtn);

  const btn = (label: string, on: () => void, cls = "") => h("button", { type: "button", class: "btn " + cls, onclick: on }, label);
  const state = () => (live === null ? model.state : { ...model.state, angle: live });

  function redraw() {
    if (destroyed || !nw) return;
    if (!editing()) {
      if (root.classList.contains("editing")) { root.classList.remove("editing", "grid"); img.removeAttribute("style"); root.replaceChildren(img); }
      reflect();
      return;
    }
    if (zoomed) unzoom();
    if (!root.classList.contains("editing")) { root.classList.add("editing"); win.replaceChildren(img, grid, frame); root.replaceChildren(win); }
    const crop = tool === "crop";
    const L = layout(state(), nw, nh, Math.max(40, root.clientWidth - 24), Math.max(40, root.clientHeight - 24), crop);
    win.style.width = L.winW + "px"; win.style.height = L.winH + "px";
    img.style.cssText = `width:${L.imgW}px;height:${L.imgH}px;left:${L.left}px;top:${L.top}px;transform:rotate(${L.deg}deg)`;
    frame.hidden = !crop;
    if (crop) frame.style.cssText = `left:${draft[0] * 100}%;top:${draft[1] * 100}%;width:${draft[2] * 100}%;height:${draft[3] * 100}%`;
    reflect();
  }
  const layoutNow = (): Layout => layout(state(), nw, nh, 1, 1, true);

  /* the frame: drag inside moves, a handle resizes */
  frame.addEventListener("pointerdown", e => {
    e.stopPropagation(); e.preventDefault();
    const hd = (e.target as HTMLElement).dataset.h as Handle | undefined, r = win.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY, start = draft.slice() as Crop;
    frame.setPointerCapture(e.pointerId);
    const L = layoutNow(), ratio = aspectRatio(aspect, L.w, L.h), f = ratio === null ? null : fractionRatio(ratio, L.w, L.h);
    const mv = (m: PointerEvent) => {
      draft = hd
        ? resizeCrop(start, hd, (m.clientX - r.left) / r.width, (m.clientY - r.top) / r.height, f)
        : moveCrop(start, (m.clientX - sx) / r.width, (m.clientY - sy) / r.height);
      redraw();
    };
    const up = () => { frame.removeEventListener("pointermove", mv); frame.removeEventListener("pointerup", up); frame.removeEventListener("pointercancel", up); };
    frame.addEventListener("pointermove", mv); frame.addEventListener("pointerup", up); frame.addEventListener("pointercancel", up);
  });

  function push(label: string, to: ImgState, key?: string) { log.push(stateOp(model, label, to, redraw, key)); }
  function turn(d: 90 | 270) { setTool(null); push(d === 90 ? "Rechts drehen" : "Links drehen", turnState(model.state, d)); }
  function applyCrop() {
    const c = draft, s = model.state;
    setTool(null);
    if (c.some((v, k) => Math.abs(v - s.crop[k]) > 1e-6)) push("Zuschneiden", { ...s, crop: c });
  }
  function setTool(t: Tool | null) {
    if (tool === t) t = null;
    tool = t; live = null; root.classList.remove("grid");
    if (t === "crop") {
      draft = model.state.crop.slice() as Crop;
      if (aspect !== "Frei") { const L = layout(model.state, nw, nh, 1, 1, true), r = aspectRatio(aspect, L.w, L.h); if (r) draft = fitCrop(draft, fractionRatio(r, L.w, L.h)); }
    }
    renderBar(); redraw();
  }
  function toggle(on: boolean) {
    open = on;
    if (!on) tool = null, live = null;
    renderBar(); redraw();
  }

  const fmtAngle = (a: number) => a.toFixed(1).replace(".", ",") + "°";
  let angleOut: HTMLElement | null = null, angleIn: HTMLInputElement | null = null, resetBtn: HTMLButtonElement | null = null;
  const toolBtns = new Map<Tool, HTMLElement>();
  function renderBar() {
    openBtn.hidden = open || !v.editor;
    bar.hidden = !open; sub.hidden = !open || !tool;
    bar.replaceChildren(); sub.replaceChildren(); toolBtns.clear(); angleOut = angleIn = null;
    if (!open) return;
    const t = (tl: Tool, label: string) => { const b = btn(label, () => setTool(tl)); toolBtns.set(tl, b); return b; };
    resetBtn = btn("Zurücksetzen", () => { setTool(null); if (!isPlain(model.state)) push("Zurücksetzen", initialState()); }) as HTMLButtonElement;
    const big = shrinkChoices();
    bar.append(
      btn("Links drehen", () => turn(270)), btn("Rechts drehen", () => turn(90)),
      t("crop", "Zuschneiden"), t("straighten", "Begradigen"), big.length ? t("shrink", "Verkleinern") : null,
      resetBtn, btn("×", () => toggle(false), "x"));
    bar.lastElementChild!.setAttribute("aria-label", "Werkzeuge schließen");
    if (tool === "crop") {
      for (const a of ASPECTS) sub.append(btn(a, () => {
        aspect = a;
        const L = layoutNow(), r = aspectRatio(a, L.w, L.h);
        if (r) draft = fitCrop(draft, fractionRatio(r, L.w, L.h));
        renderBar(); redraw();
      }, a === aspect ? "on" : ""));
      sub.append(btn("Fertig", applyCrop, "primary"));
    } else if (tool === "straighten") {
      angleIn = h("input", { type: "range", min: "-45", max: "45", step: "0.1", value: String(model.state.angle), "aria-label": "Winkel" }) as HTMLInputElement;
      angleOut = h("span", { class: "imgval" }, fmtAngle(model.state.angle));
      angleIn.addEventListener("pointerdown", () => { log.seal(); root.classList.add("grid"); });
      angleIn.addEventListener("input", () => { live = Number(angleIn!.value); angleOut!.textContent = fmtAngle(live); root.classList.add("grid"); redraw(); });
      angleIn.addEventListener("change", () => {
        const a = Number(angleIn!.value); live = null; root.classList.remove("grid");
        if (a !== model.state.angle) push("Begradigen", { ...model.state, angle: a }, "angle"); else redraw();
      });
      sub.append(angleIn, angleOut, btn("Fertig", () => setTool(null), "primary"));
    } else if (tool === "shrink") {
      sub.append(h("span", { class: "imgval" }, "Längste Seite:"));
      for (const s of big) sub.append(btn(s + " px", () => push("Verkleinern", { ...model.state, max: model.state.max === s ? 0 : s }), model.state.max === s ? "on" : ""));
      sub.append(btn("Original", () => model.state.max && push("Verkleinern", { ...model.state, max: 0 }), model.state.max ? "" : "on"), btn("Fertig", () => setTool(null), "primary"));
    }
    reflect();
  }
  /** What the bar shows of the state, without rebuilding it (a slider being dragged must stay). */
  function reflect() {
    if (resetBtn) resetBtn.disabled = isPlain(model.state) && !tool;
    for (const [k, b] of toolBtns) b.classList.toggle("on", tool === k);
    if (tool === "straighten" && angleIn && live === null) { angleIn.value = String(model.state.angle); angleOut!.textContent = fmtAngle(model.state.angle); }
    if (tool === "shrink") for (const b of sub.querySelectorAll("button")) {
      const m = /^(\d+) px$/.exec(b.textContent ?? ""), cur = model.state.max;
      if (m) b.classList.toggle("on", Number(m[1]) === cur); else if (b.textContent === "Original") b.classList.toggle("on", cur === 0);
    }
    root.classList.toggle("cropping", tool === "crop");
  }
  /** The sizes that make the picture smaller: only those below its longest side (all of them while that is unknown). */
  function shrinkChoices(): number[] {
    const longest = orig ? Math.max(orig[0], orig[1]) : (nw && nw < screenW() && nh < screenW() ? Math.max(nw, nh) : 0);
    return longest ? SIZES.filter(s => s < longest) : SIZES;
  }

  openBtn.addEventListener("click", () => { toggle(true); root.focus({ preventScroll: true }); });
  new ResizeObserver(() => { if (editing()) redraw(); }).observe(root);

  async function save(it: FileRef, mode: SaveMode): Promise<SaveResult> {
    const s = model.state, copy = "copy" in mode;
    if (isPlain(s)) return { ok: true };
    const r = await write(it, s, mode, copy);
    if (r.ok && !copy) written.add(it.i);
    return r;
  }
  async function write(it: FileRef, s: ImgState, mode: SaveMode, copy: boolean): Promise<SaveResult> {
    if (isTurnOnly(s) && /\.jpe?g$/i.test(it.name)) {
      try {
        const out = turnJpeg(await fileBytes(it).read(0, it.size), s.rot);
        if (out) return await writeFile(it, out, mode);
      } catch { /* the native save below */ }
    }
    const r = await act("imagesave", saveArgs(s, it.i, copy));
    return { ok: r.ok, message: r.ok ? undefined : (r.message ?? "Das ließ sich nicht schreiben."), i: typeof r.i === "number" ? r.i : undefined, name: typeof r.name === "string" ? r.name : undefined, pending: r.pending === true };
  }

  const v: View = {
    el: wrap,
    ready,
    focus: () => root.focus({ preventScroll: true }),
    key(cmd: Cmd) {
      if (cmd === "escape") {
        if (tool) { setTool(null); return true; }
        if (open) { toggle(false); return true; }
        return false;
      }
      if (cmd === "enter" && tool) { if (tool === "crop") applyCrop(); else setTool(null); return true; }
      return false;
    },
    typed(ch) {
      if (!open || !v.editor || !wrap.contains(document.activeElement) || (ch !== "r" && ch !== "R")) return false;
      turn(ch === "R" ? 270 : 90);
      return true;
    },
    keep: () => ({ open }),
    destroy() { destroyed = true; },
  };

  ready.then(async () => {
    if (destroyed || !nw) return;
    v.editor = { log, save, copyOnly: RAW.test(item.name) ? item.name.replace(/\.[^.]+$/, "") + ".jpg" : undefined };
    if (prev?.open) open = true;
    renderBar();
    ctx.changed();
    try { orig = imageSize(await fileBytes(item).read(0, Math.min(item.size, 262144))); } catch { /* unknown size */ }
    if (open && !destroyed) renderBar();
  });
  return v;
}
