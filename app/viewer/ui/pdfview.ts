// A PDF: page images from the native renderer, loaded as they come near the screen, and (docs/viewer.md, "Editing")
// the tools to mark, write, draw, sign, fill in and rearrange it. Changes are Ops on one EditLog that only change an
// EditState; until the file is saved the page draws them over the native image (SVG per page, in PDF points), and
// the save is one incremental update (edit/pdf/edits.ts).
import type { FileRef } from "../types";
import { h, errorBox, debounce } from "./dom";
import { iconBtn } from "./icon";
import { fileBytes, pdfPageUrl, writeFile } from "./bridge";
import { dpr, pageW, pdfInfo, swipe, take } from "./media";
import type { Ctx, View } from "./view";
import type { Cmd } from "./keys";
import { EditLog, type Op } from "../edit/log";
import { saveBytes } from "../edit/editor";
import { openField, type Field } from "../edit/field";
import { PdfDoc, type Field as PdfField } from "../edit/pdf/reader";
import { buildUpdate, hasChanges, newState, type EditState, type PageSlot } from "../edit/pdf/edits";
import { buildCopy, pagesLabel } from "../edit/pdf/copy";
import { BLACK, INK, NOTE, YELLOW, textBox, type Annot, type RGB } from "../edit/pdf/annots";
import { decodePng, type Raster } from "../edit/pdf/png";
import { dims, fromView, rectFromView, rectToView, toView, type Geo } from "../edit/pdf/geom";

export const ENCRYPTED = "Diese PDF ist verschlüsselt.";
const EDIT_MAX = 200 * 1024 * 1024;
export const SIG_KEY = "monet.signature";
type Tool = "select" | "hl" | "note" | "ink" | "text" | "sig";
const NS = "http://www.w3.org/2000/svg";

/** The whole file, for the parser. */
export async function readWhole(item: FileRef): Promise<Uint8Array> {
  const src = fileBytes(item), out = new Uint8Array(item.size);
  const STEP = 8 << 20;
  for (let o = 0; o < item.size; o += STEP) out.set(await src.read(o, Math.min(STEP, item.size - o)), o);
  return out;
}

/** Several PDFs into one new file (the Lichttisch's "Zusammenfügen"): written next to the first as "Zusammengefügt.pdf". */
export async function mergePdfs(items: FileRef[]): Promise<{ ok: boolean; message?: string; i?: number; name?: string }> {
  try {
    const docs: PdfDoc[] = [];
    for (const it of items) {
      if (it.size > EDIT_MAX) return { ok: false, message: "Zu groß zum Bearbeiten." };
      const d = await PdfDoc.open(await readWhole(it));
      if (d.encrypted) return { ok: false, message: ENCRYPTED };
      docs.push(d);
    }
    const bytes = buildCopy(docs.map(doc => ({ doc, pages: doc.pages().map(p => p.index) })));
    return await writeFile(items[0], bytes, { copy: "Zusammengefügt.pdf" });
  } catch { return { ok: false, message: "Das ließ sich nicht zusammenfügen." }; }
}

const sv = (tag: string, a: Record<string, string | number> = {}, ...kids: (Element | string)[]): SVGElement => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
  for (const c of kids) e.append(c);
  return e as SVGElement;
};
const rgb = (c: RGB) => `rgb(${c.map(v => Math.round(v * 255)).join(",")})`;

interface Pg {
  orig: number; el: HTMLElement; img: HTMLImageElement | null; svg: SVGSVGElement; forms: HTMLElement;
  formRot: number; k: number;
}

export function pdfView(item: FileRef, ctx: Ctx): View {
  const root = h("div", { class: "pdfview", tabindex: 0 });
  const col = h("div", { class: "pcol" });
  const scroller = h("div", { class: "pscroll" }, col);
  const panel = h("aside", { class: "ppanel", "aria-label": "Seiten", hidden: true });
  const bar = h("div", { class: "ptools", role: "toolbar", "aria-label": "PDF bearbeiten", hidden: true });
  root.append(bar, h("div", { class: "pbody" }, scroller, panel));

  let destroyed = false, pages: [number, number][] = [], w = 0, io: IntersectionObserver | null = null;
  let doc: PdfDoc | null = null, st: EditState | null = null;
  const log = new EditLog();
  const P: Pg[] = [];
  let tool: Tool = "select", selected = 0, panelOpen = false, nextId = 1, field: Field | null = null;
  const chosen = new Set<number>();
  const k0 = ctx.keep as { top?: number; panel?: boolean } | undefined;
  const thumbs = new Map<number, HTMLImageElement>();

  /* ---------- geometry ---------- */
  const slotOf = (o: number): PageSlot | undefined => st?.slots.find(s => s.orig === o);
  const geoOf = (o: number): Geo => {
    const pi = doc?.pages()[o];
    if (pi) return { box: pi.box, rot: (pi.rotate + (slotOf(o)?.turn ?? 0)) % 360 };
    return { box: [0, 0, pages[o][0], pages[o][1]], rot: 0 };
  };
  const turnOf = (o: number) => slotOf(o)?.turn ?? 0;

  /** The unrotated native image placed inside a box that shows it turned by `turn`. */
  function placeImg(img: HTMLElement, bw: number, bh: number, turn: number) {
    const sw = turn === 90 || turn === 270, iw = sw ? bh : bw, ih = sw ? bw : bh;
    img.style.cssText = `width:${iw}px;height:${ih}px;left:${(bw - iw) / 2}px;top:${(bh - ih) / 2}px;transform:rotate(${turn}deg)`;
  }

  /* ---------- the pages ---------- */
  const load = (el: HTMLElement, on: boolean) => {
    const o = +el.dataset.p!, p = P[o];
    if (on && !p.img) {
      const img = take(pdfPageUrl(item.i, o, w * dpr()));
      img.alt = `Seite ${o + 1}`; img.draggable = false; img.className = "pimg";
      img.addEventListener("error", () => img.remove(), { once: true });
      p.img = img; el.prepend(img); renderPage(o);
    } else if (!on && p.img) { p.img.remove(); p.img = null; }
  };
  function layout() {
    w = Math.max(200, Math.min(pageW(), scroller.clientWidth - 24 || pageW()));
    io?.disconnect();
    io = new IntersectionObserver(l => { for (const x of l) load(x.target as HTMLElement, x.isIntersecting); }, { root: scroller, rootMargin: "150% 0px" });
    for (const p of P) { p.img?.remove(); p.img = null; renderPage(p.orig); io.observe(p.el); }
  }
  function renderPage(o: number) {
    const p = P[o], g = geoOf(o), [W, H] = dims(g);
    const bw = w, bh = Math.round(w * H / W), k = bw / W;
    p.k = k;
    p.el.style.width = bw + "px"; p.el.style.height = bh + "px"; p.el.style.setProperty("--k", String(k));
    if (p.img) placeImg(p.img, bw, bh, turnOf(o));
    p.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    p.svg.replaceChildren();
    if (!st) return;
    for (const a of st.annots) if (a.page === o) p.svg.append(drawAnnot(a, g));
    if (doc && p.formRot !== g.rot + 1000) buildForms(o);
  }
  function renderAll() {
    if (!st) return;
    const want = st.slots.map(s => P[s.orig].el);
    if (want.some((e, i) => col.children[i] !== e) || col.children.length !== want.length) col.replaceChildren(...want);
    for (const s of st.slots) renderPage(s.orig);
    syncForms();
    if (panelOpen) renderPanel();
    renderBar();
  }

  /* ---------- drawing the annotations over the native image ---------- */
  function bbox(a: Annot, g: Geo): { x: number; y: number; w: number; h: number } {
    switch (a.kind) {
      case "highlight": case "text": case "stamp": return rectToView(g, a.rect);
      case "note": return rectToView(g, [a.x, a.y - NOTE, a.x + NOTE, a.y]);
      case "ink": {
        const v = a.pts.flat().map(p => toView(g, p[0], p[1]));
        const x0 = Math.min(...v.map(p => p[0])), y0 = Math.min(...v.map(p => p[1])), x1 = Math.max(...v.map(p => p[0])), y1 = Math.max(...v.map(p => p[1]));
        return { x: x0 - a.width, y: y0 - a.width, w: x1 - x0 + 2 * a.width, h: y1 - y0 + 2 * a.width };
      }
    }
  }
  function drawAnnot(a: Annot, g: Geo): SVGElement {
    const grp = sv("g", { "data-id": a.id, class: "pa" });
    const bb = bbox(a, g);
    switch (a.kind) {
      case "highlight": grp.append(sv("rect", { x: bb.x, y: bb.y, width: bb.w, height: bb.h, fill: rgb(a.color), style: "mix-blend-mode:multiply" })); break;
      case "note":
        grp.append(sv("rect", { x: bb.x + 1, y: bb.y + 1, width: NOTE - 2, height: NOTE - 2, fill: "#ffd933", stroke: "#735900", "stroke-width": 1 }),
          sv("path", { d: `M${bb.x + 4} ${bb.y + 5}h10M${bb.x + 4} ${bb.y + 8.5}h10M${bb.x + 4} ${bb.y + 12}h6`, stroke: "#735900", fill: "none" }),
          sv("title", {}, a.text));
        break;
      case "ink": {
        const d = a.pts.map(path => path.map((p, i) => { const [u, v] = toView(g, p[0], p[1]); return `${i ? "L" : "M"}${u.toFixed(2)} ${v.toFixed(2)}${path.length === 1 ? `l.01 0` : ""}`; }).join("")).join("");
        grp.append(sv("path", { d, fill: "none", stroke: rgb(a.color), "stroke-width": a.width, "stroke-linecap": "round", "stroke-linejoin": "round" }),
          sv("path", { d, fill: "none", stroke: "transparent", "stroke-width": Math.max(a.width, 10), class: "hit" }));
        break;
      }
      case "text": {
        const [u, v] = toView(g, a.rect[0], a.rect[3]);
        const t = sv("g", { transform: `translate(${u} ${v}) rotate(${g.rot})` });
        t.append(sv("rect", { x: 0, y: 0, width: a.rect[2] - a.rect[0], height: a.rect[3] - a.rect[1], fill: "transparent" }));
        a.text.split("\n").forEach((l, i) => t.append(sv("text", { x: 2, y: 2 + a.size * (i + 1) - a.size * 0.2, "font-size": a.size, "font-family": "Helvetica, Arial, sans-serif", fill: rgb(a.color), "xml:space": "preserve" }, l)));
        grp.append(t);
        break;
      }
      case "stamp": {
        const [u, v] = toView(g, a.rect[0], a.rect[3]);
        grp.append(sv("g", { transform: `translate(${u} ${v}) rotate(${g.rot})` }, sv("image", { href: a.img.url ?? "", x: 0, y: 0, width: a.rect[2] - a.rect[0], height: a.rect[3] - a.rect[1], preserveAspectRatio: "none" })));
        break;
      }
    }
    if (a.id === selected) grp.append(sv("rect", { x: bb.x - 2, y: bb.y - 2, width: bb.w + 4, height: bb.h + 4, fill: "none", stroke: "#2a7fff", "stroke-width": 1.2, "stroke-dasharray": "4 3", "pointer-events": "none" }));
    return grp;
  }

  /* ---------- ops ---------- */
  const put = (op: Op) => { log.push(op); };
  function addAnnot(a: Annot) {
    selected = a.id;
    put({ label: "Hinzufügen", do() { st!.annots.push(a); }, undo() { st!.annots = st!.annots.filter(x => x !== a); if (selected === a.id) selected = 0; } });
  }
  function removeAnnot(a: Annot) {
    const at = st!.annots.indexOf(a);
    put({ label: "Entfernen", do() { st!.annots = st!.annots.filter(x => x !== a); selected = 0; }, undo() { st!.annots.splice(at, 0, a); selected = a.id; } });
  }
  function setField(name: string, value: string) {
    const prev = st!.fields.get(name);
    const op: Op & { name: string; value: string } = {
      label: "Formular", name, value,
      do() { st!.fields.set(name, op.value); },
      undo() { if (prev === undefined) st!.fields.delete(name); else st!.fields.set(name, prev); },
      merge(next) { const n = next as typeof op; if (n.name !== name) return false; op.value = n.value; return true; },
    };
    put(op);
  }
  function turnPage(s: PageSlot) { put({ label: "Seite drehen", do() { s.turn = (s.turn + 90) % 360; }, undo() { s.turn = (s.turn + 270) % 360; } }); }
  function deletePage(s: PageSlot) {
    if (st!.slots.length < 2) { ctx.status("Die letzte Seite bleibt.", true); return; }
    const at = st!.slots.indexOf(s);
    put({ label: "Seite löschen", do() { st!.slots.splice(st!.slots.indexOf(s), 1); chosen.delete(s.orig); }, undo() { st!.slots.splice(at, 0, s); } });
  }
  function movePage(from: number, to: number) {
    if (from === to || to < 0 || to >= st!.slots.length) return;
    const s = st!.slots[from];
    put({ label: "Seite verschieben", do() { st!.slots.splice(st!.slots.indexOf(s), 1); st!.slots.splice(to, 0, s); }, undo() { st!.slots.splice(st!.slots.indexOf(s), 1); st!.slots.splice(from, 0, s); } });
  }

  /* ---------- form fields as inputs over the page ---------- */
  const inputs: { f: PdfField; el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; on?: string }[] = [];
  const cur = (f: PdfField) => st!.fields.get(f.name) ?? (f.type === "check" ? (f.value && f.value !== "Off" ? "on" : "off") : f.value);
  function buildForms(o: number) {
    const p = P[o], g = geoOf(o), [W, H] = dims(g);
    p.formRot = g.rot + 1000;
    for (let i = inputs.length - 1; i >= 0; i--) if (inputs[i].el.dataset.pg === String(o)) inputs.splice(i, 1);
    p.forms.replaceChildren();
    for (const f of doc!.fields()) {
      f.widgets.forEach((wg, wi) => {
        if (wg.page !== o) return;
        const r = rectToView(g, wg.rect);
        const fs = Math.max(6, Math.min(14, (parseFloat(/([\d.]+)\s+Tf/.exec(f.da)?.[1] ?? "0") || Math.min(12, r.h * 0.7))));
        const pos = `left:${r.x / W * 100}%;top:${r.y / H * 100}%;width:${r.w / W * 100}%;height:${r.h / H * 100}%;font-size:calc(${fs}px * var(--k))`;
        let el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        if (f.type === "text") {
          el = h(f.multiline ? "textarea" : "input", { class: "pfield", style: pos, "aria-label": f.name, spellcheck: "false", maxlength: f.maxLen || undefined, type: f.multiline ? undefined : "text" }) as HTMLInputElement;
          el.addEventListener("input", () => setField(f.name, el.value));
        } else if (f.type === "choice") {
          const sel = h("select", { class: "pfield", style: pos, "aria-label": f.name }) as HTMLSelectElement;
          for (const op of f.options) sel.append(h("option", { value: op.value }, op.label));
          sel.addEventListener("change", () => setField(f.name, sel.value));
          el = sel;
        } else if (f.type === "check" || f.type === "radio") {
          el = h("input", { class: "pfield pbox", style: pos, type: f.type === "check" ? "checkbox" : "radio", "aria-label": f.name }) as HTMLInputElement;
          el.addEventListener("change", () => {
            const c = (el as HTMLInputElement).checked;
            setField(f.name, f.type === "check" ? (c ? "on" : "off") : (c ? wg.on ?? String(wi) : ""));
          });
        } else return;
        el.dataset.pg = String(o);
        p.forms.append(el);
        inputs.push({ f, el, on: wg.on ?? String(wi) });
      });
    }
    syncForms();
  }
  function syncForms() {
    for (const { f, el, on } of inputs) {
      const v = cur(f);
      if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) el.checked = f.type === "check" ? v === "on" : v === on;
      else if (el.value !== v && document.activeElement !== el) el.value = v;
    }
  }

  /* ---------- tools ---------- */
  const TOOLS: [Tool, string, string][] = [["select", "zeiger", "Auswählen"], ["hl", "marker", "Markieren"], ["note", "notiz", "Notiz"], ["ink", "zeichnen", "Zeichnen"], ["text", "text", "Text"], ["sig", "unterschrift", "Unterschrift"]];
  // Changing the active tool must keep the focused button in the document.
  const toolButtons = TOOLS.map(([t, name, label]) => iconBtn(name, label, () => setTool(t), "ptool"));
  const pagesButton = iconBtn("seiten", "Seiten", togglePanel, "ptool");
  const redrawSignature = iconBtn("stift", "Unterschrift neu zeichnen", () => { void newSignature(); });
  bar.append(...toolButtons, h("span", { class: "psep" }), pagesButton, redrawSignature);
  function renderBar() {
    const locked = !!doc?.encrypted;
    toolButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(!locked && tool === TOOLS[i][0])));
    pagesButton.setAttribute("aria-pressed", String(panelOpen));
    redrawSignature.hidden = locked || tool !== "sig" || !localStorage.getItem(SIG_KEY);
    root.className = `pdfview tool-${tool}`;
  }
  function setTool(t: Tool) {
    if (doc?.encrypted) { ctx.status(ENCRYPTED, true); return; }
    field?.close(); field = null;
    if (t === "sig") { void useSignature(); return; }
    tool = t; if (t !== "select") selected = 0;
    renderAll();
  }
  function togglePanel() {
    if (doc?.encrypted) { ctx.status(ENCRYPTED, true); return; }
    panelOpen = !panelOpen; panel.hidden = !panelOpen;
    renderAll(); layoutSoon();
  }
  const layoutSoon = debounce(() => { if (pages.length && Math.abs(Math.min(pageW(), scroller.clientWidth - 24) - w) > 2) layout(); }, 60);

  /* ----- signature ----- */
  let sig: Raster | null = null;
  async function loadSig(): Promise<Raster | null> {
    if (sig) return sig;
    const url = localStorage.getItem(SIG_KEY);
    if (!url) return null;
    try {
      const b = Uint8Array.from(atob(url.split(",")[1]), c => c.charCodeAt(0));
      sig = await decodePng(b); sig.url = url;
      return sig;
    } catch { localStorage.removeItem(SIG_KEY); return null; }
  }
  async function useSignature() {
    if (!(await loadSig())) { if (!(await newSignature())) return; }
    tool = "sig"; selected = 0; renderAll();
  }
  async function newSignature(): Promise<boolean> {
    const url = await signaturePad(root);
    if (!url) return false;
    localStorage.setItem(SIG_KEY, url); sig = null;
    if (!(await loadSig())) return false;
    tool = "sig"; renderAll();
    return true;
  }

  /* ----- pointer ----- */
  type Drag = { pg: Pg; g: Geo; W: number; u0: number; v0: number; u: number; v: number; pts: [number, number][]; prev: SVGElement | null };
  let drag: Drag | null = null;
  const where = (pg: Pg, e: PointerEvent): [number, number] => {
    const r = pg.el.getBoundingClientRect(), s = r.width / dims(geoOf(pg.orig))[0];
    return [(e.clientX - r.left) / s, (e.clientY - r.top) / s];
  };
  col.addEventListener("pointerdown", e => {
    if (!st || e.button > 0) return;
    const t = e.target as Element;
    if (t.closest(".efield")) return;
    const pgEl = t.closest(".pg") as HTMLElement | null;
    if (tool === "select") {
      const id = +(t.closest("[data-id]")?.getAttribute("data-id") ?? 0);
      if (id !== selected) { selected = id; renderAll(); }
      return;
    }
    if (!pgEl) return;
    const pg = P[+pgEl.dataset.p!], g = geoOf(pg.orig), [u, v] = where(pg, e);
    if (field) { field.close(); field = null; }
    drag = { pg, g, W: dims(g)[0], u0: u, v0: v, u, v, pts: [[u, v]], prev: null };
    pgEl.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  col.addEventListener("pointermove", e => {
    const d = drag; if (!d) return;
    [d.u, d.v] = where(d.pg, e);
    d.prev?.remove(); d.prev = null;
    if (tool === "hl") d.prev = sv("rect", { x: Math.min(d.u0, d.u), y: Math.min(d.v0, d.v), width: Math.abs(d.u - d.u0), height: Math.abs(d.v - d.v0), fill: rgb(YELLOW), opacity: 0.5 });
    else if (tool === "ink") {
      const last = d.pts[d.pts.length - 1];
      if (Math.hypot(d.u - last[0], d.v - last[1]) > 1.5) d.pts.push([d.u, d.v]);
      d.prev = sv("path", { d: d.pts.map((p, i) => `${i ? "L" : "M"}${p[0]} ${p[1]}`).join(""), fill: "none", stroke: rgb(INK), "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" });
    } else if (tool === "sig" && sig) {
      const r = sigRect(d); d.prev = sv("rect", { x: r.x, y: r.y, width: r.w, height: r.h, fill: "none", stroke: "#2a7fff", "stroke-dasharray": "4 3" });
    }
    if (d.prev) d.pg.svg.append(d.prev);
  });
  /** The box a signature drag makes on the displayed page: the picture's proportions, wide as the drag, 150 pt when it was a click. */
  function sigRect(d: Drag) {
    const wpt = Math.abs(d.u - d.u0) > 6 ? Math.abs(d.u - d.u0) : 150, hpt = wpt * sig!.h / sig!.w;
    const x = d.u < d.u0 && Math.abs(d.u - d.u0) > 6 ? d.u0 - wpt : d.u0;
    return { x, y: d.v0, w: wpt, h: hpt };
  }
  const endDrag = (e: PointerEvent, cancel = false) => {
    const d = drag; if (!d) return;
    drag = null; d.prev?.remove();
    if (cancel) return;
    [d.u, d.v] = where(d.pg, e);
    const o = d.pg.orig, g = d.g;
    if (tool === "hl") {
      if (Math.abs(d.u - d.u0) > 3 && Math.abs(d.v - d.v0) > 3) addAnnot({ id: nextId++, page: o, kind: "highlight", rect: rectFromView(g, d.u0, d.v0, d.u, d.v), color: YELLOW });
    } else if (tool === "ink") {
      addAnnot({ id: nextId++, page: o, kind: "ink", pts: [d.pts.map(p => fromView(g, p[0], p[1]))], color: INK, width: 2 });
    } else if (tool === "note") {
      const [x, y] = fromView(g, d.u0, d.v0);
      askText(d.pg, d.u0, d.v0, false, t => addAnnot({ id: nextId++, page: o, kind: "note", x, y, text: t }));
    } else if (tool === "text") {
      askText(d.pg, d.u0, d.v0, true, t => {
        const size = 12, tb = textBox(t, size);
        let x0: number, y1: number;
        if (g.rot === 0) [x0, y1] = fromView(g, d.u0, d.v0);
        else { const c = fromView(g, d.u0, d.v0); x0 = c[0] - tb.w / 2; y1 = c[1] + tb.h / 2; }
        addAnnot({ id: nextId++, page: o, kind: "text", rect: [x0, y1 - tb.h, x0 + tb.w, y1], text: t, size, color: BLACK });
      });
    } else if (tool === "sig" && sig) {
      const r = sigRect(d);
      addAnnot({ id: nextId++, page: o, kind: "stamp", rect: rectFromView(g, r.x, r.y, r.x + r.w, r.y + r.h), img: sig });
    }
  };
  col.addEventListener("pointerup", e => endDrag(e));
  col.addEventListener("pointercancel", e => endDrag(e, true));

  /** The shared text field over the page, in the page's own scale. */
  function askText(pg: Pg, u: number, v: number, multi: boolean, done: (t: string) => void) {
    const k = pg.k, size = 12 * k;
    field = openField({
      host: pg.el, rect: { x: u * k, y: v * k, w: multi ? 140 : 160, h: size * 1.4 }, value: "", multiline: multi,
      font: `${size}px Helvetica, Arial, sans-serif`,
      onCommit(t) { field = null; if (t.trim()) done(t.replace(/\s+$/, "")); },
      onCancel() { field = null; },
    });
  }

  /* ---------- the Seiten panel ---------- */
  function renderPanel() {
    if (!st) return;
    const n = chosen.size;
    const head = h("div", { class: "pphead" },
      h("strong", null, "Seiten"),
      iconBtn("herausloesen", "Seiten herauslösen", () => { void extract(); }, "", { disabled: n === 0 }, n ? String(n) : ""));
    const list = h("ol", { class: "plist" });
    st.slots.forEach((s, i) => {
      const g = geoOf(s.orig), [W, H] = dims(g), bw = 112, bh = Math.round(bw * H / W);
      let img = thumbs.get(s.orig);
      if (!img) { img = h("img", { class: "pimg", alt: "", loading: "lazy", draggable: false, src: pdfPageUrl(item.i, s.orig, 112 * dpr()) }); thumbs.set(s.orig, img); }
      placeImg(img, bw, bh, s.turn);
      const box = h("div", { class: "pthumbbox", style: `width:${bw}px;height:${bh}px` }, img);
      const b = (label: string, title: string, on: () => void, dis = false) => h("button", { type: "button", class: "btn pmini", title, "aria-label": title, disabled: dis, onclick: on }, label);
      const li = h("li", { class: "pthumb", draggable: "true", "data-i": i },
        box,
        h("div", { class: "pcap" },
          h("label", null, h("input", { type: "checkbox", checked: chosen.has(s.orig), onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) chosen.add(s.orig); else chosen.delete(s.orig); renderPanel(); } }), ` ${i + 1}`),
          b("←", "Nach vorn", () => movePage(i, i - 1), i === 0), b("→", "Nach hinten", () => movePage(i, i + 1), i === st!.slots.length - 1),
          b("↻", "Drehen", () => turnPage(s)), b("✕", "Löschen", () => deletePage(s))));
      li.addEventListener("dragstart", e => { e.dataTransfer?.setData("text/plain", String(i)); });
      li.addEventListener("dragover", e => e.preventDefault());
      li.addEventListener("drop", e => { e.preventDefault(); const f = Number(e.dataTransfer?.getData("text/plain")); if (Number.isFinite(f)) movePage(f, i); });
      list.append(li);
    });
    const top = panel.querySelector(".plist")?.scrollTop ?? 0;
    panel.replaceChildren(head, list);
    list.scrollTop = top;
  }
  async function extract() {
    if (!doc || !st || !chosen.size) return;
    try {
      let src = doc;
      if (hasChanges(doc, st)) src = await PdfDoc.open((await buildUpdate(doc, st)).serialize()); // what is on screen, not what is on disk
      const pos = st.slots.map((s, i) => (chosen.has(s.orig) ? i : -1)).filter(i => i >= 0);
      const bytes = buildCopy([{ doc: src, pages: pos }]);
      const stem = item.name.replace(/\.pdf$/i, "");
      ctx.status("…");
      const r = await writeFile(item, bytes, { copy: `${stem} Seiten ${pagesLabel(pos.map(i => i + 1))}.pdf` });
      ctx.status(r.ok ? `Gesichert als ${r.name ?? "Kopie"}.` : r.message ?? "Das ließ sich nicht schreiben.", true);
      if (r.ok) ctx.rowChanged?.();
    } catch (e) { ctx.status(e instanceof Error && e.message === ENCRYPTED ? ENCRYPTED : "Das ließ sich nicht schreiben.", true); }
  }

  /* ---------- opening ---------- */
  const ready = pdfInfo(item.i).then(p => {
    if (destroyed) return;
    pages = p;
    if (!pages.length) throw new Error("empty");
    pages.forEach((_, i) => {
      const svg = document.createElementNS(NS, "svg") as SVGSVGElement;
      svg.setAttribute("class", "pov");
      const forms = h("div", { class: "pform" });
      forms.addEventListener("keydown", e => { if (!e.metaKey && !e.ctrlKey && e.key !== "Escape") e.stopPropagation(); });
      const el = h("div", { class: "pg", "data-p": i }, svg, forms);
      P.push({ orig: i, el, img: null, svg, forms, formRot: -1, k: 1 });
      col.append(el);
    });
    layout();
    if (k0?.panel) { panelOpen = true; panel.hidden = false; layoutSoon(); }
    if (typeof k0?.top === "number") scroller.scrollTop = k0.top;
    void openDoc();
    return new Promise<void>(res => {
      const t = setTimeout(res, 3000); // a slow first page must not hold the timing for ever
      const poll = () => { const im = P[0].img; if (im?.complete) { clearTimeout(t); res(); } else if (!destroyed) setTimeout(poll, 10); else res(); };
      poll();
    });
  }).catch(() => { if (!destroyed) root.replaceChildren(errorBox()); });

  /** Parse after the first screen; the editor and the tool bar appear when the file is understood. */
  async function openDoc() {
    try {
      if (item.size > EDIT_MAX || ctx.row.ro) return;
      const d = await PdfDoc.open(await readWhole(item));
      if (destroyed) return;
      doc = d;
      if (d.pages().length !== pages.length) { doc = null; return; } // the native renderer sees other pages: stay read only
      bar.hidden = false;
      if (d.encrypted) { renderBar(); return; }
      st = newState(d);
      log.onChange(() => { renderAll(); ctx.changed(); });
      view.editor = { log, save: saveBytes(async () => (await buildUpdate(d, st!)).serialize()) };
      renderAll(); ctx.changed();
      // the first native page may be sized differently from the parsed one: lay out again
      layout();
    } catch { /* not parseable: it stays a viewer */ }
  }

  const onResize = debounce(() => { if (pages.length && Math.abs(Math.min(pageW(), scroller.clientWidth - 24) - w) > 2) layout(); }, 150);
  addEventListener("resize", onResize);
  swipe(root, ctx.step, () => tool === "select" && !field);

  const view: View = {
    el: root, ready, focus: () => root.focus({ preventScroll: true }),
    keep: () => ({ top: scroller.scrollTop, panel: panelOpen }),
    key(cmd: Cmd) {
      // the shell scrolls ".pdfview" for the arrow keys, but here the page column is the scroller
      if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
      if (cmd === "up" || cmd === "down") { scroller.scrollBy(0, cmd === "up" ? -60 : 60); return true; }
      if (cmd === "delete" && st && selected) { const a = st.annots.find(x => x.id === selected); if (a) { removeAnnot(a); return true; } }
      if (cmd === "escape" && st) { if (tool !== "select") { tool = "select"; renderAll(); return true; } if (selected) { selected = 0; renderAll(); return true; } }
      return false;
    },
    destroy() { destroyed = true; field?.close(); io?.disconnect(); removeEventListener("resize", onResize); },
  };
  return view;
}

/** A small pad to draw the signature on; the PNG (transparent, cropped to the ink) as a data URL, or null. */
function signaturePad(host: HTMLElement): Promise<string | null> {
  return new Promise(res => {
    const W = 360, Hh = 140, ratio = dpr();
    const cv = h("canvas", { class: "sigcv", width: W * ratio, height: Hh * ratio, style: `width:${W}px;height:${Hh}px` }) as HTMLCanvasElement;
    const c = cv.getContext("2d")!;
    c.scale(ratio, ratio); c.lineWidth = 2.4; c.lineCap = "round"; c.lineJoin = "round"; c.strokeStyle = "#16224f";
    let down = false, any = false, lx = 0, ly = 0;
    const pos = (e: PointerEvent): [number, number] => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener("pointerdown", e => { down = true; any = true; [lx, ly] = pos(e); c.beginPath(); c.moveTo(lx, ly); c.lineTo(lx + 0.01, ly); c.stroke(); cv.setPointerCapture(e.pointerId); e.preventDefault(); });
    cv.addEventListener("pointermove", e => { if (!down) return; const [x, y] = pos(e); c.beginPath(); c.moveTo(lx, ly); c.lineTo(x, y); c.stroke(); lx = x; ly = y; });
    const up = () => { down = false; };
    cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
    const close = (v: string | null) => { box.remove(); res(v); };
    const done = () => {
      if (!any) { close(null); return; }
      const px = c.getImageData(0, 0, cv.width, cv.height).data;
      let x0 = cv.width, y0 = cv.height, x1 = 0, y1 = 0;
      for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) if (px[(y * cv.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < x0) { close(null); return; }
      const pad = 4 * ratio; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(cv.width - 1, x1 + pad); y1 = Math.min(cv.height - 1, y1 + pad);
      const out = document.createElement("canvas"); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
      out.getContext("2d")!.drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
      close(out.toDataURL("image/png"));
    };
    const box = h("div", { class: "sigpad", role: "dialog", "aria-label": "Unterschrift" },
      h("div", { class: "sigcard" },
        h("p", { class: "lead" }, "Unterschreibe hier"),
        cv,
        h("div", { class: "sigrow" },
          h("button", { type: "button", class: "btn", onclick: () => { c.clearRect(0, 0, W, Hh); any = false; } }, "Löschen"),
          h("button", { type: "button", class: "btn", onclick: () => close(null) }, "Abbrechen"),
          h("button", { type: "button", class: "btn primary", onclick: done }, "Fertig"))));
    host.append(box);
  });
}
