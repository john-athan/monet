// An image: the system decodes, the page shows; a pinch, Ctrl/⌘ + wheel or a click zooms, up to the full size.
// With the tool bar open the page also turns, crops, straightens and shrinks it: the preview is this page's own
// picture under CSS transforms, nothing is re-encoded until the file is saved (docs/viewer.md, "Editing", images).
import type { FileRef } from "../types";
import { h, errorBox } from "./dom";
import { iconBtn } from "./icon";
import { act, fileBytes, imageUrl, writeFile, type SaveResult } from "./bridge";
import { dpr, screenW, swipe, take } from "./media";
import type { Cmd } from "./keys";
import type { Ctx, View } from "./view";
import { EditLog } from "../edit/log";
import { clamp, zoomAt, maxScale, oneToOne, type View as ZView, type Box } from "../../client/lib/zoom";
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

  /* ---------- zoom: only while no edit is on the picture ----------
     The fitted picture is laid out by CSS; zooming pins that size and moves it with a transform (client/lib/zoom.ts,
     the photo page's arithmetic). A pinch on touch or the trackpad, Ctrl or ⌘ with the wheel, Safari's gesture and
     + - 0 zoom at the point; a click (a double tap on touch) goes fit <-> 1:1; dragging or two-finger scrolling moves
     the zoomed picture. Past the screen-sized copy the full size is fetched once. */
  let zv: ZView = { s: 1, x: 0, y: 0 }, box: Box = { fx: 0, fy: 0, fw: 1, fh: 1, W: 1, H: 1 }, bigAsked = false;
  const fullW = () => {
    const long = Math.min(8192, orig ? Math.max(orig[0], orig[1]) : Math.max(nw, nh));
    return long * box.fw / Math.max(box.fw, box.fh);
  };
  const sMax = () => maxScale(box, fullW(), dpr());
  function measure() {
    img.style.removeProperty("width"); img.style.removeProperty("height"); img.style.removeProperty("transform");
    box = { fx: img.offsetLeft, fy: img.offsetTop, fw: img.offsetWidth || 1, fh: img.offsetHeight || 1, W: root.clientWidth, H: root.clientHeight };
  }
  function show(n: ZView) {
    if (editing() || !nw || destroyed) return;
    if (!zoomed) measure();
    zv = clamp(n, box, sMax());
    if (zv.s <= 1.01) { unzoom(); return; }
    zoomed = true; root.classList.add("zoomed");
    img.style.width = box.fw + "px"; img.style.height = box.fh + "px";
    img.style.transform = `translate(${zv.x}px,${zv.y}px) scale(${zv.s})`;
    if (!bigAsked && box.fw * zv.s * dpr() > img.naturalWidth * 1.15) {
      bigAsked = true;
      const big = new Image(); big.decoding = "async";
      big.onload = () => { if (!destroyed && !editing()) img.src = big.src; };
      big.src = src(8192);
    }
  }
  function unzoom() {
    zv = { s: 1, x: 0, y: 0 };
    if (!zoomed) return;
    zoomed = false; root.classList.remove("zoomed"); img.removeAttribute("style");
  }
  const local = (e: { clientX: number; clientY: number }) => { const r = root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const zoomTo = (s: number, px: number, py: number) => { if (!zoomed) measure(); show(zoomAt(zv, s, px, py, box)); };
  function flip(px: number, py: number) {
    if (zoomed) { unzoom(); return; }
    measure();
    zoomTo(Math.min(sMax(), Math.max(2.5, oneToOne(box, fullW(), dpr()))), px, py);
  }

  const pts = new Map<number, { x: number; y: number }>();
  let gest: { v: ZView; d: number; mx: number; my: number; moved: boolean } | null = null, tap = { t: 0, x: 0, y: 0 };
  function begin() {
    const ps = [...pts.values()];
    const mx = ps.reduce((a, p) => a + p.x, 0) / ps.length, my = ps.reduce((a, p) => a + p.y, 0) / ps.length;
    gest = { v: { ...zv }, d: ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0, mx, my, moved: gest?.moved ?? false };
  }
  root.addEventListener("pointerdown", e => {
    if (editing() || (e.pointerType === "mouse" && e.button !== 0)) return;
    root.setPointerCapture(e.pointerId);
    if (!pts.size) gest = null;
    pts.set(e.pointerId, local(e));
    begin();
    if (pts.size > 1) gest!.moved = true;
  });
  root.addEventListener("pointermove", e => {
    if (!pts.has(e.pointerId) || !gest || editing()) return;
    const p = local(e); pts.set(e.pointerId, p);
    const ps = [...pts.values()];
    if (ps.length > 1) {
      const mx = (ps[0].x + ps[1].x) / 2, my = (ps[0].y + ps[1].y) / 2, d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
      if (!zoomed) measure();
      const s = Math.max(1, gest.v.s * d / (gest.d || d)), z = zoomAt(gest.v, s, gest.mx, gest.my, box);
      show({ s, x: z.x + mx - gest.mx, y: z.y + my - gest.my });
      return;
    }
    const dx = p.x - gest.mx, dy = p.y - gest.my;
    if (Math.abs(dx) + Math.abs(dy) > 4) gest.moved = true;
    if (zoomed && gest.moved) show({ s: gest.v.s, x: gest.v.x + dx, y: gest.v.y + dy });
  });
  const lift = (e: PointerEvent) => {
    if (!pts.has(e.pointerId)) return;
    const p = local(e); pts.delete(e.pointerId);
    if (pts.size) { begin(); return; } // one finger left: it moves on from here
    const g = gest; gest = null;
    if (!g || g.moved || e.type === "pointercancel" || editing()) return;
    if (e.pointerType === "mouse") { flip(p.x, p.y); return; }
    // touch: a second tap close to the first goes fit <-> 1:1
    if (e.timeStamp - tap.t < 320 && Math.hypot(p.x - tap.x, p.y - tap.y) < 40) { flip(p.x, p.y); tap.t = 0; } else tap = { t: e.timeStamp, ...p };
  };
  root.addEventListener("pointerup", lift); root.addEventListener("pointercancel", lift);
  // wheel: a trackpad pinch arrives with ctrlKey; Ctrl/⌘ + wheel and a mouse wheel zoom; a two-finger scroll moves
  root.addEventListener("wheel", e => {
    if (editing()) return;
    const p = local(e), px = e.deltaMode ? 30 : 1;
    const mouse = e.deltaMode !== 0 || (Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50 && e.deltaX === 0);
    if (e.ctrlKey || e.metaKey || mouse) { e.preventDefault(); zoomTo(zv.s * Math.exp(-e.deltaY * px * (e.ctrlKey ? .01 : .0022)), p.x, p.y); return; }
    if (zoomed) { e.preventDefault(); show({ ...zv, x: zv.x - e.deltaX, y: zv.y - e.deltaY }); }
  }, { passive: false });
  let g0 = 1;
  root.addEventListener("gesturestart", e => { e.preventDefault(); g0 = zv.s; });
  root.addEventListener("gesturechange", e => { e.preventDefault(); if (editing()) return; const p = local(e as unknown as MouseEvent); zoomTo(g0 * (e as unknown as { scale: number }).scale, p.x, p.y); });
  new ResizeObserver(() => { if (zoomed && !editing()) unzoom(); }).observe(root);
  swipe(root, ctx.step, () => !zoomed && !editing() && pts.size === 0);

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
  const bar = h("div", { class: "imgtools", role: "toolbar", "aria-label": "Bild bearbeiten", hidden: true });
  const sub = h("div", { class: "imgsub", hidden: true });
  const openBtn = iconBtn("stift", "Bild bearbeiten", () => toggle(true), "imgopen", { hidden: true });
  wrap.append(bar, sub, root, openBtn);

  const choice = (label: string, value: string | number, on: () => void) =>
    h("button", { type: "button", class: "btn", value, onclick: on }, label);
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
    const returnTo = tool && sub.contains(document.activeElement) ? toolBtns.get(tool) : null;
    if (tool === t) t = null;
    tool = t; live = null; root.classList.remove("grid");
    if (t === "crop") {
      draft = model.state.crop.slice() as Crop;
      if (aspect !== "Frei") { const L = layout(model.state, nw, nh, 1, 1, true), r = aspectRatio(aspect, L.w, L.h); if (r) draft = fitCrop(draft, fractionRatio(r, L.w, L.h)); }
    }
    renderBar(); redraw();
    returnTo?.focus({ preventScroll: true });
  }
  function toggle(on: boolean) {
    open = on;
    if (!on) tool = null, live = null;
    renderBar(); redraw();
    (on ? turnLeft : openBtn).focus({ preventScroll: true });
  }

  const fmtAngle = (a: number) => a.toFixed(1).replace(".", ",") + "°";
  let angleOut: HTMLElement | null = null, angleIn: HTMLInputElement | null = null;
  const toolBtns = new Map<Tool, HTMLElement>();
  const toolButton = (tl: Tool, name: string, label: string) => {
    const b = iconBtn(name, label, () => setTool(tl));
    toolBtns.set(tl, b);
    return b;
  };
  const turnLeft = iconBtn("drehen-links", "Links drehen", () => turn(270));
  const shrink = toolButton("shrink", "verkleinern", "Verkleinern");
  const resetBtn = iconBtn("rueckgaengig", "Zurücksetzen", () => { setTool(null); if (!isPlain(model.state)) push("Zurücksetzen", initialState()); });
  bar.append(turnLeft, iconBtn("drehen-rechts", "Rechts drehen", () => turn(90)),
    toolButton("crop", "zuschneiden", "Zuschneiden"), toolButton("straighten", "begradigen", "Begradigen"), shrink,
    resetBtn, iconBtn("x", "Werkzeuge schließen", () => toggle(false), "x"));
  function renderBar() {
    openBtn.hidden = open || !v.editor;
    bar.hidden = !open; sub.hidden = !open || !tool;
    sub.replaceChildren(); angleOut = angleIn = null;
    if (!open) return;
    const big = shrinkChoices();
    shrink.hidden = !big.length;
    if (tool === "crop") {
      for (const a of ASPECTS) sub.append(choice(a, a, () => {
        aspect = a;
        const L = layoutNow(), r = aspectRatio(a, L.w, L.h);
        if (r) draft = fitCrop(draft, fractionRatio(r, L.w, L.h));
        redraw();
      }));
      sub.append(iconBtn("check", "Fertig", applyCrop, "primary"));
    } else if (tool === "straighten") {
      angleIn = h("input", { type: "range", min: "-45", max: "45", step: "0.1", value: String(model.state.angle), "aria-label": "Winkel" }) as HTMLInputElement;
      angleOut = h("span", { class: "imgval" }, fmtAngle(model.state.angle));
      angleIn.addEventListener("pointerdown", () => { log.seal(); root.classList.add("grid"); });
      angleIn.addEventListener("input", () => { live = Number(angleIn!.value); angleOut!.textContent = fmtAngle(live); root.classList.add("grid"); redraw(); });
      angleIn.addEventListener("change", () => {
        const a = Number(angleIn!.value); live = null; root.classList.remove("grid");
        if (a !== model.state.angle) push("Begradigen", { ...model.state, angle: a }, "angle"); else redraw();
      });
      sub.append(angleIn, angleOut, iconBtn("check", "Fertig", () => setTool(null), "primary"));
    } else if (tool === "shrink") {
      sub.append(h("span", { class: "imgval" }, "Längste Seite:"));
      for (const s of big) sub.append(choice(s + " px", s, () => push("Verkleinern", { ...model.state, max: model.state.max === s ? 0 : s })));
      sub.append(choice("Original", 0, () => model.state.max && push("Verkleinern", { ...model.state, max: 0 })), iconBtn("check", "Fertig", () => setTool(null), "primary"));
    }
    reflect();
  }
  /** What the bar shows of the state, without rebuilding it (a slider being dragged must stay). */
  function reflect() {
    resetBtn.disabled = isPlain(model.state) && !tool;
    for (const [k, b] of toolBtns) b.setAttribute("aria-pressed", String(tool === k));
    if (tool === "straighten" && angleIn && live === null) { angleIn.value = String(model.state.angle); angleOut!.textContent = fmtAngle(model.state.angle); }
    const current = tool === "crop" ? aspect : String(model.state.max);
    for (const b of sub.querySelectorAll<HTMLButtonElement>("button[value]")) b.setAttribute("aria-pressed", String(b.value === current));
    root.classList.toggle("cropping", tool === "crop");
  }
  /** The sizes that make the picture smaller: only those below its longest side (all of them while that is unknown). */
  function shrinkChoices(): number[] {
    const longest = orig ? Math.max(orig[0], orig[1]) : (nw && nw < screenW() && nh < screenW() ? Math.max(nw, nh) : 0);
    return longest ? SIZES.filter(s => s < longest) : SIZES;
  }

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
      if (!editing() && (ch === "+" || ch === "-" || ch === "0")) {
        if (ch === "0") unzoom();
        else { if (!zoomed) measure(); zoomTo(zv.s * (ch === "+" ? 1.5 : 1 / 1.5), box.W / 2, box.H / 2); }
        return true;
      }
      if (!open || !v.editor || !wrap.contains(document.activeElement) || (ch !== "r" && ch !== "R")) return false;
      turn(ch === "R" ? 270 : 90);
      return true;
    },
    keep: () => ({ open }),
    destroy() { destroyed = true; },
  };

  ready.then(async () => {
    if (destroyed || !nw) return;
    if (!ctx.row.ro) v.editor = { log, save, copyOnly: RAW.test(item.name) ? item.name.replace(/\.[^.]+$/, "") + ".jpg" : undefined };
    if (prev?.open) open = true;
    renderBar();
    ctx.changed();
    try { orig = imageSize(await fileBytes(item).read(0, Math.min(item.size, 262144))); } catch { /* unknown size */ }
    if (open && !destroyed) renderBar();
  });
  return v;
}
