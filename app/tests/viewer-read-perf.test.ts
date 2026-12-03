// The speed rules of docs/viewer.md for the readers: a first screen almost at once, the whole file in seconds, memory compact.
import { expect, test } from "bun:test";
import { bigXlsx, bytesOf, longDocx } from "../tools/viewer-fixtures";
import { openDocx } from "../viewer/read/docx";
import { openXlsx } from "../viewer/read/xlsx";

test("200,000 x 12 xlsx: first rows under 150 ms, whole sheet under 6 s, lookups right", async () => {
  const z = bigXlsx(200_000);
  const src = bytesOf(z);
  const t0 = performance.now();
  const wb = await openXlsx(src);
  let first = -1, firstRows = 0, calls = 0, lastDone = false;
  const sh = await wb.load(0, s => { if (first < 0) { first = performance.now() - t0; firstRows = s.rows; } calls++; lastDone = s.done; });
  const total = performance.now() - t0;
  console.log(`xlsx 200000x12 (${(z.length / 1e6).toFixed(1)} MB zip): first callback ${first.toFixed(1)} ms with ${firstRows} rows, ${calls} callbacks, total ${total.toFixed(0)} ms`);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(first).toBeLessThan(150);
  expect(firstRows).toBeGreaterThanOrEqual(60);
  expect(total).toBeLessThan(6000);
  expect(lastDone).toBe(true);
  expect(sh.rows).toBe(200_000);
  expect(sh.cols).toBe(12);
  expect(sh.frozen).toEqual({ rows: 1, cols: 0 });
  expect(sh.merges).toEqual([{ r0: 2, c0: 5, r1: 3, c1: 6 }]);
  // the generator: row r (1-based), column c: k = c % 5, text (r*7+c) % 5000, int r*3+c, decimal r*1.37+c, date 44000+r%1000, percent (r%100)/100
  const cellAt = (row0: number, c: number) => sh.cell(row0, c)!;
  expect(cellAt(0, 0).v).toBe("Größe & Maße <0> Müller-Straße 0");
  expect(cellAt(0, 0).s).toBeGreaterThan(0); // the bold header
  for (const row0 of [1, 99_999, 100_000, 199_999]) {
    const r = row0 + 1;
    expect(cellAt(row0, 1).n).toBe(r * 3 + 1);
    expect(cellAt(row0, 1).v).toBe(String(r * 3 + 1));
    expect(cellAt(row0, 0).v).toBe(`Größe & Maße <${(r * 7) % 5000}> Müller-Straße ${((r * 7) % 5000) % 97}`);
    expect(cellAt(row0, 3).n).toBe(44000 + (r % 1000));
    expect(cellAt(row0, 3).v).toMatch(/^\d\d\.\d\d\.\d{4}$/);
    expect(cellAt(row0, 4).v).toBe(((r % 100)).toFixed(0) + ",00%");
    expect(cellAt(row0, 2).n).toBeCloseTo(Number((r * 1.37 + 2).toFixed(4)), 6);
    expect(cellAt(row0, 11).n).toBe(r * 3 + 11);
  }
  expect(sh.cell(200_000, 0)).toBeNull();
  expect(sh.cell(5, 12)).toBeNull();
  // lookups stay cheap: 100,000 random cells
  const t1 = performance.now();
  let n = 0;
  for (let i = 0; i < 100_000; i++) if (sh.cell((i * 7919) % 200_000, i % 12)) n++;
  const lk = performance.now() - t1;
  console.log(`100000 random cell() calls: ${lk.toFixed(0)} ms`);
  expect(n).toBe(100_000);
  expect(lk).toBeLessThan(1500);
  // ranged reads: the file is read in pieces of at most 1 MiB, never whole
  expect(src.reads).toBeGreaterThan(10);
}, 60_000);

test("3,000 paragraph docx: first blocks under 100 ms", async () => {
  const z = longDocx(3000), src = bytesOf(z);
  const t0 = performance.now();
  let first = -1, firstBlocks = 0, calls = 0;
  const d = await openDocx(src, x => { if (first < 0) { first = performance.now() - t0; firstBlocks = x.blocks.length; } calls++; });
  const total = performance.now() - t0;
  console.log(`docx 3000 paragraphs: first callback ${first.toFixed(1)} ms with ${firstBlocks} blocks, ${calls} callbacks, total ${total.toFixed(0)} ms`);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(first).toBeLessThan(100);
  expect(firstBlocks).toBeGreaterThanOrEqual(40);
  expect(d.done).toBe(true);
  expect(d.blocks.length).toBe(3540);
  expect(d.outline.length).toBe(120);
  expect(d.outline[0]).toEqual({ level: 1, text: "Kapitel 1: Übersicht & Ziele", block: 1 });
  expect(d.blocks.filter(b => b.t === "img").length).toBe(1);
  expect(d.blocks.filter(b => b.t === "table").length).toBe(1);
});
