// Die Karte, the pure part: projection, views, the land file, the world grid of dabs, clustering, labels.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as M from "../client/lib/map";
import { encodeLevel, simplifyRing, TOLERANCES } from "../tools/build-geo";

const LAND = join(import.meta.dir, "../vendor/geo/land.bin");

test("a town across a cell corner gets one marker until zoom separates the photos", () => {
  const p = M.toPoints({ ids: [1, 2, 3, 4], lat: [.01, .01, -.01, -.01], lon: [-.01, .01, -.01, .01], color: Array(4).fill("#648892") });
  const levels = M.markLevels(p);
  expect(levels[8]).toHaveLength(1);
  expect(M.members(levels[8][0]).sort()).toEqual([0, 1, 2, 3]);
  const wide = M.markLevels(M.toPoints({ ids: [1, 2, 3, 4], lat: [.05, .05, -.05, -.05], lon: [-.05, .05, -.05, .05], color: Array(4).fill("#648892") }));
  expect(wide[8]).toHaveLength(1); expect(wide[M.MAX_Z]).toHaveLength(4);
});

describe("projection and views", () => {
  test("Web Mercator round trip, equator and date line", () => {
    expect(M.wx(-180)).toBe(0); expect(M.wx(180)).toBe(1); expect(M.wy(0)).toBeCloseTo(0.5, 12);
    for (const [lat, lon] of [[35.9, 14.5], [48.14, 11.57], [-33.9, 151.2], [64, -21]]) { expect(M.latOf(M.wy(lat))).toBeCloseTo(lat, 8); expect(M.lonOf(M.wx(lon))).toBeCloseTo(lon, 8); }
    expect(M.wy(90)).toBeGreaterThanOrEqual(0); expect(M.wy(-90)).toBeLessThanOrEqual(1);   // the poles clamp
  });
  test("zoomAt keeps the point under the cursor", () => {
    const v = { cx: 0.54, cy: 0.39, z: 6 }, W = 1000, H = 600, px = 700, py = 200;
    const z = M.zoomAt(v, 3, px, py, W, H), S0 = M.worldSize(v.z), S1 = M.worldSize(z.z);
    expect(v.cx + (px - W / 2) / S0).toBeCloseTo(z.cx + (px - W / 2) / S1, 9);
    expect(v.cy + (py - H / 2) / S0).toBeCloseTo(z.cy + (py - H / 2) / S1, 9);
  });
  test("a view never leaves the world and never zooms past its limits", () => {
    const v = M.panBy({ cx: 0.5, cy: 0.5, z: 5 }, 1e9, 1e9, 800, 600), S = M.worldSize(5);
    expect(v.cx - 400 / S).toBeGreaterThanOrEqual(-1e-12); expect(v.cy - 300 / S).toBeGreaterThanOrEqual(-1e-12);
    expect(M.zoomAt({ cx: 0.5, cy: 0.5, z: 5 }, 99, 0, 0, 800, 600).z).toBe(M.MAX_Z);
    expect(M.zoomAt({ cx: 0.5, cy: 0.5, z: 5 }, -99, 0, 0, 800, 600).z).toBeCloseTo(M.minZoom(600), 9);
  });
  test("fitting one place stops at a city-wide view; many places fit with padding", () => {
    const one = M.fitBox({ x0: M.wx(14.5), y0: M.wy(35.9), x1: M.wx(14.5), y1: M.wy(35.9) }, 1000, 600);
    expect(one.z).toBe(M.FIT_MAX_Z);
    const b = { x0: M.wx(11.5), y0: M.wy(48.2), x1: M.wx(14.6), y1: M.wy(35.8) }, v = M.fitBox(b, 1000, 600), S = M.worldSize(v.z);
    expect((b.x1 - b.x0) * S).toBeLessThan(1000); expect((b.y1 - b.y0) * S).toBeLessThan(600);
  });
  test("the level of detail follows the zoom", () => {
    const ls = [0, 3, 5, 6, 9, 12].map(z => M.levelFor(z));
    expect(ls).toEqual([...ls].sort((a, b) => a - b)); expect(ls[0]).toBe(0); expect(ls.at(-1)).toBe(3);
  });
});

describe("the land file", () => {
  const bin = readFileSync(LAND), land = M.openLand(bin);
  test("is the file the README names", () => {
    const readme = readFileSync(join(import.meta.dir, "../vendor/geo/README.md"), "utf8");
    expect(readme).toContain(createHash("sha256").update(bin).digest("hex"));
    expect(readme).toContain(String(bin.length));
    expect(bin.length).toBeLessThan(4e6);
  });
  test("four levels, each coarser than the next, and no level drops a ring", () => {
    expect(land.levels).toBe(4); expect(new Set(land.counts).size).toBe(1);
    const pts = [0, 1, 2, 3].map(i => M.level(land, i).pts.length);
    expect(pts[0]).toBeLessThan(pts[1]); expect(pts[1]).toBeLessThan(pts[2]); expect(pts[2]).toBeLessThan(pts[3]);
  });
  test("Malta and Munich: Malta is land at every level, Munich is inland, the sea off Malta is not", () => {
    const inside = (lv: M.Level, lon: number, lat: number) => {
      const x = M.wx(lon), y = M.wy(lat); let n = 0;
      for (let r = 0; r < lv.n; r++) {
        if (x < lv.box[r * 4] || x > lv.box[r * 4 + 2] || y < lv.box[r * 4 + 1] || y > lv.box[r * 4 + 3]) continue;
        let c = false;
        for (let i = lv.start[r], j = lv.start[r + 1] - 1; i < lv.start[r + 1]; j = i++) {
          const xi = lv.pts[2 * i], yi = lv.pts[2 * i + 1], xj = lv.pts[2 * j], yj = lv.pts[2 * j + 1];
          if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
        }
        if (c) n++;
      }
      return n % 2 === 1;
    };
    for (const i of [0, 1, 2, 3]) { const lv = M.level(land, i); expect(inside(lv, 14.4, 35.92)).toBe(true); expect(inside(lv, 11.57, 48.14)).toBe(true); expect(inside(lv, 14.9, 35.5)).toBe(false); expect(inside(lv, 5, 40)).toBe(false); }
  });
  test("decoding round-trips a small file made by the builder (1e-5 degree)", () => {
    const sq: [number, number][] = [[10, 40], [10.5, 40], [10.5, 40.4], [10, 40.4], [10, 40]], tiny: [number, number][] = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0]];
    const lv = TOLERANCES.map(t => encodeLevel([sq, tiny], t));
    expect(lv.map(l => l.count)).toEqual([2, 2, 2, 2]);   // the tiny ring is kept at every level
    const head: number[] = [0x4d, 0x4c, 0x4e, 0x44, 1, lv.length], v = (n: number) => { while (n >= 128) { head.push((n & 127) | 128); n = Math.floor(n / 128); } head.push(n); };
    for (const l of lv) { v(l.count); v(l.bytes.length); }
    const out = new Uint8Array(head.length + lv.reduce((a, l) => a + l.bytes.length, 0)); out.set(head); let o = head.length; for (const l of lv) { out.set(l.bytes, o); o += l.bytes.length; }
    const l3 = M.level(M.openLand(out), 3);
    expect(l3.n).toBe(2); expect(l3.pts[0]).toBeCloseTo(M.wx(10), 7); expect(l3.pts[1]).toBeCloseTo(M.wy(40), 7); expect(l3.start[2] - l3.start[1]).toBe(4);
    expect(l3.box[0]).toBeLessThanOrEqual(M.wx(10)); expect(l3.box[2]).toBeGreaterThanOrEqual(M.wx(10.5));
  });
  test("Douglas-Peucker keeps corners and drops what lies within the tolerance", () => {
    const ring: [number, number][] = [[0, 0], [1, 0.001], [2, 0], [2, 2], [0, 2], [0, 0]];
    const s = simplifyRing(ring, 0.01)!;
    expect(s.length).toBe(5); expect(s).not.toContainEqual([1, 0.001]);
  });
  test("a tiny island ring survives every level: its original points if 8 or fewer, else its four extreme points", () => {
    const tri: [number, number][] = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0]];
    const round: [number, number][] = Array.from({ length: 41 }, (_, i) => [0.002 * Math.cos((i / 40) * 2 * Math.PI), 0.002 * Math.sin((i / 40) * 2 * Math.PI)]);
    round[40] = round[0];
    for (const t of TOLERANCES) {
      expect(simplifyRing(tri, t)).toEqual(tri);
      const r = simplifyRing(round, t);
      expect(r.length).toBeGreaterThanOrEqual(4); expect(r[0]).toEqual(r.at(-1)!);
      if (t >= 0.01) { expect(r.length).toBe(5); const xs = r.map(p => p[0]), ys = r.map(p => p[1]); expect(Math.max(...xs)).toBeCloseTo(0.002, 9); expect(Math.min(...ys)).toBeCloseTo(-0.002, 9); }
    }
  });
  test("lift: no black, hue and saturation kept", () => {
    expect(M.lift("#808080")).toBe("#808080"); expect(M.lift("#000000")).toBe("#595959");
    const c = M.lift("#200808"), v = Math.max(...[1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))) / 255;
    expect(v).toBeGreaterThanOrEqual(0.34); expect(c.slice(3, 5)).toBe(c.slice(5, 7)); expect(parseInt(c.slice(1, 3), 16)).toBeGreaterThan(parseInt(c.slice(3, 5), 16));
  });
});

describe("the world grid of dabs", () => {
  const W = 800, H = 500;
  const collect = (v: M.View, salt = 1) => { const out = new Map<string, number[]>(); const S = M.worldSize(v.z); M.eachDab(v, W, H, 40, salt, 2.2, (sx, sy, a, b, c, d, cell, h) => out.set(String(h), [v.cx - W / 2 / S + sx / S, v.cy - H / 2 / S + sy / S, a, b, c, d, cell / S])); return out; };
  test("a dab stays where it is while the view pans (same world position and look)", () => {
    const a = collect({ cx: 0.54, cy: 0.39, z: 9 }), b = collect({ cx: 0.5404, cy: 0.3902, z: 9 });
    let shared = 0;
    for (const [k, v] of a) { const w = b.get(k); if (!w) continue; shared++; v.forEach((x, i) => expect(w[i]).toBeCloseTo(x, 12)); }
    expect(shared).toBeGreaterThan(a.size * 0.8);
  });
  test("screen density stays within a factor of 3 over every zoom (cells are powers of two: area varies 2x, plus the border cells)", () => {
    const counts: number[] = [];
    for (let z = 4; z <= 14; z += 0.25) { let n = 0; M.eachDab({ cx: 0.54, cy: 0.39, z }, W, H, 40, 1, 2, () => n++); counts.push(n); }
    expect(Math.max(...counts) / Math.min(...counts)).toBeLessThan(3);
  });
  test("is deterministic and every value is in [0, 1)", () => {
    expect([...collect({ cx: 0.3, cy: 0.4, z: 7 })]).toEqual([...collect({ cx: 0.3, cy: 0.4, z: 7 })]);
    for (const v of collect({ cx: 0.3, cy: 0.4, z: 7 }).values()) for (const x of v.slice(2, 6)) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(1); }
  });
});

describe("tiles of the ground", () => {
  const W = 393, H = 560;
  // which screen pixel rows and columns no tile covers, at device resolution
  const gaps = (v: M.View, dpr: number) => {
    const t = M.tilesFor(v, W, H, M.tileZoom(v.z), dpr), cols = new Uint8Array(Math.ceil(W * dpr)), rows = new Uint8Array(Math.ceil(H * dpr));
    for (const s of t) {
      for (let x = Math.max(0, Math.round(s.x * dpr)); x < Math.min(cols.length, Math.round((s.x + s.w) * dpr)); x++) cols[x] = 1;
      for (let y = Math.max(0, Math.round(s.y * dpr)); y < Math.min(rows.length, Math.round((s.y + s.h) * dpr)); y++) rows[y] = 1;
    }
    return { t, holes: cols.indexOf(0) + rows.indexOf(0) + 2 };
  };
  test("cover the screen without a gap of a device pixel, at every zoom and pixel ratio", () => {
    for (const dpr of [1, 2, 2.75, 3]) for (let z = 2; z <= 11; z += 0.13) {
      const v = M.clampView({ cx: 0.54, cy: 0.31, z }, W, H);
      expect(gaps(v, dpr).holes).toBe(0);
    }
  });
  test("neighbours meet exactly: one tile ends where the next begins", () => {
    const { t } = gaps({ cx: 0.561, cy: 0.294, z: 3.31 }, 2.75);
    for (const a of t) for (const b of t) {
      if (b.tx === a.tx + 1 && b.ty === a.ty) expect(b.x).toBeCloseTo(a.x + a.w, 9);
      if (b.ty === a.ty + 1 && b.tx === a.tx) expect(b.y).toBeCloseTo(a.y + a.h, 9);
    }
  });
  test("are shown at most 2^0.25 off their painted size, and move with the map", () => {
    for (let z = 2; z <= 11; z += 0.07) expect(Math.abs(z - M.tileZoom(z))).toBeLessThanOrEqual(0.25 + 1e-9);
    const a = M.tilesFor({ cx: 0.54, cy: 0.39, z: 6 }, W, H, 6), b = M.tilesFor({ cx: 0.54 + 10 / M.worldSize(6), cy: 0.39, z: 6 }, W, H, 6);
    const same = b.find(s => s.tx === a[0].tx && s.ty === a[0].ty)!;
    expect(same.x).toBeCloseTo(a[0].x - 10, 9);
  });
  test("a tile's view puts its centre in the middle of the tile", () => {
    const v = M.tileView(5, 3, 3.5), S = M.worldSize(3.5);
    expect(v.cx * S - M.TILE / 2).toBeCloseTo(5 * M.TILE, 9);
    expect(v.cy * S - M.TILE / 2).toBeCloseTo(3 * M.TILE, 9);
  });
});

describe("clustering", () => {
  const mk = (n: number, around: [number, number], spread: number): M.Points => {
    let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    return M.toPoints({ ids: Array.from({ length: n }, (_, i) => i + 1), lat: Array.from({ length: n }, () => around[0] + (r() - 0.5) * spread), lon: Array.from({ length: n }, () => around[1] + (r() - 0.5) * spread), color: Array.from({ length: n }, () => "#336699") });
  };
  const all = (n: number) => Array.from({ length: n }, (_, i) => i);
  const sorted = (c: M.Cluster) => M.members(c).sort((a, b) => a - b);
  test("every photo is in exactly one mark on every level; zooming in splits marks", () => {
    const levels = M.markLevels(mk(500, [35.9, 14.5], 2));
    expect(levels).toHaveLength(M.MAX_Z + 1);
    for (const l of levels) {
      expect(l.flatMap(c => M.members(c)).sort((a, b) => a - b)).toEqual(all(500));
      for (const c of l) expect(M.members(c)).toHaveLength(c.n);
    }
    for (let z = 1; z <= M.MAX_Z; z++) expect(levels[z].length).toBeGreaterThanOrEqual(levels[z - 1].length);
    expect(levels[M.MAX_Z].length).toBeGreaterThan(levels[4].length);
  });
  test("a zoom step only splits or joins whole marks; one that does neither is the same mark", () => {
    const levels = M.markLevels(mk(800, [48.1, 11.6], 3));
    for (let z = 1; z <= M.MAX_Z; z++) {
      const above = new Map<number, M.Cluster>(); for (const c of levels[z - 1]) for (const i of M.members(c)) above.set(i, c);
      for (const c of levels[z]) {
        const parents = new Set(M.members(c).map(i => above.get(i)!));
        expect(parents.size).toBe(1);
        const [parent] = parents; if (parent.n === c.n) expect(parent).toBe(c);
      }
    }
  });
  test("a mark that grows keeps the look of its biggest part", () => {
    const levels = M.markLevels(mk(800, [48.1, 11.6], 3));
    let grown = 0;
    for (const c of levels[5]) if (c.kids.length) { grown++; const big = c.kids.reduce((a, b) => (b.n > a.n ? b : a)); expect(c.head).toBe(big.head); expect(c.picks.slice(0, big.picks.length)).toEqual(big.picks); }
    expect(grown).toBeGreaterThan(0);
    for (const l of levels) for (const c of l) { expect(c.picks).toHaveLength(Math.min(M.PICKS, c.n)); const m = sorted(c); for (const i of c.picks) expect(m).toContain(i); }
  });
  test("over a whole pinch the marks change only at whole zoom steps, and not back and forth on one", () => {
    let held = NaN, changes = 0;
    for (let z = 5; z <= 9.5; z += 0.03) { const l = M.markLevel(z, held); if (l !== held) changes++; held = l; }
    expect(changes).toBe(5);
    held = M.markLevel(7.01, 6); expect(held).toBe(6); held = M.markLevel(7.2, held); expect(held).toBe(7);
    for (const z of [6.98, 7.03, 6.95, 7.01]) expect(M.markLevel(z, held)).toBe(7);
    expect(M.markLevel(M.MAX_Z, 10)).toBe(M.MAX_Z); expect(M.markLevel(0.4)).toBe(0);
  });
  test("50 000 photos: all levels in a blink, once per library", () => {
    const p = mk(50000, [48, 12], 8), t = performance.now(), levels = M.markLevels(p), ms = performance.now() - t;
    console.log(`marks 50k: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000); expect(levels[5].reduce((a, c) => a + c.n, 0)).toBe(50000);
  });
  test("bouquets: up to 7 dabs, growing with sqrt(n), deterministic", () => {
    expect(M.bouquet(1, 5).length).toBe(1); expect(M.bouquet(3, 5).length).toBe(3); expect(M.bouquet(500, 5).length).toBe(7);
    expect(M.bouquet(40, 9)).toEqual(M.bouquet(40, 9));
    expect(M.bouquetRadius(100)).toBeGreaterThan(M.bouquetRadius(4)); expect(M.bouquetRadius(1e6)).toBeLessThanOrEqual(30);
  });
});

describe("labels", () => {
  test("a label that would overlap one already drawn is skipped, the next candidate is tried", () => {
    const taken = [{ x0: 0, y0: 0, x1: 100, y1: 20 }];
    expect(M.place([{ x0: 10, y0: 5, x1: 60, y1: 18 }], taken)).toBeNull();
    expect(M.place([{ x0: 10, y0: 5, x1: 60, y1: 18 }, { x0: 10, y0: 30, x1: 60, y1: 44 }], taken)).toEqual({ x0: 10, y0: 30, x1: 60, y1: 44 });
  });
  test("the nearest place names a cluster", () => {
    const ps = [{ name: "Valletta", lat: 35.9, lon: 14.51, count: 34 }, { name: "München", lat: 48.14, lon: 11.57, count: 4 }, { name: "Mosta", lat: 35.91, lon: 14.42, count: 18 }];
    expect(M.nearestPlace(ps, M.wx(14.45), M.wy(35.91))?.name).toBe("Mosta");
    expect(M.nearestPlace(ps, M.wx(11.6), M.wy(48.1))?.name).toBe("München");
    expect(M.nearestPlace([], 0.5, 0.5)).toBeNull();
  });
});

test("photo handoff is a bounded coordinate pair with a fixed label", () => {
  expect(M.photoPoint(45.431,12.328)).toEqual({coords:"45.431000, 12.328000",href:"geo:0,0?q=45.431000,12.328000(Monet)"});
  expect(M.photoPoint(0,-0.00000004)?.href).toContain("0.000000");
  for (const [lat,lon] of [[null,12],[44,null],[NaN,1],[1,Infinity],[95,0],[1,-183]]) {
    expect(M.photoPoint(lat,lon)).toBeNull();
  }
});
