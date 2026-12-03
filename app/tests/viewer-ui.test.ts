import { test, expect } from "bun:test";
import { BlockCache, BLOCK } from "../viewer/ui/blockcache";
import { mapKey } from "../viewer/ui/keys";
import { Axis, colName, hit, reveal, scrollScale, stripRange, visible, MAXPX, type Layout } from "../viewer/ui/gridmath";

test("keys: the table of docs/viewer.md", () => {
  expect(mapKey({ key: "ArrowRight" })).toEqual({ cmd: "right", shift: false });
  expect(mapKey({ key: "ArrowLeft", shift: true })).toEqual({ cmd: "left", shift: true });
  expect(mapKey({ key: "G" })?.cmd).toBe("lichttisch");
  expect(mapKey({ key: "g" })?.cmd).toBe("lichttisch");
  expect(mapKey({ key: "f", meta: true })?.cmd).toBe("find");
  expect(mapKey({ key: "f", ctrl: true })?.cmd).toBe("find");
  expect(mapKey({ key: "c", meta: true })?.cmd).toBe("copy");
  expect(mapKey({ key: " " })?.cmd).toBe("original");
  expect(mapKey({ key: "Space" })?.cmd).toBe("original");
  expect(mapKey({ key: "u" })?.cmd).toBe("upload");
  expect(mapKey({ key: "E" })?.cmd).toBe("edit");
  expect(mapKey({ key: "Escape" })?.cmd).toBe("escape");
  expect(mapKey({ key: "Enter" })?.cmd).toBe("enter");
  expect(mapKey({ key: "PageDown" })?.cmd).toBe("pagedown");
  // not ours
  expect(mapKey({ key: "x" })).toBeNull();
  expect(mapKey({ key: "g", alt: true })).toBeNull();
  expect(mapKey({ key: "v", meta: true })).toBeNull();
});

test("keys: typing in the find bar keeps its letters, Escape and Enter still count; copy stays native", () => {
  expect(mapKey({ key: "g", inField: true })).toBeNull();
  expect(mapKey({ key: "e", inField: true })).toBeNull();
  expect(mapKey({ key: " ", inField: true })).toBeNull();
  expect(mapKey({ key: "ArrowLeft", inField: true })).toBeNull();
  expect(mapKey({ key: "Escape", inField: true })?.cmd).toBe("escape");
  expect(mapKey({ key: "Enter", inField: true })?.cmd).toBe("enter");
  expect(mapKey({ key: "c", meta: true, inField: true })).toBeNull();
  expect(mapKey({ key: "f", meta: true, inField: true })?.cmd).toBe("find");
});

const fixed = (n: number, size: number) => { const a = new Axis(); a.extend(n, () => size); return a; };

test("grid: running offsets grow with the sheet and find the item under a position", () => {
  const a = new Axis();
  a.extend(3, i => [10, 20, 30][i]);
  expect(a.total).toBe(60);
  a.extend(5, () => 5);
  expect(a.total).toBe(70);
  expect([a.start(0), a.start(2), a.start(5)]).toEqual([0, 30, 70]);
  expect([a.indexAt(0), a.indexAt(9.9), a.indexAt(10), a.indexAt(59), a.indexAt(60), a.indexAt(500), a.indexAt(-5)]).toEqual([0, 0, 1, 2, 3, 4, 0]);
  expect(a.size(1)).toBe(20);
  const million = fixed(1_000_000, 20);
  expect(million.total).toBe(20_000_000);
  expect(million.indexAt(12_345_678)).toBe(617_283);
});

test("grid: the visible range is what the window shows, never the frozen rows, and small for 1M rows", () => {
  const rows = fixed(1_000_000, 20);
  const [a, b] = visible(rows, 4_000_000, 900);
  expect(a).toBe(200_000);
  expect(b - a).toBeLessThanOrEqual(47);
  expect(visible(rows, 0, 900, 2)[0]).toBe(2); // two frozen rows
  expect(visible(new Axis(), 0, 900)).toEqual([0, 0]);
  expect(visible(rows, 0, 0)).toEqual([0, 0]);
});

function layout(over: Partial<Layout> = {}): Layout {
  return { headW: 40, headH: 24, fr: 0, fc: 0, frozenW: 0, frozenH: 0, sx: 0, sy: 0, cols: fixed(50, 100), rows: fixed(1000, 20), ...over };
}

test("grid: which cell a pixel is, with scrolling, headers and frozen panes", () => {
  const L = layout({ sx: 250, sy: 100 });
  expect(hit(L, 10, 10)).toEqual({ r: -1, c: -1 });
  expect(hit(L, 100, 10)).toEqual({ r: -1, c: 3 }); // x 100 - 40 + 250 = 310
  expect(hit(L, 10, 50)).toEqual({ r: 6, c: -1 }); // y 50 - 24 + 100 = 126
  expect(hit(L, 100, 50)).toEqual({ r: 6, c: 3 });
  const F = layout({ fr: 2, fc: 1, frozenW: 100, frozenH: 40, sx: 250, sy: 100 });
  expect(hit(F, 60, 30)).toEqual({ r: 0, c: 0 }); // inside the frozen corner
  expect(hit(F, 60, 80)).toEqual({ r: 7, c: 0 }); // frozen column, scrolled rows: y 80 - 24 + 100 = 156
  expect(hit(F, 200, 30)).toEqual({ r: 0, c: 4 }); // frozen rows, scrolled columns: x 200 - 40 + 250 = 410
  expect(hit(L, 100, 24 + 20 * 1000)).toBeNull(); // below the last row
});

test("grid: revealing a cell scrolls the least that shows it", () => {
  const L = layout({ sx: 0, sy: 0 });
  expect(reveal(L, 3, 2, 400, 300)).toEqual({ sx: 0, sy: 0 }); // already there
  expect(reveal(L, 100, 2, 400, 300)).toEqual({ sx: 0, sy: 100 * 20 + 20 - 300 + 24 });
  expect(reveal(L, 0, 20, 400, 300).sx).toBe(2100 - 400 + 40);
  const F = layout({ fr: 1, fc: 1, frozenW: 100, frozenH: 20, sx: 500, sy: 500 });
  expect(reveal(F, 0, 0, 400, 300)).toEqual({ sx: 500, sy: 500 }); // frozen cells never scroll
  expect(reveal(F, 2, 2, 400, 300)).toEqual({ sx: 100, sy: 20 }); // scrolled back until the cell is next to the frozen part
});

test("grid: column letters and the scaled scroll bar for a huge sheet", () => {
  expect([0, 1, 25, 26, 27, 701, 702].map(colName)).toEqual(["A", "B", "Z", "AA", "AB", "ZZ", "AAA"]);
  expect(scrollScale(20_000_000, 900)).toBe(1);
  const s = scrollScale(60_000_000, 900);
  expect(s).toBeGreaterThan(1);
  expect(MAXPX * s - 900 * s).toBeCloseTo(60_000_000 - 900, -2); // the end of the scroll bar is the end of the sheet
});

test("strip: a folder of 50 000 files makes a few dozen tiles", () => {
  const [a, b] = stripRange(31_000, 1200, 50_000, 62);
  expect(a).toBe(Math.floor(31_000 / 62) - 4);
  expect(b - a).toBeLessThan(40);
  expect(stripRange(0, 1200, 3, 62)).toEqual([0, 3]);
  expect(stripRange(0, 1200, 0, 62)).toEqual([0, 0]);
  expect(stripRange(10_000_000, 1200, 100, 62)[1]).toBe(100);
});

function source(n: number) {
  const data = new Uint8Array(n).map((_, i) => (i * 7 + (i >> 8)) & 255);
  const calls: [number, number, number][] = [];
  const cache = new BlockCache(async (i, o, l) => { calls.push([i, o, l]); await Promise.resolve(); return data.slice(o, o + l); });
  return { data, calls, cache };
}

test("bridge cache: reads come back exact, across blocks, and repeats cost no request", async () => {
  const n = BLOCK * 3 + 12345, { data, calls, cache } = source(n);
  const off = BLOCK - 50, got = await cache.read(0, n, off, 200);
  expect(got).toEqual(data.slice(off, off + 200));
  expect(calls).toEqual([[0, 0, 2 * BLOCK]]); // both blocks in one request
  await cache.read(0, n, 10, 100); await cache.read(0, n, BLOCK + 5, 100);
  expect(calls.length).toBe(1);
  // the tail is cut at the end of the file
  const tail = await cache.read(0, n, n - 10, 1000);
  expect(tail).toEqual(data.slice(n - 10));
  expect(calls.at(-1)).toEqual([0, 3 * BLOCK, 12345]);
  expect((await cache.read(0, n, n, 5)).length).toBe(0);
});

test("bridge cache: concurrent reads of one block share a request, and the LRU stays under its cap", async () => {
  const n = BLOCK * 10, { calls, cache } = source(n);
  await Promise.all([cache.read(0, n, 5, 10), cache.read(0, n, 100, 10), cache.read(0, n, 200, 10)]);
  expect(calls.length).toBe(1);
  const small = new BlockCache(async (_i, _o, l) => new Uint8Array(l), BLOCK * 3);
  for (let b = 0; b < 10; b++) await small.read(1, n, b * BLOCK, 10);
  expect(small.bytes).toBeLessThanOrEqual(BLOCK * 3);
  expect(small.blocks).toBe(3);
  // a big read through a tiny cache still returns every byte
  const big = await small.read(1, n, 0, BLOCK * 6);
  expect(big.length).toBe(BLOCK * 6);
});

import { splitTables, splitRow } from "../viewer/ui/mdtable";
test("markdown tables are cut out of the source, code fences and plain pipes are left alone", () => {
  expect(splitRow("| a | b \\| c |")).toEqual(["a", "b | c"]);
  const segs = splitTables(["# T", "", "| a | b |", "|:--|--:|", "| 1 | 2 |", "| 3 |", "", "text"]);
  expect(segs.map(s => s.t)).toEqual(["md", "table", "md"]);
  const t = segs[1] as Extract<(typeof segs)[number], { t: "table" }>;
  expect(t.head).toEqual(["a", "b"]);
  expect(t.align).toEqual(["left", "right"]);
  expect(t.rows).toEqual([["1", "2"], ["3"]]);
  expect(splitTables(["```", "| a | b |", "|--|--|", "```"]).map(s => s.t)).toEqual(["md"]);
  expect(splitTables(["a | b", "no separator"]).map(s => s.t)).toEqual(["md"]);
});
