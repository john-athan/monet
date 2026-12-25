<script lang="ts">
  // Die Karte: a painted map of the geotagged photos. Canvas 2D only, no tiles, no request but our own two files.
  // Sea and land are brush dabs on a grid anchored to the world (they stay put while you pan), painted into tiles that
  // lie under the canvas; the photos are bouquets of dabs in their own colours, drawn on the canvas with the names.
  // It only moves with the hand: no fly-to, no easing.
  import type { MapOut, ItemSummary, PlaceOut } from "../../shared/types";
  import { api, post } from "../lib/api";
  import { count } from "../lib/format";
  import { openLand, level, levelFor, toPoints, boundsOf, markLevels, markLevel, members, bouquetRadius, fitBox, europeBox, lift, clampView, zoomAt, panBy, worldSize, wx, wy, nearestPlace, place as freeSpot, TILE, SKY_BAND, tileZoom, tilesFor, tileView, type Land, type Points, type View, type Cluster, type Box } from "../lib/map";
  import { MAP, type Brush } from "../lib/map-paint";
  import { technique } from "../lib/theme";
  import Icon from "./Icon.svelte";
  import Sheet from "./Sheet.svelte";
  import Grid from "./Grid.svelte";
  import Loading from "./Loading.svelte";
  let { places }: { places: PlaceOut[] | null } = $props();

  let wrap: HTMLDivElement | undefined = $state(), gd: HTMLDivElement | undefined = $state(), cv: HTMLCanvasElement | undefined = $state();
  let failed = $state(false);
  let total = $state(-1);                          // photos on the map, -1 while loading
  let sheetOpen = $state(false), sheetTitle = $state(""), sheetCount = $state(0), sheetItems = $state<ItemSummary[] | null>(null), sheetError = $state("");
  const label = $derived(total < 0 ? "Karte" : total === 0 ? "Karte ohne Fotos" : `Karte mit ${count(total, "Foto", "Fotos")} an ${places?.length ?? 0} ${places?.length === 1 ? "Ort" : "Orten"}`);

  // plain state of the drawing, not reactive: the canvas redraws itself
  let W = 0, H = 0, dpr = 1, view: View = { cx: 0.5, cy: 0.4, z: 2 }, touched = false, fitted = false;
  let pts: Points | null = null, land: Land | null = null;
  let marks: Cluster[][] = [], markZ = NaN;           // the marks of every zoom level, and the level on screen
  let hits: { x: number; y: number; r: number; c: Cluster }[] = [];
  let selected: { x: number; y: number; n: number } | null = null;
  let pal: Record<string, string> = {}, font = "serif", look = "monet";
  let named: PlaceOut[] = [];                     // the places with a position, the bigger ones first
  const side = new Map<number, number>();         // which side of its mark a place's name stands on
  let dirty = false, raf = 0;
  const lifted = new Map<string, string>();

  const readPalette = () => {
    if (!wrap) return;
    const s = getComputedStyle(wrap), g = (k: string) => s.getPropertyValue(k).trim();
    pal = { water: g("--k-water"), w1: g("--k-w1"), w2: g("--k-w2"), w3: g("--k-w3"), land: g("--k-land"), g1: g("--k-g1"), g2: g("--k-g2"), oc: g("--k-oc"), li: g("--k-li"), surf: g("--k-surf"), halo: g("--k-halo"), rim: g("--k-rim"), ink: g("--ink"), paper: g("--surface"), sun: g("--sun") };
    font = g("--font-caption") || g("--font-display") || "serif";
    look = document.documentElement.dataset.theme || "monet";
  };
  const redraw = () => { if (dirty) return; dirty = true; raf = requestAnimationFrame(() => { dirty = false; draw(); }); };

  function fit() {
    const b = pts && pts.n ? boundsOf(pts) : null;
    view = b ? fitBox(b, W, H) : fitBox(europeBox, W, H, 0.04, 6);
    fitted = true;
  }

  /* ---------- the ground: sea and land, painted into tiles ---------- */
  // Painting sea and land is most of the work, so it is done once per tile (map.ts, tilesFor) and the tiles are elements
  // of their own: the tiles of one zoom lie on a sheet, and a frame only sets the sheet's transform. While two fingers
  // or a wheel zoom, nothing is painted at all: the sheet on screen is scaled, coarser ones under it fill what it does
  // not reach, and the sharp tiles follow when the hand rests.
  interface TileSheet { el: HTMLDivElement; ax: number; ay: number }
  const sheets = new Map<number, TileSheet>(), tiles = new Map<string, { cv: HTMLCanvasElement; tz: number; used: number }>();
  const TILES_KEPT = 64, GUT = 4;            // about 70 MB at 2x
  const REST = 180;                          // ms without a zoom step until the hand counts as resting
  const BASE = 1;                            // the whole world in four tiles, under everything
  let shownTz = NaN, frame = 0, tileDpr = 0, zoomedAt = -Infinity, wheeling = false, restTimer = 0, idle = 0;
  let coasts: { lvi: number; path: Path2D; z: number; left: number; top: number; right: number; bottom: number }[] = [];
  const tileKey = (tz: number, x: number, y: number) => `${tz}/${x}/${y}`;
  const wideOf = (tz: number) => tz - 1.5;   // the sheet that fills in when the hand zooms out
  const drop = (k: string) => { const t = tiles.get(k)!; t.cv.remove(); t.cv.width = t.cv.height = 0; tiles.delete(k); };
  const forget = () => { for (const k of [...tiles.keys()]) drop(k); for (const s of sheets.values()) s.el.remove(); sheets.clear(); coasts = []; shownTz = NaN; };
  const zooming = () => (ptr.size > 1 || wheeling) && performance.now() - zoomedAt < REST;
  /** A zoom step by hand: the ground is only scaled until none has come for REST ms. */
  function zoomStep() { zoomedAt = performance.now(); clearTimeout(restTimer); restTimer = window.setTimeout(() => { wheeling = false; redraw(); }, REST + 10); }

  /** The coast for tile zoom tz as one path, the last few are kept: built at some zoom for three screens around the
   *  view, it serves any tile in that area up to one zoom step away, scaled (its sub-pixel simplification then stays
   *  under a pixel). Building it is the expensive part; scaling it is native. */
  function coastFor(tz: number, x0: number, y0: number, x1: number, y1: number) {
    const lvi = levelFor(tz, land!.levels), c = coasts.find(c => c.lvi === lvi && Math.abs(c.z - tz) <= 1 && x0 >= c.left && y0 >= c.top && x1 <= c.right && y1 <= c.bottom);
    if (c) return c;
    const S = worldSize(tz), BW = 3 * Math.max(W, TILE), BH = 3 * Math.max(H, TILE);
    const inView = view.cx - BW / 2 / S <= x0 && view.cx + BW / 2 / S >= x1 && view.cy - BH / 2 / S <= y0 && view.cy + BH / 2 / S >= y1;
    const cx = inView ? view.cx : (x0 + x1) / 2, cy = inView ? view.cy : (y0 + y1) / 2;
    const built = { ...coastPath(lvi, S, cx - BW / 2 / S, cy - BH / 2 / S, BW, BH), z: tz, lvi };
    coasts = [built, ...coasts].slice(0, 4);
    return built;
  }
  function coastPath(lvi: number, S: number, left: number, top: number, BW: number, BH: number) {
    const lv = level(land!, lvi), right = left + BW / S, bottom = top + BH / S, m = 24 / S;
    const p = new Path2D(), lo = -2000, hiX = BW + 2000, hiY = BH + 2000;
    for (let r = 0; r < lv.n; r++) {
      const b = r * 4;
      if (lv.box[b + 2] < left - m || lv.box[b] > right + m || lv.box[b + 3] < top - m || lv.box[b + 1] > bottom + m) continue;
      if (Math.max(lv.box[b + 2] - lv.box[b], lv.box[b + 3] - lv.box[b + 1]) * S < 1.2) continue;   // under a pixel: nothing to see, and 9000 of them cost 200 ms
      const a = lv.start[r], z = lv.start[r + 1];
      // The outline is a chain of quadratic curves through the midpoints of the segments: a coarse coast (Malta has
      // a few dozen points) reads as a painted edge, not as a polygon. A run of points that all lie beyond the same
      // edge of the canvas is replaced by its first and last point: the segment between them stays beyond that
      // edge too, so what is on the canvas does not change, and a continent's 300 000 points cost a few ms.
      let px = 0, py = 0, k = 0, mask = 0, pend = false, qx = 0, qy = 0;
      const emit = (x: number, y: number) => {
        x = x < lo ? lo : x > hiX ? hiX : x; y = y < lo ? lo : y > hiY ? hiY : y;   // far off-screen corners stay in range
        if (k === 0) p.moveTo(x, y);
        else if (k === 1) p.lineTo((px + x) / 2, (py + y) / 2);
        else p.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
        px = x; py = y; k++;
      };
      for (let i = a; i < z; i++) {
        const x = (lv.pts[2 * i] - left) * S, y = (lv.pts[2 * i + 1] - top) * S;
        const code = (x < -50 ? 1 : x > BW + 50 ? 2 : 0) | (y < -50 ? 4 : y > BH + 50 ? 8 : 0);
        if (code && mask & code && i < z - 1) { mask &= code; pend = true; qx = x; qy = y; continue; }
        if (pend) { emit(qx, qy); pend = false; }
        else if (k > 0 && Math.abs(x - px) < 0.5 && Math.abs(y - py) < 0.5 && i < z - 1) continue;  // sub-pixel steps change nothing
        mask = code;
        emit(x, y);
      }
      p.closePath();
    }
    return { path: p, left, top, right, bottom };
  }

  function paintTile(tx: number, ty: number, tz: number): HTMLCanvasElement {
    // painted with a gutter of GUT px of real ground on every side: a scaled tile then samples its neighbour's
    // colours at the edge, not nothing, and no seam shows
    const td = tileDpr, c = document.createElement("canvas"), side = TILE + 2 * GUT;
    c.width = c.height = Math.round(side * td);
    // willReadFrequently keeps this canvas off the graphics chip, on purpose: clipping the dabs to the coast costs a
    // phone's chip 250 ms a tile (Galaxy Z Flip6, 2026-12-25), the processor 17 ms
    const tctx = c.getContext("2d", { willReadFrequently: true })!;
    tctx.setTransform(td, 0, 0, td, 0, 0);
    const band = Math.floor(ty / SKY_BAND), oy = (ty - band * SKY_BAND) * TILE - GUT, BH = SKY_BAND * TILE;
    const brush: Brush = { ctx: tctx, dpr: td, W: side, H: side, view: tileView(tx, ty, tz), pal, sky: band % 2 ? [BH - oy, -oy] : [-oy, BH - oy] };
    const paint = MAP[technique(look).map];
    paint.sea(brush);
    if (land) {
      const S = worldSize(tz), x0 = (tx * TILE) / S, y0 = (ty * TILE) / S, coast = coastFor(tz, x0, y0, x0 + TILE / S, y0 + TILE / S);
      const lp = new Path2D(), k = 2 ** (tz - coast.z);
      lp.addPath(coast.path, new DOMMatrix([k, 0, 0, k, (coast.left - x0) * S + GUT, (coast.top - y0) * S + GUT]));
      paint.land(brush, lp);
    }
    return c;
  }

  /** Paints one tile and lays it on its sheet. */
  function lay(tz: number, tx: number, ty: number) {
    let s = sheets.get(tz);
    if (!s) {
      const el = document.createElement("div"); el.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;will-change:transform";
      sheets.set(tz, s = { el, ax: tx, ay: ty }); gd!.append(el); place(tz, s);
    }
    // the gutters of neighbours overlap with the same paint in them, so no seam shows between scaled tiles
    const c = paintTile(tx, ty, tz), side = TILE + 2 * GUT;
    c.style.cssText = `position:absolute;left:${(tx - s.ax) * TILE - GUT}px;top:${(ty - s.ay) * TILE - GUT}px;width:${side}px;height:${side}px`;
    s.el.append(c); tiles.set(tileKey(tz, tx, ty), { cv: c, tz, used: frame });
  }
  function place(tz: number, s: TileSheet) {
    const S = worldSize(view.z), St = worldSize(tz);
    s.el.style.transform = `translate(${((s.ax * TILE) / St - view.cx) * S + W / 2}px,${((s.ay * TILE) / St - view.cy) * S + H / 2}px) scale(${S / St})`;
  }
  /** The tiles of a sheet that cover `by` screens around the middle, the middle first; the missing ones only. */
  function missing(tz: number, by = 1) {
    const w = W * by, h = H * by, out = [];
    for (const t of tilesFor(view, w, h, tz)) { const k = tiles.get(tileKey(tz, t.tx, t.ty)); if (k) k.used = frame; else out.push(t); }
    const far = (t: { x: number; y: number; w: number; h: number }) => Math.hypot(t.x + (t.w - w) / 2, t.y + (t.h - h) / 2);
    return out.sort((a, b) => far(a) - far(b));
  }

  /** Lays the ground under the view; false when tiles are still missing (the caller draws again next frame). */
  function ground(): boolean {
    const tz = tileZoom(view.z), hold = zooming() && !Number.isNaN(shownTz);
    let left = 0;
    if (!hold) {
      // one tile at least and up to 8 ms of them; all when nothing stands in yet (the map just opened), so it never
      // appears in pieces. A tile costs more than the clock here sees (the browser paints it later), so while a finger
      // moves the map it is one per frame.
      const need = missing(tz), t0 = performance.now(), budget = Number.isNaN(shownTz) ? Infinity : ptr.size ? 0 : 8;
      left = need.length;
      for (const t of need) { if (left < need.length && performance.now() - t0 > budget) break; lay(tz, t.tx, t.ty); left--; }
      if (!left) shownTz = tz;
    } else missing(shownTz);                  // only marks them as used
    // from the bottom: the world, the wide sheet, the last complete one, the one being painted
    for (const [z, s] of sheets) {
      const on = z === shownTz || (!hold && z === tz), up = on || z === BASE || z === wideOf(shownTz);
      s.el.style.display = up ? "" : "none";
      if (up) { s.el.style.zIndex = !hold && z === tz ? "4" : z === shownTz ? "3" : z === BASE ? "1" : "2"; place(z, s); }
    }
    return !left;
  }
  /** While nothing moves: paints ahead what the next move will show, one tile per frame. The ring around the screen for
   *  a pan, the wide sheet and the world for zooming out. */
  function ahead() {
    cancelAnimationFrame(idle);
    idle = requestAnimationFrame(() => {
      if (!land || !gd || ptr.size || zooming() || dirty || Number.isNaN(shownTz)) return;   // the next draw() starts it again
      const wide = wideOf(shownTz), ring = 1 + (1.2 * TILE) / Math.min(W, H);
      for (const [tz, by] of [[shownTz, ring], [wide, 2.6], [BASE, 99]]) {
        if (tz < BASE || (tz === BASE && by !== 99)) continue;
        const t = missing(tz, by)[0]; if (!t) continue;
        lay(tz, t.tx, t.ty); place(tz, sheets.get(tz)!);
        const s = sheets.get(tz)!; if (tz !== shownTz) s.el.style.zIndex = tz === BASE ? "1" : "2";
        ahead(); return;
      }
      // all there: let the oldest tiles go
      if (tiles.size > TILES_KEPT) for (const [k, t] of [...tiles].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - TILES_KEPT)) if (t.used < frame) drop(k);
      for (const [z, s] of sheets) if (!s.el.childElementCount) { s.el.remove(); sheets.delete(z); }
    });
  }

  function draw() {
    if (!cv || !W || !H) return;
    const t0 = performance.now();
    if (!fitted && (pts || total === 0)) fit();
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1; ctx.clearRect(0, 0, W, H);
    frame++;
    // sea and land in the technique of the style on screen (lib/map-paint.ts), from tiles
    const complete = ground();
    const brush: Brush = { ctx, dpr, W, H, view, pal }, paint = MAP[technique(look).map];
    // the photos
    hits = [];
    const taken: Box[] = [{ x0: W - 67, y0: 0, x1: W, y1: 170 }];
    if (pts && pts.n) {
      markZ = markLevel(view.z, markZ);
      const S = worldSize(view.z), left = view.cx - W / 2 / S, top = view.cy - H / 2 / S;
      ctx.font = "650 11px system-ui, sans-serif"; ctx.textBaseline = "alphabetic";
      for (const c of marks[markZ]) {
        const sx = (c.x - left) * S, sy = (c.y - top) * S;
        if (sx < -40 || sx > W + 40 || sy < -40 || sy > H + 40) continue;
        const R = bouquetRadius(c.n), seed = pts.ids[c.head];
        const colour = (i: number) => { const raw = pts!.color[i < 0 ? c.head : c.picks[i]]; return lifted.get(raw) ?? (lifted.set(raw, lift(raw)), lifted.get(raw)!); };
        paint.photo(brush, sx, sy, R, c.n, seed, colour);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const box = { x0: sx - R - 3, y0: sy - R * 0.8 - 3, x1: sx + R + 3, y1: sy + R * 0.8 + 3 };
        if (c.n > 1) {
          const t = c.n.toLocaleString("de-DE"), tw = ctx.measureText(t).width;
          const tx = sx + R * .46, ty = sy + R * .62;
          ctx.beginPath(); ctx.roundRect(tx - 5, ty - 10, tw + 10, 19, 9.5);
          ctx.fillStyle = pal.ink; ctx.fill(); ctx.strokeStyle = pal.paper; ctx.lineWidth = 1.5; ctx.stroke();
          ctx.fillStyle = pal.paper; ctx.fillText(t, tx, ty + 3.5);
          box.x1 = Math.max(box.x1, tx + tw + 6); box.y1 = Math.max(box.y1, ty + 11);
        }
        taken.push(box); hits.push({ x: sx, y: sy, r: Math.max(R + 4, 12), c });
      }
    }
    // the names, the bigger places first; one that would overlap something drawn is left out
    if (places) {
      ctx.lineJoin = "round"; ctx.textAlign = "center";
      for (const p of named) {
        const x = (wx(p.lon) - (view.cx - W / 2 / worldSize(view.z))) * worldSize(view.z), y = (wy(p.lat) - (view.cy - H / 2 / worldSize(view.z))) * worldSize(view.z);
        if (x < -60 || x > W + 60 || y < -30 || y > H + 30) continue;
        const size = 14 + Math.min(5, Math.log2(p.count + 1));
        ctx.font = `${size}px ${font}`;
        const tw = ctx.measureText(p.name).width, hh = size + 2;
        const spots = [
          { x0: x - tw / 2 - 2, y0: y + 16, x1: x + tw / 2 + 2, y1: y + 16 + hh },
          { x0: x - tw / 2 - 2, y0: y - 16 - hh, x1: x + tw / 2 + 2, y1: y - 16 },
          { x0: x - tw / 2 - 2, y0: y - 34 - hh, x1: x + tw / 2 + 2, y1: y - 34 },
          { x0: x - tw / 2 - 2, y0: y + 38, x1: x + tw / 2 + 2, y1: y + 38 + hh },
          { x0: x + 46, y0: y - hh / 2, x1: x + 50 + tw, y1: y + hh / 2 },
          { x0: x - 50 - tw, y0: y - hh / 2, x1: x - 46, y1: y + hh / 2 },
        ];
        // the side it had in the last frame comes first, so a name does not hop around its mark during a zoom
        const had = side.get(p.id); if (had !== undefined) spots.unshift(spots[had]);
        const at = freeSpot(spots.filter(box => box.x0 > 3 && box.y0 > 3 && box.x1 < W - 3 && box.y1 < H - 3), taken);
        if (at) side.set(p.id, had !== undefined && at === spots[0] ? had : spots.lastIndexOf(at) - (had !== undefined ? 1 : 0));
        if (!at || at.x0 < 4 || at.x1 > W - 4 || at.y0 < 4 || at.y1 > H - 4) continue;
        taken.push(at);
        const tx = (at.x0 + at.x1) / 2, ty = at.y1 - 4;
        ctx.lineWidth = 4; ctx.strokeStyle = pal.halo; ctx.strokeText(p.name, tx, ty);
        ctx.fillStyle = pal.ink; ctx.fillText(p.name, tx, ty);
      }
      ctx.textAlign = "start";
    }
    // the selected cluster
    if (selected) {
      const S = worldSize(view.z), sx = (selected.x - (view.cx - W / 2 / S)) * S, sy = (selected.y - (view.cy - H / 2 / S)) * S;
      const R = bouquetRadius(selected.n);
      paint.selection(brush, sx, sy, R);
    }
    if (!complete) redraw(); else ahead();
    cv.dataset.ms = (performance.now() - t0).toFixed(2); cv.dataset.n = String(hits.length); cv.dataset.view = `${view.cx.toFixed(6)},${view.cy.toFixed(6)},${view.z.toFixed(2)}`;
  }

  /* ---------- the hand ---------- */
  const ptr = new Map<number, { x: number; y: number }>();
  let start = { x: 0, y: 0 }, moved = false, lastTap = { t: 0, x: 0, y: 0 };
  const local = (e: { clientX: number; clientY: number }) => { const r = cv!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const set = (v: View) => { view = v; touched = true; redraw(); };
  function down(e: PointerEvent) {
    cv!.setPointerCapture(e.pointerId); ptr.set(e.pointerId, local(e));
    if (ptr.size === 1) { start = local(e); moved = false; } else moved = true;
  }
  function move(e: PointerEvent) {
    const old = ptr.get(e.pointerId); if (!old) return;
    const now = local(e);
    if (ptr.size === 2) {
      zoomStep();
      const o = [...ptr.entries()], a = o[0][0] === e.pointerId ? now : o[0][1], b = o[1][0] === e.pointerId ? now : o[1][1], q0 = o[0][1], q1 = o[1][1];
      const d0 = Math.hypot(q0.x - q1.x, q0.y - q1.y) || 1, d1 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const m0 = { x: (q0.x + q1.x) / 2, y: (q0.y + q1.y) / 2 }, m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      ptr.set(e.pointerId, now);
      set(panBy(zoomAt(view, Math.log2(d1 / d0), m0.x, m0.y, W, H), m1.x - m0.x, m1.y - m0.y, W, H));
      return;
    }
    ptr.set(e.pointerId, now);
    if (!moved && Math.hypot(now.x - start.x, now.y - start.y) > 5) moved = true;
    if (moved) set(panBy(view, now.x - old.x, now.y - old.y, W, H));
  }
  function up(e: PointerEvent) {
    const had = ptr.delete(e.pointerId);
    if (had && !ptr.size) redraw();               // the hand is gone: sharp tiles, and those around the screen
    if (!had || ptr.size || moved) return;
    tap(local(e));
  }
  function tap(p: { x: number; y: number }) {
    let best: (typeof hits)[number] | null = null, bd = Infinity;
    for (const h of hits) { const d = Math.hypot(h.x - p.x, h.y - p.y); if (d <= h.r + 6 && d < bd) { bd = d; best = h; } }
    if (best) { lastTap.t = 0; open(best.c); return; }
    const t = performance.now();
    if (t - lastTap.t < 340 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) { lastTap.t = 0; set(zoomAt(view, 1, p.x, p.y, W, H)); }
    else lastTap = { t, x: p.x, y: p.y };
  }
  function wheel(e: WheelEvent) {
    e.preventDefault();
    wheeling = true; zoomStep();
    const p = local(e), k = e.deltaMode === 1 ? 16 : 1, dz = Math.max(-1, Math.min(1, (-e.deltaY * k) * (e.ctrlKey ? 0.01 : 0.002)));
    set(zoomAt(view, dz, p.x, p.y, W, H));
  }
  function resetView() { touched = false; fitted = false; redraw(); }
  function changeZoom(amount: number) { set(zoomAt(view, amount, W / 2, H / 2, W, H)); }
  function key(e: KeyboardEvent) {
    if (e.key === "Home") { e.preventDefault(); resetView(); return; }
    if (e.key === "Enter" && hits.length) {
      e.preventDefault();
      const distance = (h: (typeof hits)[number]) => Math.hypot(h.x - W / 2, h.y - H / 2);
      open(hits.reduce((nearest, h) => distance(h) < distance(nearest) ? h : nearest).c);
      return;
    }
    const s = e.shiftKey ? 240 : 80;
    const d: Record<string, [number, number]> = { ArrowLeft: [s, 0], ArrowRight: [-s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] };
    if (d[e.key]) { e.preventDefault(); set(panBy(view, d[e.key][0], d[e.key][1], W, H)); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); set(zoomAt(view, 0.5, W / 2, H / 2, W, H)); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); set(zoomAt(view, -0.5, W / 2, H / 2, W, H)); }
  }

  let ticket = 0;
  async function open(c: Cluster) {
    if (!pts) return;
    const idx = members(c), ids = idx.map(i => pts!.ids[i]).sort((a, b) => b - a);
    const near = places?.length ? nearestPlace(places, c.x, c.y) : null;
    selected = { x: c.x, y: c.y, n: c.n }; redraw();
    sheetTitle = near?.name ?? "Karte"; sheetCount = ids.length; sheetItems = null; sheetError = ""; sheetOpen = true;
    const me = ++ticket;
    try {
      const items = await post<ItemSummary[]>("/api/map/items", { ids: ids.slice(0, 2000) });
      if (me === ticket) sheetItems = items.sort((a, b) => b.takenAt - a.takenAt);
    } catch (e: any) { if (me === ticket) sheetError = e.message; }
  }
  $effect(() => { if (!sheetOpen && selected) { selected = null; redraw(); } });

  /* ---------- data and lifecycle ---------- */
  $effect(() => {
    let dead = false;
    api<MapOut>("/api/map").then(m => { if (dead) return; pts = toPoints(m); marks = markLevels(pts); markZ = NaN; total = m.ids.length; fitted = touched; redraw(); }).catch(() => { if (!dead) { failed = true; total = 0; } });
    fetch("/geo/land.bin").then(r => (r.ok ? r.arrayBuffer() : Promise.reject())).then(b => { if (dead) return; land = openLand(b); forget(); redraw(); }).catch(() => {});
    return () => { dead = true; };
  });
  $effect(() => { named = (places ?? []).filter(p => Number.isFinite(p.lon) && Number.isFinite(p.lat)).sort((a, b) => b.count - a.count); redraw(); });
  $effect(() => {
    if (!wrap || !gd || !cv) return;
    const size = () => {
      const r = wrap!.getBoundingClientRect(); dpr = Math.min(3, window.devicePixelRatio || 1);
      const w = Math.round(r.width), h = Math.round(r.height);
      if (w === W && h === H && cv!.width === Math.round(w * dpr)) return;
      if (Math.min(dpr, 2) !== tileDpr) { tileDpr = Math.min(dpr, 2); forget(); }
      W = w; H = h; cv!.width = Math.round(W * dpr); cv!.height = Math.round(H * dpr);
      if (fitted && !touched) fitted = false;       // a view nobody moved follows the box
      else if (fitted) view = clampView(view, W, H);
      redraw();
    };
    const ro = new ResizeObserver(size); ro.observe(wrap);
    const light = () => { readPalette(); forget(); redraw(); };
    const mo = new MutationObserver(light); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-light", "data-theme", "class"] });
    const mq = matchMedia("(prefers-color-scheme: dark)"); mq.addEventListener("change", light);
    cv.addEventListener("wheel", wheel, { passive: false });
    readPalette(); size();
    return () => { ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", light); cv?.removeEventListener("wheel", wheel); cancelAnimationFrame(raf); cancelAnimationFrame(idle); clearTimeout(restTimer); dirty = false; forget(); };
  });
</script>
<div class="karte" bind:this={wrap}>
  <div class="ground" bind:this={gd} aria-hidden="true"></div>
  <canvas bind:this={cv} aria-label={label} aria-describedby="map-guide" tabindex="0" onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onkeydown={key}></canvas>
  <p class="sr" id="map-guide">Mit den Pfeiltasten verschieben. Mit Plus und Minus zoomen. Mit Eingabe die Fotos nahe der Mitte öffnen.</p>
  <div class="tools" role="group" aria-label="Kartenansicht">
    <button type="button" class="tool" aria-label="Vergrößern" title="Vergrößern" onclick={() => changeZoom(1)}><Icon name="plus" size={20} /></button>
    <button type="button" class="tool" aria-label="Verkleinern" title="Verkleinern" onclick={() => changeZoom(-1)}>
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>
    </button>
    <button type="button" class="tool" aria-label="Ganze Karte anzeigen" title="Ganze Karte anzeigen" onclick={resetView}><Icon name="original" size={20} /></button>
  </div>
  {#if failed}<p class="leer" role="alert">Die Karte konnte nicht geladen werden.</p>
  {:else if total === 0}<p class="leer">Noch keine Fotos mit Ort.</p>{/if}
</div>
<Sheet bind:open={sheetOpen} label={sheetTitle}>
  <div class="kopf"><h2>{sheetTitle}</h2><p class="tnum">{count(sheetCount, "Foto", "Fotos")}</p></div>
  {#if sheetError}<p role="alert">{sheetError}</p>{:else if !sheetItems}<Loading />{:else}<Grid items={sheetItems} />{/if}
</Sheet>
<style>
  .karte {
    position: relative; width: 100%; height: 100%; overflow: hidden; border-radius: var(--radius); background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--rule);
  }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; border-radius: inherit; }
  .ground { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; background: var(--k-water); contain: strict; }
  .tools { position: absolute; top: 12px; right: 12px; display: flex; flex-direction: column; border-radius: var(--control); background: var(--surface); box-shadow: var(--lift), 0 0 0 1px var(--hairline); }
  .tool { color: var(--ink); border-radius: var(--control); }
  .tool + .tool { border-top: 1px solid var(--soft-edge); }
  canvas:active { cursor: grabbing; }
  canvas:focus-visible { outline: 2px solid var(--sun); outline-offset: -2px; }
  .leer { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); margin: 0; padding: 6px 14px; border-radius: 14px; background: var(--glass); color: var(--ink); font-family: var(--font-display); font-style: italic; font-size: 17px; white-space: nowrap; pointer-events: none; }
  .kopf { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
  .kopf h2 { margin: 0; font-family: var(--font-display); font-weight: 400; font-size: 26px; }
  .kopf p { margin: 0; color: var(--muted); font-size: 13px; }
</style>
