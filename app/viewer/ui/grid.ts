// Sheets and csv: one canvas that draws only the visible cells. A scroll container with a spacer gives the browser's
// own scrolling (wheel, trackpad, touch momentum); the canvas sticks to the corner and is redrawn on every scroll.
import type { Cell, CellStyle, Sheet } from "../types";
import { Axis, colName, hit, reveal, scrollScale, visible, MAXPX, type Layout } from "./gridmath";
import { h, errorBox } from "./dom";
import { findBar } from "./find";
import { tokens } from "./look";
import type { Entry } from "./entries";
import type { View } from "./view";
import type { Cmd } from "./keys";

const HEAD_H = 24, PAD = 6, FS = 13;

function lum(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

export function gridView(e: Entry, tabs: boolean): View {
  const scroller = h("div", { class: "scroller", tabindex: 0, "aria-label": "Tabelle" });
  const sizer = h("div", { class: "sizer" });
  const canvas = h("canvas", { class: "gridcanvas" });
  sizer.append(canvas);
  scroller.append(sizer);
  const wrap = h("div", { class: "gridwrap" }, scroller);
  const tabBar = h("div", { class: "tabs", role: "tablist", hidden: !tabs });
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

  function lookChanged() {
    pal = tokens("ground", "surface", "surface-2", "surface-3", "ink", "muted", "rule", "water", "sun", "font-body");
    dark = document.documentElement.dataset.light === "nacht";
    draw();
  }
  addEventListener("monet-look", lookChanged);
  dark = document.documentElement.dataset.light === "nacht";

  /* ---------- extents ---------- */
  function sync() {
    const s = e.data as Sheet | null;
    if (!s) return;
    if (s !== sheet) { sheet = s; rows.reset(); cols.reset(); sel = null; mergeSheet = null; scroller.scrollTo(0, 0); }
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
    if (st?.wrap) {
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
      const lh = FS + 3, top = y + Math.max(3, (hh - lines.length * lh) / 2);
      g.textBaseline = "top"; g.textAlign = align === "center" ? "center" : align === "right" ? "right" : "left";
      const tx = align === "center" ? x + w / 2 : align === "right" ? x + w - PAD : x + PAD;
      lines.slice(0, Math.max(1, Math.floor(hh / lh))).forEach((ln, i) => g.fillText(ln, tx, top + i * lh));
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
    g.restore();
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
    if (!drew) { drew = true; firstDrawn(); }
  }

  /* ---------- progress, tabs ---------- */
  function drawTabs() {
    tabBar.replaceChildren();
    if (!tabs || !e.wb) return;
    e.wb.sheets.forEach((s, i) => {
      if (s.hidden) return;
      tabBar.append(h("button", { type: "button", role: "tab", class: "tab", "aria-selected": String(i === e.sheetIdx), onclick: async () => {
        if (i === e.sheetIdx) return;
        sel = null; await e.loadSheet(i); drawTabs(); scroller.focus();
      } }, s.name));
    });
  }
  let firstDrawn!: () => void;
  const ready = new Promise<void>(res => (firstDrawn = res));
  let tabsFor: unknown = null, tabSel = -1;
  const onProgress = () => {
    if (destroyed) return;
    if (e.err && !sheet) { root.replaceChildren(errorBox()); firstDrawn(); return; }
    if (e.wb && (tabsFor !== e.wb || tabSel !== e.sheetIdx)) { tabsFor = e.wb; tabSel = e.sheetIdx; drawTabs(); }
    sync(); draw();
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
  canvas.addEventListener("pointerdown", ev => {
    if (ev.pointerType !== "mouse" || ev.button !== 0) return;
    pick(ev, ev.shiftKey); scroller.focus({ preventScroll: true });
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener("pointermove", ev => { if (ev.pointerType === "mouse" && ev.buttons === 1) pick(ev, true); });
  // a tap on touch (a scroll ends in pointercancel instead)
  canvas.addEventListener("pointerup", ev => { if (ev.pointerType !== "mouse") pick(ev, false); });

  function copyText(): string | null {
    if (!sel || !sheet) return null;
    const r0 = Math.min(sel.r, anchor.r), r1 = Math.max(sel.r, anchor.r), c0 = Math.min(sel.c, anchor.c), c1 = Math.max(sel.c, anchor.c);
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
  const bar = findBar(
    q => { query = q.trim().toLowerCase(); if (!query) { draw(); return ""; } return findFrom(1, true); },
    d => findFrom(d, false),
    () => { query = ""; draw(); scroller.focus(); });
  wrap.append(bar.el);

  function key(cmd: Cmd, shift: boolean): boolean {
    if (cmd === "find") { bar.open(); return true; }
    if (cmd === "escape") { if (bar.isOpen()) { bar.close(); return true; } if (sel) { sel = null; draw(); return true; } return false; }
    if (cmd === "left" || cmd === "right" || cmd === "up" || cmd === "down") {
      if (!sel) return false;
      const dr = cmd === "up" ? -1 : cmd === "down" ? 1 : 0, dc = cmd === "left" ? -1 : cmd === "right" ? 1 : 0;
      select(sel.r + dr, sel.c + dc, shift);
      return true;
    }
    if (cmd === "pagedown" || cmd === "pageup") { scroller.scrollBy(0, (cmd === "pagedown" ? 1 : -1) * scroller.clientHeight * 0.9); return false; }
    return false;
  }

  return {
    el: root, ready, key, copyText,
    focus: () => scroller.focus({ preventScroll: true }),
    destroy() { destroyed = true; e.subs.delete(onProgress); ro.disconnect(); removeEventListener("monet-look", lookChanged); },
  };
}
