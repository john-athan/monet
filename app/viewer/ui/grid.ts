// Sheets and csv: one canvas that draws only the visible cells. A scroll container with a spacer gives the browser's
// own scrolling (wheel, trackpad, touch momentum); the canvas sticks to the corner and is redrawn on every scroll.
import type { Cell, CellStyle, Sheet } from "../types";
import { firstLine, Axis, colName, hit, reveal, scrollScale, visible, MAXPX, type Layout } from "./gridmath";
import { h, errorBox } from "./dom";
import { findBar } from "./find";
import { tokens } from "./look";
import type { Entry } from "./entries";
import type { Ctx, View } from "./view";
import type { Cmd } from "./keys";
import { parseCsv } from "../../server/docsniff";
import type { Grid } from "../read/grid";
import { EditLog } from "../edit/log";
import { saveBytes } from "../edit/editor";
import { openField, type Field, type FieldEnd } from "../edit/field";
import { Book, K as KEY, type BookSheet, type EditSheet, type Slot } from "../edit/sheetmodel";
import { openBook, saveXlsx } from "../edit/xlsx";
import { csvFormatOf, openCsvBook, saveCsv, type CsvFormat } from "../edit/csv";
import { replay, MAX_COL, MAX_ROW } from "../edit/refs";
import { fileBytes } from "./bridge";

const HEAD_H = 24, PAD = 6, FS = 13;

function lum(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

export function gridView(e: Entry, tabs: boolean, ctx?: Ctx): View {
  const scroller = h("div", { class: "scroller", tabindex: 0, role: "region", "aria-label": "Tabelle" });
  const sizer = h("div", { class: "sizer" });
  const canvas = h("canvas", { class: "gridcanvas" });
  sizer.append(canvas);
  scroller.append(sizer);
  const wrap = h("div", { class: "gridwrap" }, scroller);
  const tabBar = h("div", { class: "tabs", role: "group", "aria-label": "Tabellenblätter", hidden: !tabs });
  const root = h("div", { class: "sheetview" }, wrap, tabBar);
  const g = canvas.getContext("2d")!;

  const rows = new Axis(), cols = new Axis();
  let sheet: Sheet | null = null, vscale = 1;
  let pal = tokens("ground", "surface", "surface-2", "surface-3", "ink", "muted", "rule", "water", "sun", "font-body");
  let dark = false;
  const L: Layout = { headW: 40, headH: HEAD_H, fr: 0, fc: 0, frozenW: 0, frozenH: 0, sx: 0, sy: 0, cols, rows };
  let sel: { r: number; c: number } | null = null, anchor = { r: 0, c: 0 };
  let query = "";
  let mergeAnchor = new Map<number, { r0: number; c0: number; r1: number; c1: number }>();
  let covered = new Set<number>();
  let mergeCount = -1, mergeSheet: Sheet | null = null;
  let drew = false, destroyed = false;
  const K = 1 << 14;
  // editing (docs/viewer.md, "Editing"): the model sits over the reader's grid once the sheet is read to its end
  const log = new EditLog();
  let book: Book | null = null, model: EditSheet | null = null, curSlot: BookSheet | null = null, csvFmt: CsvFormat | null = null;
  let fld: Field | null = null, axesRev = -1;
  let armed = false;
  const editable = () => !!model && !!ctx;

  function lookChanged() {
    pal = tokens("ground", "surface", "surface-2", "surface-3", "ink", "muted", "rule", "water", "sun", "font-body");
    dark = document.documentElement.dataset.light === "nacht";
    draw();
  }
  addEventListener("monet-look", lookChanged);
  dark = document.documentElement.dataset.light === "nacht";

  /* ---------- extents ---------- */
  function sync() {
    const s = (model ?? e.data) as Sheet | null;
    if (!s) return;
    if (s !== sheet) { sheet = s; rows.reset(); cols.reset(); sel = null; mergeSheet = null; scroller.scrollTo(0, 0); }
    if (model && axesRev !== model.rev) { axesRev = model.rev; rows.reset(); cols.reset(); mergeSheet = null; }
    rows.extend(s.rows, r => s.rowHeight(r));
    if (cols.n !== s.cols) { cols.reset(); cols.extend(s.cols, c => s.colWidth(c)); }
    if (mergeSheet !== s || mergeCount !== s.merges.length) {
      mergeSheet = s; mergeCount = s.merges.length; mergeAnchor = new Map(); covered = new Set();
      let budget = 2_000_000;
      for (const m of s.merges) {
        mergeAnchor.set(m.r0 * K + m.c0, m);
        const area = (m.r1 - m.r0 + 1) * (m.c1 - m.c0 + 1);
        if (area > budget) continue;
        budget -= area;
        for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) covered.add(r * K + c);
      }
    }
    L.headW = Math.max(36, 14 + String(Math.max(rows.n, 1)).length * 8);
    L.fr = Math.min(s.frozen.rows, rows.n); L.fc = Math.min(s.frozen.cols, cols.n);
    L.frozenW = cols.start(L.fc); L.frozenH = rows.start(L.fr);
    const W = L.headW + cols.total + 1, H = L.headH + rows.total + 1;
    vscale = scrollScale(H, scroller.clientHeight);
    sizer.style.width = W + "px";
    sizer.style.height = Math.min(H, MAXPX) + "px";
  }

  /* ---------- drawing ---------- */
  let lastFont = "";
  const font = (st?: CellStyle) => {
    const f = `${st?.italic ? "italic " : ""}${st?.bold ? "600 " : ""}${FS}px ${pal["font-body"]}`;
    if (f !== lastFont) { g.font = f; lastFont = f; }
  };
  const inSel = (r: number, c: number) => {
    if (!sel) return false;
    return r >= Math.min(sel.r, anchor.r) && r <= Math.max(sel.r, anchor.r) && c >= Math.min(sel.c, anchor.c) && c <= Math.max(sel.c, anchor.c);
  };
  const empty = (r: number, c: number) => { const x = sheet!.cell(r, c); return !x || x.v === ""; };

  function textColor(st: CellStyle | undefined): string {
    let col = st?.color;
    if (col && !st?.fill && dark && lum(col) < 0.35) col = undefined; // black text on a dark ground
    if (!col && st?.fill) return lum(st.fill) > 0.55 ? "#22252B" : "#F6F6F2";
    return col ?? pal.ink;
  }

  function drawText(cell: Cell, st: CellStyle | undefined, x: number, y: number, w: number, hh: number, extra: number) {
    const v = cell.v;
    if (v === "") return;
    font(st);
    g.fillStyle = textColor(st);
    const align = st?.align ?? (cell.n !== undefined ? "right" : "left");
    // one line that fits is drawn like any other cell, unclipped: a low row would cut the tails off its letters
    if (st?.wrap && (v.includes("\n") || g.measureText(v).width > w - PAD * 2)) {
      g.save(); g.beginPath(); g.rect(x, y, w - 1, hh - 1); g.clip();
      const lines: string[] = [];
      for (const para of v.split("\n")) {
        let line = "";
        for (const word of para.split(" ")) {
          const t = line ? line + " " + word : word;
          if (line && g.measureText(t).width > w - PAD * 2) { lines.push(line); line = word; } else line = t;
        }
        lines.push(line);
      }
      const lh = FS + 3, first = y + firstLine(hh, lines.length, lh);
      g.textBaseline = "middle"; g.textAlign = align === "center" ? "center" : align === "right" ? "right" : "left";
      const tx = align === "center" ? x + w / 2 : align === "right" ? x + w - PAD : x + PAD;
      lines.slice(0, Math.max(1, Math.floor(hh / lh))).forEach((ln, i) => g.fillText(ln, tx, first + i * lh));
      g.restore();
      return;
    }
    const line = v.length > 400 ? v.slice(0, 400) : v;
    const tw = line.length * 6.5 < w - PAD * 2 - 4 ? 0 : g.measureText(line).width; // 0: surely fits
    const fits = tw === 0 || tw <= w - PAD * 2;
    const ww = !fits && align === "left" ? w + extra : w;
    g.textBaseline = "middle"; g.textAlign = align === "center" ? "center" : align === "right" ? "right" : "left";
    const tx = align === "center" ? x + w / 2 : align === "right" ? x + w - PAD : x + PAD;
    const cy = y + hh / 2 + 0.5;
    if (fits) g.fillText(line, tx, cy);
    else { g.save(); g.beginPath(); g.rect(x, y, ww - 1, hh - 1); g.clip(); g.fillText(line, tx, cy); g.restore(); }
    if (st?.underline || st?.strike) {
      const wd = Math.min(tw || g.measureText(line).width, w - PAD * 2);
      const x0 = align === "right" ? tx - wd : align === "center" ? tx - wd / 2 : tx;
      g.fillRect(x0, st.strike ? cy : cy + FS / 2 + 1, wd, 1);
    }
  }

  function box(cell: Cell | null, r: number, c: number, x: number, y: number, w: number, hh: number, right: number) {
    if (w < 2 || hh < 2) return; // hidden: a row or column of no size has nothing to show
    const st = cell?.s !== undefined ? sheet!.styles[cell.s] : undefined;
    if (st?.fill) { g.fillStyle = st.fill; g.fillRect(x, y, w - 1, hh - 1); }
    if (cell && query && cell.v.toLowerCase().includes(query)) { g.fillStyle = pal.sun; g.globalAlpha = 0.35; g.fillRect(x, y, w - 1, hh - 1); g.globalAlpha = 1; }
    if (!cell || cell.v === "") return;
    // text may run over empty cells to its right, as in Excel
    let extra = 0;
    if ((st?.align ?? (cell.n !== undefined ? "right" : "left")) === "left" && !st?.wrap && cell.v.length * 6.5 > w - PAD * 2) {
      for (let k = c + 1; k < Math.min(cols.n, c + 24) && x + w + extra < right && empty(r, k) && !covered.has(r * K + k); k++) extra += cols.size(k);
    }
    drawText(cell, st, x, y, w, hh, extra);
  }

  function region(r0: number, r1: number, c0: number, c1: number, ox: number, oy: number, cx: number, cy: number, cw: number, ch: number) {
    if (r1 <= r0 || c1 <= c0 || cw <= 0 || ch <= 0) return;
    g.save(); g.beginPath(); g.rect(cx, cy, cw, ch); g.clip();
    const X = (c: number) => L.headW + cols.start(c) - ox, Y = (r: number) => L.headH + rows.start(r) - oy;
    const right = cx + cw;
    g.fillStyle = pal.surface; g.fillRect(cx, cy, cw, ch);
    // grid lines
    g.fillStyle = pal.rule;
    for (let r = r0; r < r1; r++) g.fillRect(cx, Y(r + 1) - 1, cw, 1);
    for (let c = c0; c < c1; c++) g.fillRect(X(c + 1) - 1, cy, 1, ch);
    g.textBaseline = "middle";
    for (let r = r0; r < r1; r++) {
      const y = Y(r), hh = rows.size(r);
      for (let c = c0; c < c1; c++) {
        if (covered.has(r * K + c)) continue;
        box(sheet!.cell(r, c), r, c, X(c), y, cols.size(c), hh, right);
      }
    }
    // merged cells, drawn as one
    for (const m of sheet!.merges) {
      if (m.r1 < r0 || m.r0 >= r1 || m.c1 < c0 || m.c0 >= c1) continue;
      const x = X(m.c0), y = Y(m.r0), w = cols.start(m.c1 + 1) - cols.start(m.c0), hh = rows.start(m.r1 + 1) - rows.start(m.r0);
      if (w < 2 || hh < 2) continue;
      g.fillStyle = pal.surface; g.fillRect(x, y, w, hh);
      g.fillStyle = pal.rule; g.fillRect(x + w - 1, y, 1, hh); g.fillRect(x, y + hh - 1, w, 1);
      box(sheet!.cell(m.r0, m.c0), m.r0, m.c0, x, y, w, hh, x + w);
    }
    // selection
    if (sel) {
      const a = { r0: Math.min(sel.r, anchor.r), r1: Math.max(sel.r, anchor.r), c0: Math.min(sel.c, anchor.c), c1: Math.max(sel.c, anchor.c) };
      const x = X(a.c0), y = Y(a.r0), w = X(a.c1 + 1) - x, hh = Y(a.r1 + 1) - y;
      if (a.r0 !== a.r1 || a.c0 !== a.c1) { g.fillStyle = pal.water; g.globalAlpha = 0.14; g.fillRect(x, y, w, hh); g.globalAlpha = 1; }
      g.strokeStyle = pal.water; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, hh - 1);
      const mm = mergeAnchor.get(sel.r * K + sel.c), cw2 = (mm ? cols.start(mm.c1 + 1) : cols.start(sel.c + 1)) - cols.start(sel.c), ch2 = (mm ? rows.start(mm.r1 + 1) : rows.start(sel.r + 1)) - rows.start(sel.r);
      g.lineWidth = 2; g.strokeRect(X(sel.c) + 1, Y(sel.r) + 1, cw2 - 2, ch2 - 2);
    }
    g.restore(); lastFont = ""; // restore brings the font from before back as well
  }

  function heads(r0: number, r1: number, c0: number, c1: number, ox: number, oy: number, vw: number, vh: number) {
    g.font = `11px ${pal["font-body"]}`; lastFont = ""; g.textBaseline = "middle"; g.textAlign = "center";
    // column letters
    const sc0 = Math.min(sel?.c ?? -1, anchor.c), sc1 = Math.max(sel?.c ?? -1, anchor.c), sr0 = Math.min(sel?.r ?? -1, anchor.r), sr1 = Math.max(sel?.r ?? -1, anchor.r);
    const strip = (from: number, to: number, ox2: number, clipX: number, clipW: number) => {
      if (to <= from) return;
      g.save(); g.beginPath(); g.rect(clipX, 0, clipW, L.headH); g.clip();
      for (let c = from; c < to; c++) {
        const x = L.headW + cols.start(c) - ox2, w = cols.size(c), on = sel && c >= sc0 && c <= sc1;
        if (w < 2) continue;
        g.fillStyle = on ? pal["surface-3"] : pal["surface-2"]; g.fillRect(x, 0, w - 1, L.headH - 1);
        g.fillStyle = on ? pal.ink : pal.muted; g.fillText(colName(c), x + w / 2, L.headH / 2 + 0.5);
      }
      g.restore();
    };
    strip(0, L.fc, 0, L.headW, L.frozenW);
    strip(c0, c1, ox, L.headW + L.frozenW, vw - L.headW - L.frozenW);
    const side = (from: number, to: number, oy2: number, clipY: number, clipH: number) => {
      if (to <= from) return;
      g.save(); g.beginPath(); g.rect(0, clipY, L.headW, clipH); g.clip();
      for (let r = from; r < to; r++) {
        const y = L.headH + rows.start(r) - oy2, hh = rows.size(r), on = sel && r >= sr0 && r <= sr1;
        if (hh < 2) continue;
        g.fillStyle = on ? pal["surface-3"] : pal["surface-2"]; g.fillRect(0, y, L.headW - 1, hh - 1);
        g.fillStyle = on ? pal.ink : pal.muted; g.fillText(String(r + 1), L.headW / 2, y + hh / 2 + 0.5);
      }
      g.restore();
    };
    side(0, L.fr, 0, L.headH, L.frozenH);
    side(r0, r1, oy, L.headH + L.frozenH, vh - L.headH - L.frozenH);
    g.fillStyle = pal["surface-2"]; g.fillRect(0, 0, L.headW - 1, L.headH - 1);
    g.fillStyle = pal.rule; g.fillRect(L.headW - 1, 0, 1, vh); g.fillRect(0, L.headH - 1, vw, 1);
    g.textAlign = "left";
  }

  function draw() {
    if (destroyed || !sheet) return;
    const dpr = devicePixelRatio || 1, vw = scroller.clientWidth, vh = scroller.clientHeight;
    if (vw === 0 || vh === 0) return;
    if (canvas.width !== Math.round(vw * dpr) || canvas.height !== Math.round(vh * dpr)) {
      canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
      canvas.style.width = vw + "px"; canvas.style.height = vh + "px";
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    lastFont = "";
    L.sx = scroller.scrollLeft; L.sy = scroller.scrollTop * vscale;
    g.fillStyle = pal.surface; g.fillRect(0, 0, vw, vh);
    if (rows.n === 0 || cols.n === 0) { heads(0, 0, 0, 0, 0, 0, vw, vh); return; }
    // content pixels: what scrolls starts below the frozen part
    const rs = visible(rows, L.sy + L.frozenH, vh - L.headH - L.frozenH, L.fr), cs = visible(cols, L.sx + L.frozenW, vw - L.headW - L.frozenW, L.fc);
    const bx = L.headW + L.frozenW, by = L.headH + L.frozenH;
    region(rs[0], rs[1], cs[0], cs[1], L.sx, L.sy, bx, by, vw - bx, vh - by); // scrolled both ways
    region(0, L.fr, cs[0], cs[1], L.sx, 0, bx, L.headH, vw - bx, L.frozenH); // frozen rows
    region(rs[0], rs[1], 0, L.fc, 0, L.sy, L.headW, by, L.frozenW, vh - by); // frozen columns
    region(0, L.fr, 0, L.fc, 0, 0, L.headW, L.headH, L.frozenW, L.frozenH); // the corner
    heads(rs[0], rs[1], cs[0], cs[1], L.sx, L.sy, vw, vh);
    if (L.fc) { g.fillStyle = pal.muted; g.fillRect(bx - 1, L.headH, 1, vh - L.headH); }
    if (L.fr) { g.fillStyle = pal.muted; g.fillRect(L.headW, by - 1, vw - L.headW, 1); }
    placeField();
    if (!drew) { drew = true; firstDrawn(); }
  }

  /* ---------- progress, tabs ---------- */
  let lastPos = 0, tabsSig = "", suppressClick = false;
  let tabDrag: { slot: BookSheet; x0: number; moved: boolean } | null = null, tabLp: number | undefined;
  const tabButtons = () => [...tabBar.querySelectorAll<HTMLElement>(".tab[data-pos]")];
  function drawTabs() {
    tabBar.replaceChildren();
    if (!tabs) return;
    if (book) {
      tabsSig = tabsSignature();
      book.sheets.forEach((slot, pos) => { if (!slot.hidden) tabBar.append(tabButton(slot, pos)); });
      if (editable()) tabBar.append(h("button", { type: "button", class: "tab tabadd", title: "Neues Blatt", "aria-label": "Neues Blatt", onclick: () => addSheet(book!.sheets.length) }, "+"));
      return;
    }
    if (!e.wb) return;
    e.wb.sheets.forEach((s, i) => {
      if (s.hidden) return;
      tabBar.append(h("button", { type: "button", class: "tab", "aria-pressed": String(i === e.sheetIdx), onclick: async () => {
        if (i === e.sheetIdx) return;
        sel = null; await e.loadSheet(i); drawTabs(); scroller.focus();
      } }, s.name));
    });
  }
  const tabsSignature = () => book ? book.sheets.map(s => s.name + (s === curSlot ? "*" : "") + (s.hidden ? "h" : "")).join("\u0000") : "";
  function tabButton(slot: BookSheet, pos: number): HTMLElement {
    const b = h("button", { type: "button", class: "tab", "data-pos": String(pos), "aria-pressed": String(slot === curSlot) }, slot.name);
    b.addEventListener("click", () => { if (suppressClick) { suppressClick = false; return; } void switchTo(slot); scroller.focus({ preventScroll: true }); });
    b.addEventListener("contextmenu", ev => { if (!editable()) return; ev.preventDefault(); tabMenu(slot, ev.clientX, ev.clientY); });
    b.addEventListener("dblclick", () => renameInline(slot));
    b.addEventListener("pointerdown", ev => {
      if (!editable() || (ev.pointerType === "mouse" && ev.button !== 0)) return;
      tabDrag = { slot, x0: ev.clientX, moved: false };
      if (ev.pointerType !== "mouse") tabLp = window.setTimeout(() => { tabDrag = null; suppressClick = true; tabMenu(slot, ev.clientX, ev.clientY); }, 550);
    });
    return b;
  }
  function dropIndex(x: number): number {
    for (const b of tabButtons()) { const r = b.getBoundingClientRect(); if (x < r.left + r.width / 2) return +b.dataset.pos!; }
    return book!.sheets.length;
  }
  function onTabMove(ev: PointerEvent) {
    if (!tabDrag || ev.pointerType !== "mouse") return;
    if (!tabDrag.moved && Math.abs(ev.clientX - tabDrag.x0) < 6) return;
    tabDrag.moved = true;
    tabBar.classList.add("dragging");
    const to = dropIndex(ev.clientX);
    for (const b of tabButtons()) b.classList.toggle("dropbefore", +b.dataset.pos! === to);
    tabBar.classList.toggle("dropend", to >= book!.sheets.length);
  }
  function onTabUp(ev: PointerEvent) {
    clearTimeout(tabLp);
    const d = tabDrag; tabDrag = null;
    tabBar.classList.remove("dragging", "dropend");
    for (const b of tabButtons()) b.classList.remove("dropbefore");
    if (!d || !d.moved || !book) return;
    suppressClick = true;
    const from = book.sheets.indexOf(d.slot), at = dropIndex(ev.clientX), to = at > from ? at - 1 : at;
    if (to !== from) { commitField(); log.push(book.opMoveSheet(d.slot, to)); }
  }
  addEventListener("pointermove", onTabMove);
  addEventListener("pointerup", onTabUp);
  addEventListener("pointercancel", () => { clearTimeout(tabLp); tabDrag = null; });

  async function switchTo(slot: BookSheet): Promise<void> {
    if (!book || (slot === curSlot && model)) return;
    commitField();
    let m = slot.model;
    if (!m) {
      ctx?.status("Blatt wird gelesen …");
      try { m = book.attach(slot, (await e.wb!.load(slot.orig)) as Grid); } catch { ctx?.status("Dieses Blatt lässt sich nicht lesen.", true); return; }
      ctx?.status("");
    }
    if (destroyed) return;
    curSlot = slot; lastPos = book.sheets.indexOf(slot);
    model = m; query = "";
    sync(); draw(); drawTabs();
  }
  /** After any change: the tab list follows the book, and a sheet that is gone is replaced by its neighbour. */
  function reconcile() {
    if (!book) return;
    if (curSlot && !book.sheets.includes(curSlot)) {
      const vis = book.sheets.filter(s => !s.hidden);
      const next = book.sheets[Math.min(lastPos, book.sheets.length - 1)];
      void switchTo(next && !next.hidden ? next : vis[0]);
      return;
    }
    if (curSlot) lastPos = book.sheets.indexOf(curSlot);
    if (tabsSignature() !== tabsSig) drawTabs();
  }
  function addSheet(at: number) {
    if (!book || !editable()) return;
    commitField();
    log.push(book.opAddSheet(at));
    void switchTo(book.sheets[Math.min(at, book.sheets.length - 1)]);
  }
  function deleteSheet(slot: BookSheet) {
    if (!book) return;
    if (!slot.hidden && book.visibleCount <= 1) { ctx?.status("Das letzte sichtbare Blatt lässt sich nicht löschen.", true); return; }
    commitField();
    log.push(book.opDeleteSheet(slot));
    ctx?.status(`Blatt „${slot.name}“ gelöscht.`, true);
  }
  function moveSheet(slot: BookSheet, dir: -1 | 1) {
    if (!book) return;
    const pos = book.sheets.indexOf(slot);
    let q = pos + dir;
    while (q >= 0 && q < book.sheets.length && book.sheets[q].hidden) q += dir;
    if (q < 0 || q >= book.sheets.length) return;
    commitField();
    log.push(book.opMoveSheet(slot, q));
  }
  function renameInline(slot: BookSheet) {
    if (!book || !editable()) return;
    commitField();
    const btn = tabButtons().find(b => book!.sheets[+b.dataset.pos!] === slot);
    if (!btn) return;
    const inp = h("input", { type: "text", class: "tabedit", value: slot.name, "aria-label": "Blattname", spellcheck: "false", autocomplete: "off", "data-viewer": "1" }) as HTMLInputElement;
    btn.replaceChildren(inp);
    inp.focus(); inp.select();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      const name = inp.value.trim();
      if (ok && name !== slot.name) {
        const err = book!.nameError(name, slot);
        if (err) { ctx?.status(err, true); inp.focus(); return; }
        done = true; log.push(book!.opRenameSheet(slot, name));
      } else done = true;
      drawTabs(); scroller.focus({ preventScroll: true });
    };
    inp.addEventListener("keydown", ev => { ev.stopPropagation(); if (ev.key === "Enter") { ev.preventDefault(); finish(true); } else if (ev.key === "Escape") { ev.preventDefault(); finish(false); } });
    inp.addEventListener("blur", () => { if (!done) { const ok = !book!.nameError(inp.value.trim(), slot); finish(ok); if (!done) { done = true; drawTabs(); } } });
  }
  function tabMenu(slot: BookSheet, x: number, y: number) {
    if (!book) return;
    const pos = book.sheets.indexOf(slot), vis = book.sheets.map((s, i) => (s.hidden ? -1 : i)).filter(i => i >= 0);
    showMenu(x, y, [
      { label: "Neues Blatt", on: () => addSheet(pos + 1) },
      { label: "Umbenennen", on: () => renameInline(slot) },
      { label: "Löschen", disabled: !slot.hidden && book.visibleCount <= 1, on: () => deleteSheet(slot) },
      { label: "Nach links", disabled: vis[0] === pos, on: () => moveSheet(slot, -1) },
      { label: "Nach rechts", disabled: vis[vis.length - 1] === pos, on: () => moveSheet(slot, 1) },
    ]);
  }

  /* ---------- the little menu (headers and tabs) ---------- */
  let menuEl: HTMLElement | null = null;
  const menuAway = (ev: Event) => { if (menuEl && !menuEl.contains(ev.target as Node)) closeMenu(); };
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; removeEventListener("pointerdown", menuAway, true); } }
  function showMenu(x: number, y: number, items: { label: string; disabled?: boolean; on(): void }[]) {
    closeMenu();
    const el = h("div", { class: "sheetmenu", role: "menu" },
      ...items.map(it => h("button", { type: "button", role: "menuitem", disabled: it.disabled, onclick: () => { closeMenu(); it.on(); } }, it.label)));
    el.style.left = Math.max(4, Math.min(x, innerWidth - 230)) + "px";
    el.style.top = Math.max(4, Math.min(y, innerHeight - 40 * items.length - 12)) + "px";
    root.append(el); menuEl = el;
    addEventListener("pointerdown", menuAway, true);
    el.querySelector<HTMLElement>("button:not([disabled])")?.focus();
  }

  let firstDrawn!: () => void;
  const ready = new Promise<void>(res => (firstDrawn = res));
  let tabsFor: unknown = null, tabSel = -1;
  const onProgress = () => {
    if (destroyed) return;
    if (e.err && !sheet) { root.replaceChildren(errorBox()); firstDrawn(); return; }
    if (!book && e.wb && (tabsFor !== e.wb || tabSel !== e.sheetIdx)) { tabsFor = e.wb; tabSel = e.sheetIdx; drawTabs(); }
    sync(); draw();
    void arm();
  };
  e.subs.add(onProgress);
  e.ready.then(onProgress);
  scroller.addEventListener("scroll", draw, { passive: true });
  const ro = new ResizeObserver(() => { sync(); draw(); });
  ro.observe(scroller);

  /* ---------- selection, keys, copy, find ---------- */
  const rowsN = () => rows.n, colsN = () => cols.n;
  function scrollTo(r: number, c: number) {
    const vw = scroller.clientWidth, vh = scroller.clientHeight, p = reveal(L, r, c, vw, vh);
    if (p.sx !== L.sx) scroller.scrollLeft = p.sx;
    if (p.sy !== L.sy) scroller.scrollTop = p.sy / vscale;
  }
  function select(r: number, c: number, extend: boolean) {
    r = Math.max(0, Math.min(rowsN() - 1, r)); c = Math.max(0, Math.min(colsN() - 1, c));
    sel = { r, c };
    if (!extend) anchor = { r, c };
    scrollTo(r, c); draw();
  }
  function xy(ev: PointerEvent | MouseEvent) { const b = canvas.getBoundingClientRect(); return { x: ev.clientX - b.left, y: ev.clientY - b.top }; }
  function pick(ev: PointerEvent | MouseEvent, extend: boolean) {
    const p = xy(ev), t = hit(L, p.x, p.y);
    if (!t) return;
    if (t.r < 0 && t.c >= 0) { anchor = { r: 0, c: t.c }; sel = { r: rowsN() - 1, c: t.c }; draw(); return; }
    if (t.c < 0 && t.r >= 0) { anchor = { r: t.r, c: 0 }; sel = { r: t.r, c: colsN() - 1 }; draw(); return; }
    if (t.r < 0 || t.c < 0) { anchor = { r: 0, c: 0 }; sel = { r: rowsN() - 1, c: colsN() - 1 }; draw(); return; }
    if (extend && sel) sel = t; else { sel = t; anchor = t; }
    draw();
  }
  /** The selection as a rectangle. */
  function srect() {
    if (!sel) return null;
    return { r0: Math.min(sel.r, anchor.r), r1: Math.max(sel.r, anchor.r), c0: Math.min(sel.c, anchor.c), c1: Math.max(sel.c, anchor.c) };
  }

  // a column edge in the header: dragging it sets the width (xlsx only: a csv has no widths)
  let rz: { c: number; x0: number; w0: number; had: number | undefined } | null = null;
  function edgeAt(ev: PointerEvent | MouseEvent): number | null {
    if (!editable() || book?.kind !== "xlsx") return null;
    const p = xy(ev);
    if (p.y >= L.headH || p.x <= L.headW) return null;
    const fx = p.x - L.headW, gx = fx < L.frozenW ? fx : fx + L.sx, c = cols.indexAt(gx);
    if (c < 0) return null;
    if (Math.abs(gx - cols.start(c + 1)) <= 4) return c;
    if (c > 0 && Math.abs(gx - cols.start(c)) <= 4) return c - 1;
    return null;
  }
  let lp: number | undefined, lpFired = false;
  function headerAt(ev: PointerEvent | MouseEvent) {
    const p = xy(ev), t = hit(L, p.x, p.y);
    return t && (t.r < 0 || t.c < 0) && !(t.r < 0 && t.c < 0) ? t : null;
  }
  function headerMenu(t: { r: number; c: number }, x: number, y: number) {
    if (!editable() || !model) return;
    const rowsAxis = t.c < 0, idx = rowsAxis ? t.r : t.c, a = srect();
    let lo = idx, hi = idx;
    if (a && (rowsAxis ? idx >= a.r0 && idx <= a.r1 : idx >= a.c0 && idx <= a.c1)) { lo = rowsAxis ? a.r0 : a.c0; hi = rowsAxis ? a.r1 : a.c1; }
    else if (rowsAxis) { anchor = { r: idx, c: 0 }; sel = { r: idx, c: colsN() - 1 }; draw(); }
    else { anchor = { r: 0, c: idx }; sel = { r: rowsN() - 1, c: idx }; draw(); }
    const n = hi - lo + 1, kind = rowsAxis ? "rows" : "cols";
    const noun = rowsAxis ? (n === 1 ? "Zeile" : `${n} Zeilen`) : (n === 1 ? "Spalte" : `${n} Spalten`);
    showMenu(x, y, rowsAxis ? [
      { label: `${noun} darüber einfügen`, on: () => structure(kind, lo, n, false) },
      { label: `${noun} darunter einfügen`, on: () => structure(kind, hi + 1, n, false) },
      { label: `${noun} löschen`, on: () => structure(kind, lo, n, true) },
    ] : [
      { label: `${noun} links einfügen`, on: () => structure(kind, lo, n, false) },
      { label: `${noun} rechts einfügen`, on: () => structure(kind, hi + 1, n, false) },
      { label: `${noun} löschen`, on: () => structure(kind, lo, n, true) },
    ]);
  }
  function structure(kind: "rows" | "cols", at: number, n: number, del: boolean) {
    if (!book || !model) return;
    commitField();
    if (model.locked) { ctx?.status("Dieses Blatt enthält Tabellen oder Kommentare, die Monet nicht mitführt.", true); return; }
    if (!del && (kind === "rows" ? model.usedRows + n > MAX_ROW : model.usedCols + n > MAX_COL)) { ctx?.status("Mehr passt in ein Blatt nicht.", true); return; }
    log.push(book.opStruct(model, kind, at, n, del));
    sync();
    if (!del) {
      if (kind === "rows") { anchor = { r: at, c: 0 }; sel = { r: at + n - 1, c: colsN() - 1 }; }
      else { anchor = { r: 0, c: at }; sel = { r: rowsN() - 1, c: at + n - 1 }; }
    } else if (sel) { select(Math.min(sel.r, rowsN() - 1), Math.min(sel.c, colsN() - 1), false); }
    draw();
  }

  canvas.addEventListener("pointerdown", ev => {
    if (ev.pointerType !== "mouse") {
      if (editable()) { const t = headerAt(ev); lpFired = false; clearTimeout(lp); if (t) lp = window.setTimeout(() => { lpFired = true; headerMenu(t, ev.clientX, ev.clientY); }, 550); }
      return;
    }
    if (ev.button !== 0) return;
    closeMenu();
    const edge = edgeAt(ev);
    if (edge !== null) { commitField(); rz = { c: edge, x0: ev.clientX, w0: cols.size(edge), had: model!.colW[edge] }; canvas.setPointerCapture(ev.pointerId); ev.preventDefault(); return; }
    pick(ev, ev.shiftKey); scroller.focus({ preventScroll: true });
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener("pointermove", ev => {
    if (ev.pointerType !== "mouse") return;
    if (rz && model) {
      model.colW[rz.c] = Math.max(16, Math.round(rz.w0 + ev.clientX - rz.x0)); model.rev++;
      sync(); draw();
      return;
    }
    if (ev.buttons === 1) pick(ev, true);
    else canvas.style.cursor = edgeAt(ev) !== null ? "col-resize" : "";
  });
  canvas.addEventListener("pointerup", ev => {
    if (ev.pointerType === "mouse") {
      if (rz && model) {
        const px = model.colW[rz.c] ?? rz.w0, r = rz; rz = null;
        model.colW[r.c] = r.had; model.rev++;
        if (px !== r.w0) log.push(model.opColWidth(r.c, px)); else { sync(); draw(); }
      }
      return;
    }
    clearTimeout(lp);
    if (lpFired) { lpFired = false; return; }
    pick(ev, false);
  });
  canvas.addEventListener("pointercancel", () => { clearTimeout(lp); });
  canvas.addEventListener("contextmenu", ev => {
    if (!editable()) return;
    const t = headerAt(ev);
    if (!t) return;
    ev.preventDefault();
    headerMenu(t, ev.clientX, ev.clientY);
  });
  canvas.addEventListener("dblclick", ev => {
    if (!editable() || edgeAt(ev) !== null) return;
    const p = xy(ev), t = hit(L, p.x, p.y);
    if (!t || t.r < 0 || t.c < 0) return;
    sel = { r: t.r, c: t.c }; anchor = sel;
    void startEdit();
  });

  /* ---------- editing ---------- */
  let fldPos: { r: number; c: number; orig: string | null } | null = null, starting = false;
  function cellRect(r: number, c: number) {
    const mm = mergeAnchor.get(r * K + c), c1 = mm ? mm.c1 : c, r1 = mm ? mm.r1 : r;
    return {
      x: L.headW + cols.start(c) - (c < L.fc ? 0 : L.sx), y: L.headH + rows.start(r) - (r < L.fr ? 0 : L.sy),
      w: cols.start(c1 + 1) - cols.start(c), h: rows.start(r1 + 1) - rows.start(r),
    };
  }
  function placeField() {
    if (!fld || !fldPos) return;
    const q = cellRect(fldPos.r, fldPos.c);
    fld.el.style.left = q.x + "px"; fld.el.style.top = q.y + "px";
  }
  async function startEdit(typed?: string): Promise<boolean> {
    if (!editable() || !sel || fld || starting) return false;
    const { r, c } = sel;
    if (r >= MAX_ROW || c >= MAX_COL) return false;
    scrollTo(r, c); draw();
    let text = "";
    if (typed === undefined) {
      starting = true;
      try { text = await model!.textOf(r, c); } finally { starting = false; }
      if (!editable() || fld || !sel || sel.r !== r || sel.c !== c) return false;
    }
    const cell = sheet!.cell(r, c), st = cell?.s !== undefined ? sheet!.styles[cell.s] : undefined;
    const align = st?.align ?? (cell?.n !== undefined ? "right" : "left");
    fldPos = { r, c, orig: typed === undefined ? text : null };
    const f = openField({
      host: wrap, rect: cellRect(r, c), value: text, replaceWith: typed, arrowsEnd: typed !== undefined, align,
      font: `${st?.italic ? "italic " : ""}${st?.bold ? "600 " : ""}${FS}px/1.3 ${pal["font-body"]}`,
      onCommit: (v, end) => { if (fld === f) { fld = null; commitEdit(r, c, fldPos!.orig, v, end); } },
      onCancel: () => { if (fld === f) { fld = null; scroller.focus({ preventScroll: true }); } },
    });
    fld = f;
    // ⌘S while typing: take what is typed, then save
    f.el.addEventListener("keydown", ev => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") { ev.preventDefault(); const sv = ev.shiftKey ? "savecopy" : "save"; commitField(); (window as any).monetViewer?.key?.(sv); }
    });
    return true;
  }
  /** Takes what is in the open field as typed (a click elsewhere, a tab change, a save). */
  function commitField() {
    if (!fld) return;
    const f = fld, pos = fldPos!, v = f.value();
    fld = null;
    f.close();
    commitEdit(pos.r, pos.c, pos.orig, v, "blur");
  }
  function commitEdit(r: number, c: number, orig: string | null, v: string, end: FieldEnd) {
    if (model && (orig === null || v !== orig)) log.push(model.opType(r, c, v));
    const d: Record<string, [number, number]> = { enter: [1, 0], "shift-enter": [-1, 0], tab: [0, 1], "shift-tab": [0, -1], "arrow-up": [-1, 0], "arrow-down": [1, 0], "arrow-left": [0, -1], "arrow-right": [0, 1] };
    if (end !== "blur" && d[end]) { select(r + d[end][0], c + d[end][1], false); scroller.focus({ preventScroll: true }); }
  }
  /** The range's cells emptied (what is there stays formatted). */
  function clearSel() {
    const a = srect();
    if (!a || !model) return false;
    log.push(model.opClear(a.r0, a.c0, Math.min(a.r1, model.usedRows - 1), Math.min(a.c1, model.usedCols - 1)));
    return true;
  }
  function pasteText(text: string): boolean {
    const a = srect();
    if (!a || !model) return false;
    const table = parseCsv(text, "\t");
    if (!table.length) return false;
    if (table.length === 1 && table[0].length === 1 && (a.r1 > a.r0 || a.c1 > a.c0)) {
      // one value into a range: every cell of it
      const r1 = Math.min(a.r1, Math.max(model.usedRows - 1, a.r0)), c1 = Math.min(a.c1, Math.max(model.usedCols - 1, a.c0));
      table.length = 0;
      for (let r = a.r0; r <= r1; r++) table.push(Array(c1 - a.c0 + 1).fill(parseCsv(text, "\t")[0][0]));
    }
    log.push(model.opBlock(a.r0, a.c0, table));
    anchor = { r: a.r0, c: a.c0 };
    sel = { r: Math.min(a.r0 + table.length - 1, MAX_ROW - 1), c: Math.min(a.c0 + Math.max(...table.map(x => x.length)) - 1, MAX_COL - 1) };
    sync(); draw();
    return true;
  }
  async function fill(down: boolean) {
    const a = srect();
    if (!a || !model) return;
    const op = await model.opFill(a.r0, a.c0, Math.min(a.r1, Math.max(model.usedRows - 1, a.r0)), Math.min(a.c1, Math.max(model.usedCols - 1, a.c0)), down);
    if (op) log.push(op);
  }

  function copyText(): string | null {
    if (!sel || !sheet) return null;
    const r0 = Math.min(sel.r, anchor.r), c0 = Math.min(sel.c, anchor.c);
    const r1 = Math.min(Math.max(sel.r, anchor.r), model ? model.usedRows - 1 : Infinity), c1 = Math.min(Math.max(sel.c, anchor.c), model ? model.usedCols - 1 : Infinity);
    if (r1 < r0 || c1 < c0) return "";
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > 1_000_000) return null;
    const out: string[] = [];
    for (let r = r0; r <= r1; r++) { const line: string[] = []; for (let c = c0; c <= c1; c++) line.push((sheet.cell(r, c)?.v ?? "").replace(/[\t\r\n]+/g, " ")); out.push(line.join("\t")); }
    return out.join("\n");
  }

  function findFrom(dir: 1 | -1, inclusive: boolean): string {
    if (!sheet || !query) return "";
    const R = rowsN(), C = colsN(), total = R * C;
    if (!total) return "Nichts gefunden";
    let idx = sel ? sel.r * C + sel.c : dir > 0 ? -1 : 0;
    if (!sel && dir > 0 && inclusive) idx = -1;
    for (let n = inclusive && sel ? 0 : 1, scanned = 0; scanned < Math.min(total, 6_000_000); n++, scanned++) {
      const at = (((idx + dir * n) % total) + total) % total, r = Math.floor(at / C), c = at % C;
      const cell = sheet.cell(r, c);
      if (cell && cell.v !== "" && cell.v.toLowerCase().includes(query)) { sel = { r, c }; anchor = sel; scrollTo(r, c); draw(); return `${colName(c)}${r + 1}`; }
    }
    draw();
    return "Nichts gefunden";
  }

  /* ----- replace: text in text, in formulas, numbers only when they stay numbers ----- */
  const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /** What the cell becomes when `find` is replaced by `w` in it; undefined when nothing there matches or the result would not do. */
  async function replacedSlot(r: number, c: number, w: string, fmap?: Map<number, string>): Promise<Slot | undefined> {
    if (!model || !book) return undefined;
    const needle = bar.query().trim();
    if (!needle) return undefined;
    const re = new RegExp(escRe(needle), "gi");
    let cur: Slot;
    const fa = model.formulaAt(r, c);
    if (fa && fmap) { const f0 = fmap.get(fa[0] * KEY + fa[1]); cur = f0 === undefined ? await model.editOf(r, c) : { t: "f", f: replay(f0, model.slot.origName, book.history), xf: model.xfAt(r, c) }; }
    else cur = await model.editOf(r, c);
    if (!cur) return undefined;
    const text = cur.t === "s" ? cur.s : cur.t === "f" ? cur.f : cur.t === "n" ? book.editText(cur) : null;
    if (text === null || !re.test(text)) return undefined;
    re.lastIndex = 0;
    const nt = text.replace(re, () => w);
    if (cur.t === "s") return { t: "s", s: nt, xf: cur.xf };
    if (cur.t === "f") return { t: "f", f: nt, xf: cur.xf };
    const p = book.parse(nt, cur.xf);
    return p && p.t === "n" ? p : undefined;
  }
  async function replaceOne(w: string) {
    if (!model || !sel) { bar.status(findFrom(1, true)); return; }
    const cell = model.cell(sel.r, sel.c);
    if (cell && cell.v.toLowerCase().includes(query)) {
      const slot = await replacedSlot(sel.r, sel.c, w);
      if (slot) log.push(model.opSet([{ r: sel.r, c: sel.c, slot }], "Ersetzen"));
    }
    bar.status(findFrom(1, false));
  }
  async function replaceAll(w: string) {
    if (!model || !book || !query) return;
    const m = model, needle = query;
    let fmap: Map<number, string> | undefined;
    if (book.formulas && m.slot.orig >= 0) fmap = await book.formulas.load(m.slot.orig);
    const ch: { r: number; c: number; slot: Slot }[] = [];
    for (let r = 0; r < m.usedRows; r++) for (let c = 0; c < m.usedCols; c++) {
      const cell = m.cell(r, c);
      const fa = fmap && m.formulaAt(r, c);
      if (!cell || cell.v === "") continue;
      if (!cell.v.toLowerCase().includes(needle) && !(fa && (fmap!.get(fa[0] * KEY + fa[1]) ?? "").toLowerCase().includes(needle))) continue;
      const slot = await replacedSlot(r, c, w, fmap);
      if (slot) ch.push({ r, c, slot });
    }
    if (m !== model) return;
    if (!ch.length) { bar.status("Nichts gefunden"); return; }
    log.push(m.opSet(ch, "Alle ersetzen"));
    bar.status(ch.length === 1 ? "1 ersetzt" : `${ch.length} ersetzt`);
  }
  const replacer = () => (!editable() ? null : { one(w: string) { void replaceOne(w); return "…"; }, all(w: string) { void replaceAll(w); return "…"; } });
  const bar = findBar(
    q => { query = q.trim().toLowerCase(); if (!query) { draw(); return ""; } return findFrom(1, true); },
    d => findFrom(d, false),
    () => { query = ""; draw(); scroller.focus(); },
    () => replacer());
  root.prepend(bar.el);

  function key(cmd: Cmd, shift: boolean): boolean {
    if (cmd === "find") { bar.open(); return true; }
    if (cmd === "escape") {
      if (menuEl) { closeMenu(); return true; }
      if (bar.isOpen()) { bar.close(); return true; }
      if (sel) { sel = null; draw(); return true; }
      return false;
    }
    const typing = document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA";
    if (editable() && sel && !typing) {
      if (cmd === "enter" || cmd === "f2") { void startEdit(); return true; }
      if (cmd === "delete") return clearSel();
      if (cmd === "tab") { select(sel.r, sel.c + (shift ? -1 : 1), false); return true; }
      if (cmd === "filldown" || cmd === "fillright") { void fill(cmd === "filldown"); return true; }
    }
    if (cmd === "left" || cmd === "right" || cmd === "up" || cmd === "down") {
      if (!sel) return false;
      const dr = cmd === "up" ? -1 : cmd === "down" ? 1 : 0, dc = cmd === "left" ? -1 : cmd === "right" ? 1 : 0;
      select(sel.r + dr, sel.c + dc, shift);
      return true;
    }
    if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
    return false;
  }

  /* ---------- the model, once the sheet is read to its end ---------- */
  const onLog = () => {
    if (destroyed) return;
    if (model && sel && rowsN() > 0 && sel.r >= rowsN()) sel = { r: rowsN() - 1, c: sel.c };
    reconcile(); sync(); draw();
  };
  interface Keep { slot?: number; sel: { r: number; c: number } | null; anchor: { r: number; c: number }; sx: number; sy: number }
  async function arm() {
    if (armed || !ctx || destroyed || !e.done || !e.data || !(e.data as Grid).rawAt) return;
    const g = e.data as Grid;
    if (ctx?.row.ro || (e.kind === "csv" ? g.truncated : !e.wb)) return;
    armed = true;
    try {
      if (e.kind === "csv") {
        const o = openCsvBook(g, e.item.name);
        csvFmt = await csvFormatOf(fileBytes(e.item), e.item.name);
        book = o.book; model = o.model; curSlot = book.sheets[0];
      } else {
        const b = await openBook(fileBytes(e.item), e.wb!);
        if (!b || destroyed) return;
        book = b; curSlot = b.sheets[e.sheetIdx] ?? b.sheets[0]; lastPos = b.sheets.indexOf(curSlot);
        model = b.attach(curSlot, g);
      }
    } catch { armed = false; book = null; model = null; return; }
    if (destroyed) return;
    sheet = model; // the same sheet, so the selection stays
    log.onChange(onLog);
    v.editor = { log, save: saveBytes(async () => (book!.kind === "csv" ? saveCsv(book!.sheets[0].model!, csvFmt!) : saveXlsx(book!))) };
    drawTabs(); sync(); draw();
    ctx.changed();
    const k = ctx.keep as Keep | undefined;
    if (k && typeof k === "object") {
      if (book.kind === "xlsx" && k.slot !== undefined && book.sheets[k.slot] && book.sheets[k.slot] !== curSlot) await switchTo(book.sheets[k.slot]);
      if (k.sel) { sel = k.sel; anchor = k.anchor; }
      sync();
      scroller.scrollLeft = k.sx; scroller.scrollTop = k.sy;
      draw();
    }
  }

  const v: View = {
    el: root, ready, key, copyText,
    focus: () => scroller.focus({ preventScroll: true }),
    typed: ch => { if (!editable() || !sel || fld) return false; void startEdit(ch); return true; },
    paste: text => (editable() ? pasteText(text) : false),
    cut: () => { if (!editable()) return null; const t = copyText(); if (t === null) return null; clearSel(); return t; },
    keep: () => ({ slot: book && curSlot ? book.sheets.indexOf(curSlot) : e.sheetIdx, sel, anchor, sx: scroller.scrollLeft, sy: scroller.scrollTop } satisfies Keep),
    destroy() {
      destroyed = true; e.subs.delete(onProgress); ro.disconnect(); removeEventListener("monet-look", lookChanged);
      removeEventListener("pointermove", onTabMove); removeEventListener("pointerup", onTabUp); closeMenu(); fld?.close();
    },
  };
  return v;
}
