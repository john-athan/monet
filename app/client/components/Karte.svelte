<script lang="ts">
  // Die Karte: a painted map of the geotagged photos. Canvas 2D only, no tiles, no request but our own two files.
  // Sea and land are brush dabs on a grid anchored to the world (they stay put while you pan); the photos are
  // bouquets of dabs in their own colours. It only moves with the hand: no fly-to, no easing.
  import type { MapOut, ItemSummary, PlaceOut } from "../../shared/types";
  import { api, post } from "../lib/api";
  import { count } from "../lib/format";
  import { openLand, level, levelFor, toPoints, boundsOf, cluster, members, bouquetRadius, fitBox, europeBox, lift, clampView, zoomAt, panBy, worldSize, wx, wy, nearestPlace, place as freeSpot, TILE, SKY_BAND, tileZoom, tilesFor, tileView, type TileSpot, type Land, type Points, type View, type Cluster, type Box } from "../lib/map";
  import { MAP, type Brush } from "../lib/map-paint";
  import { technique } from "../lib/theme";
  import Icon from "./Icon.svelte";
  import Sheet from "./Sheet.svelte";
  import Grid from "./Grid.svelte";
  import Loading from "./Loading.svelte";
  let { places }: { places: PlaceOut[] | null } = $props();

  let wrap: HTMLDivElement | undefined = $state(), cv: HTMLCanvasElement | undefined = $state();
  let failed = $state(false);
  let total = $state(-1);                          // photos on the map, -1 while loading
  let sheetOpen = $state(false), sheetTitle = $state(""), sheetCount = $state(0), sheetItems = $state<ItemSummary[] | null>(null), sheetError = $state("");
  const label = $derived(total < 0 ? "Karte" : total === 0 ? "Karte ohne Fotos" : `Karte mit ${count(total, "Foto", "Fotos")} an ${places?.length ?? 0} ${places?.length === 1 ? "Ort" : "Orten"}`);

  // plain state of the drawing, not reactive: the canvas redraws itself
  let W = 0, H = 0, dpr = 1, view: View = { cx: 0.5, cy: 0.4, z: 2 }, touched = false, fitted = false;
  let pts: Points | null = null, land: Land | null = null, next: Int32Array | undefined;
  let hits: { x: number; y: number; r: number; c: Cluster }[] = [];
  let selected: { x: number; y: number; n: number } | null = null;
  let pal: Record<string, string> = {}, font = "serif", look = "monet";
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
  // Painting sea and land is most of a frame (the coast alone is half a million points). Both are anchored to the
  // world, so they are painted once per tile (map.ts, tilesFor) and the tiles are only moved and scaled while the hand
  // moves the map. A frame paints at most a few missing tiles; until they are there, the tiles of the previous zoom
  // step stand in, scaled.
  const tiles = new Map<string, { cv: HTMLCanvasElement; used: number }>();
  const TILES_KEPT = 48, GUT = 4;            // about 50 MB at 2x: four screens of a phone
  let shownTz = NaN, frame = 0, tileDpr = 0;
  const coasts = new Map<number, { path: Path2D; z: number; left: number; top: number; right: number; bottom: number }>();
  const forget = () => { tiles.clear(); coasts.clear(); shownTz = NaN; };

  /** The coast for tile zoom tz as one path, kept per level of detail: built at some zoom for three screens around the
   *  view, it serves any tile in that area up to one zoom step away, scaled (its sub-pixel simplification then stays
   *  under a pixel). Building it is the expensive part; scaling it is native. */
  function coastFor(tz: number, x0: number, y0: number, x1: number, y1: number) {
    const lvi = levelFor(tz, land!.levels), c = coasts.get(lvi);
    if (c && Math.abs(c.z - tz) <= 1 && x0 >= c.left && y0 >= c.top && x1 <= c.right && y1 <= c.bottom) return c;
    const S = worldSize(tz), BW = 3 * Math.max(W, TILE), BH = 3 * Math.max(H, TILE);
    const inView = view.cx - BW / 2 / S <= x0 && view.cx + BW / 2 / S >= x1 && view.cy - BH / 2 / S <= y0 && view.cy + BH / 2 / S >= y1;
    const cx = inView ? view.cx : (x0 + x1) / 2, cy = inView ? view.cy : (y0 + y1) / 2;
    const built = { ...coastPath(lvi, S, cx - BW / 2 / S, cy - BH / 2 / S, BW, BH), z: tz };
    coasts.set(lvi, built);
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
    const tctx = c.getContext("2d")!;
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

  const blit = (ctx: CanvasRenderingContext2D, c: HTMLCanvasElement, t: TileSpot) =>
    ctx.drawImage(c, GUT * tileDpr, GUT * tileDpr, TILE * tileDpr, TILE * tileDpr, t.x, t.y, t.w, t.h);

  /** Draws the ground under the view; false when tiles are still missing (the caller draws again next frame). */
  function ground(ctx: CanvasRenderingContext2D): boolean {
    ctx.fillStyle = pal.water; ctx.fillRect(0, 0, W, H);
    const tz = tileZoom(view.z), spots = tilesFor(view, W, H, tz, dpr), key = (z: number, x: number, y: number) => `${z}/${x}/${y}`;
    const missing = spots.filter(t => !tiles.has(key(tz, t.tx, t.ty)));
    // a zoom step with tiles still to paint: the last complete step stands in under it
    if (missing.length && shownTz !== tz && !Number.isNaN(shownTz))
      for (const t of tilesFor(view, W, H, shownTz, dpr)) { const old = tiles.get(key(shownTz, t.tx, t.ty)); if (old) blit(ctx, old.cv, t); }
    // paint missing tiles for up to 8 ms (one at least), the middle of the screen first; all of them when nothing
    // stands in yet (the map just opened), so it never appears in pieces
    const t0 = performance.now(), budget = Number.isNaN(shownTz) ? Infinity : 8;
    missing.sort((a, b) => Math.hypot(a.x + a.w / 2 - W / 2, a.y + a.h / 2 - H / 2) - Math.hypot(b.x + b.w / 2 - W / 2, b.y + b.h / 2 - H / 2));
    let left = missing.length;
    for (const t of missing) {
      if (left < missing.length && performance.now() - t0 > budget) break;
      tiles.set(key(tz, t.tx, t.ty), { cv: paintTile(t.tx, t.ty, tz), used: frame }); left--;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1;
    ctx.imageSmoothingQuality = "medium";
    for (const t of spots) { const k = tiles.get(key(tz, t.tx, t.ty)); if (k) { k.used = frame; blit(ctx, k.cv, t); } }
    if (!left) shownTz = tz;
    // never fewer than the view needs twice over: on a wide screen a smaller cache drops tiles it just drew and repaints them every frame
    const keep = Math.max(TILES_KEPT, 2 * spots.length);
    if (tiles.size > keep) {
      const old = [...tiles.entries()].sort((a, b) => a[1].used - b[1].used);
      for (const [k] of old.slice(0, tiles.size - keep)) tiles.delete(k);
    }
    return !left;
  }

  function draw() {
    if (!cv || !W || !H) return;
    const t0 = performance.now();
    if (!fitted && (pts || total === 0)) fit();
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    frame++;
    // sea and land in the technique of the style on screen (lib/map-paint.ts), from tiles
    const complete = ground(ctx);
    const brush: Brush = { ctx, dpr, W, H, view, pal }, paint = MAP[technique(look).map];
    // the photos
    hits = [];
    const taken: Box[] = [{ x0: W - 67, y0: 0, x1: W, y1: 170 }];
    if (pts && pts.n) {
      const r = cluster(pts, view, W, H, 56, next, true); next = r.next;
      const cs = r.clusters.sort((a, b) => a.n - b.n);
      ctx.font = "650 11px system-ui, sans-serif"; ctx.textBaseline = "alphabetic";
      for (const c of cs) {
        if (c.sx < -40 || c.sx > W + 40 || c.sy < -40 || c.sy > H + 40) continue;
        const R = bouquetRadius(c.n), seed = pts.ids[c.head], mem = c.n > 1 ? members(c, next) : [c.head];
        const colour = (i: number) => { const raw = pts!.color[i < 0 ? c.head : mem[Math.min(mem.length - 1, i)]]; return lifted.get(raw) ?? (lifted.set(raw, lift(raw)), lifted.get(raw)!); };
        paint.photo(brush, c.sx, c.sy, R, c.n, seed, colour);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const box = { x0: c.sx - R - 3, y0: c.sy - R * 0.8 - 3, x1: c.sx + R + 3, y1: c.sy + R * 0.8 + 3 };
        if (c.n > 1) {
          const t = c.n.toLocaleString("de-DE"), tw = ctx.measureText(t).width;
          const tx = c.sx + R * .46, ty = c.sy + R * .62;
          ctx.beginPath(); ctx.roundRect(tx - 5, ty - 10, tw + 10, 19, 9.5);
          ctx.fillStyle = pal.ink; ctx.fill(); ctx.strokeStyle = pal.paper; ctx.lineWidth = 1.5; ctx.stroke();
          ctx.fillStyle = pal.paper; ctx.fillText(t, tx, ty + 3.5);
          box.x1 = Math.max(box.x1, tx + tw + 6); box.y1 = Math.max(box.y1, ty + 11);
        }
        taken.push(box); hits.push({ x: c.sx, y: c.sy, r: Math.max(R + 4, 12), c });
      }
    }
    // the names, the bigger places first; one that would overlap something drawn is left out
    if (places) {
      ctx.lineJoin = "round"; ctx.textAlign = "center";
      for (const p of [...places].sort((a, b) => b.count - a.count)) {
        if (!Number.isFinite(p.lon) || !Number.isFinite(p.lat)) continue;
        const x = (wx(p.lon) - (view.cx - W / 2 / worldSize(view.z))) * worldSize(view.z), y = (wy(p.lat) - (view.cy - H / 2 / worldSize(view.z))) * worldSize(view.z);
        if (x < -60 || x > W + 60 || y < -30 || y > H + 30) continue;
        const size = 14 + Math.min(5, Math.log2(p.count + 1));
        ctx.font = `${size}px ${font}`;
        const tw = ctx.measureText(p.name).width, hh = size + 2;
        const at = freeSpot([
          { x0: x - tw / 2 - 2, y0: y + 16, x1: x + tw / 2 + 2, y1: y + 16 + hh },
          { x0: x - tw / 2 - 2, y0: y - 16 - hh, x1: x + tw / 2 + 2, y1: y - 16 },
          { x0: x - tw / 2 - 2, y0: y - 34 - hh, x1: x + tw / 2 + 2, y1: y - 34 },
          { x0: x - tw / 2 - 2, y0: y + 38, x1: x + tw / 2 + 2, y1: y + 38 + hh },
          { x0: x + 46, y0: y - hh / 2, x1: x + 50 + tw, y1: y + hh / 2 },
          { x0: x - 50 - tw, y0: y - hh / 2, x1: x - 46, y1: y + hh / 2 },
        ].filter(box => box.x0 > 3 && box.y0 > 3 && box.x1 < W - 3 && box.y1 < H - 3), taken);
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
    if (!complete) redraw();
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
    const idx = members(c, next!), ids = idx.map(i => pts!.ids[i]).sort((a, b) => b - a);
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
    api<MapOut>("/api/map").then(m => { if (dead) return; pts = toPoints(m); total = m.ids.length; fitted = touched; redraw(); }).catch(() => { if (!dead) { failed = true; total = 0; } });
    fetch("/geo/land.bin").then(r => (r.ok ? r.arrayBuffer() : Promise.reject())).then(b => { if (dead) return; land = openLand(b); forget(); redraw(); }).catch(() => {});
    return () => { dead = true; };
  });
  $effect(() => { places; redraw(); });
  $effect(() => {
    if (!wrap || !cv) return;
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
    return () => { ro.disconnect(); mo.disconnect(); mq.removeEventListener("change", light); cv?.removeEventListener("wheel", wheel); cancelAnimationFrame(raf); dirty = false; };
  });
</script>
<div class="karte" bind:this={wrap}>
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
