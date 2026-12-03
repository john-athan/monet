// viewer/read/csv.ts and text.ts: delimiters, quotes with line breaks, BOM, windows-1252, 1 MiB reads, progress.
import { describe, expect, test } from "bun:test";
import { bytesOf } from "../tools/viewer-fixtures";
import { openCsv } from "../viewer/read/csv";
import { openText } from "../viewer/read/text";
import type { Sheet } from "../viewer/types";

const enc = new TextEncoder();
const csv = (s: string | Uint8Array, name = "a.csv", cb?: (s: Sheet) => void) => openCsv(bytesOf(typeof s === "string" ? enc.encode(s) : s), name, cb);
const row = (sh: Sheet, r: number) => Array.from({ length: sh.cols }, (_, c) => sh.cell(r, c)?.v ?? null);

describe("openCsv", () => {
  test("comma, semicolon and tab are detected from the first line; .tsv is tab", async () => {
    expect(row(await csv("a,b,c\n1,2,3\n"), 1)).toEqual(["1", "2", "3"]);
    expect(row(await csv("a;b;c\n1,5;2;3\n"), 1)).toEqual(["1,5", "2", "3"]);
    expect(row(await csv("a\tb\tc\n1\t2\t3\n"), 1)).toEqual(["1", "2", "3"]);
    expect(row(await csv("a,b;c\n1,2;3\n", "x.tsv"), 0)).toEqual(["a,b;c"]);
    expect(row(await csv("a\tb\n1\t2", "X.TSV"), 1)).toEqual(["1", "2"]);
  });
  test("quotes with commas, doubled quotes and line breaks; CRLF; no final newline; empty cells are null", async () => {
    const sh = await csv('name,note\r\n"Müller, Hans","sagt ""hallo""\nund tschüss"\r\n,leer\r\nletzte,Zeile');
    expect(sh.rows).toBe(4);
    expect(row(sh, 1)).toEqual(["Müller, Hans", 'sagt "hallo"\nund tschüss']);
    expect(sh.cell(2, 0)).toBeNull();
    expect(sh.cell(2, 1)!.v).toBe("leer");
    expect(row(sh, 3)).toEqual(["letzte", "Zeile"]);
  });
  test("UTF-8 with and without BOM, windows-1252 fallback", async () => {
    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...enc.encode("Größe;Maß\nä;ö\n")]);
    expect(row(await csv(bom), 0)).toEqual(["Größe", "Maß"]);
    expect(row(await csv("Größe;Maß\n"), 0)).toEqual(["Größe", "Maß"]);
    const cp = Uint8Array.from([...enc.encode("Name;Stra"), 0xdf, ...enc.encode("e\nM"), 0xfc, ...enc.encode("ller;"), 0x80, ...enc.encode("\n")]);
    expect(row(await csv(cp), 0)).toEqual(["Name", "Straße"]);
    expect(row(await csv(cp), 1)).toEqual(["Müller", "€"]);
  });
  test("a number written as text is right aligned (style 1) with n; ids with leading zeros stay text", async () => {
    const sh = await csv("a;b;c;d;e;f\n12;-3,5;1.234,56;007;1,5e3;abc\n");
    const s = (c: number) => sh.cell(1, c)!;
    expect([s(0).n, s(1).n, s(2).n]).toEqual([12, -3.5, 1234.56]);
    expect([s(0).s, s(1).s, s(2).s]).toEqual([1, 1, 1]);
    expect(s(0).v).toBe("12");
    expect(s(2).v).toBe("1.234,56");
    for (const c of [3, 4, 5]) { expect(s(c).n).toBeUndefined(); expect(s(c).s).toBeUndefined(); }
    expect(sh.styles[0]).toEqual({});
    expect(sh.styles[1]).toEqual({ align: "right" });
  });
  test("column widths come from the first 200 rows: chars * 7 + 16, between 48 and 360; default size otherwise", async () => {
    const lines = ["a;" + "x".repeat(20) + ";" + "y".repeat(100)];
    for (let i = 0; i < 300; i++) lines.push(`${i};k;${i === 250 ? "z".repeat(200) : "w"}`);
    const sh = await csv(lines.join("\n"));
    expect(sh.colWidth(0)).toBe(48);
    expect(sh.colWidth(1)).toBe(20 * 7 + 16);
    expect(sh.colWidth(2)).toBe(360);
    expect(sh.colWidth(9)).toBe(64);
    expect(sh.rowHeight(0)).toBe(20);
    expect(sh.frozen).toEqual({ rows: 0, cols: 0 });
    expect(sh.merges).toEqual([]);
    expect(sh.name).toBe("a.csv");
  });
  test("several 1 MiB reads, a line cut at the boundary, progress contract", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 90_000; i++) lines.push(`${i};Zeile ${i} mit Umlauten äöü;${(i * 1.5).toFixed(2).replace(".", ",")}`);
    const bytes = enc.encode(lines.join("\n") + "\n");
    expect(bytes.length).toBeGreaterThan(2 << 20);
    const src = bytesOf(bytes), seen: { rows: number; done: boolean }[] = [];
    const sh = await openCsv(src, "gross.csv", s => seen.push({ rows: s.rows, done: s.done }));
    expect(src.reads).toBeGreaterThanOrEqual(3);
    expect(sh.rows).toBe(90_000);
    expect(row(sh, 89_999)).toEqual(["89999", "Zeile 89999 mit Umlauten äöü", "134998,50"]);
    expect(row(sh, 45_000)).toEqual(["45000", "Zeile 45000 mit Umlauten äöü", "67500,00"]);
    expect(seen[0].rows).toBeGreaterThanOrEqual(60);
    expect(seen.filter(x => x.done).length).toBe(1);
    expect(seen[seen.length - 1].done).toBe(true);
    expect(sh.done).toBe(true);
  });
  test("empty file, only a header, abort", async () => {
    const e = await csv("");
    expect(e.rows).toBe(0);
    expect(e.done).toBe(true);
    expect((await csv("a;b\n")).rows).toBe(1);
    await expect(openCsv(bytesOf(enc.encode("a;b\n1;2\n")), "x.csv", undefined, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("openText", () => {
  const text = (s: string | Uint8Array, cb?: (d: { lines: string[]; done: boolean }) => void) => openText(bytesOf(typeof s === "string" ? enc.encode(s) : s), cb);
  test("lines for LF, CRLF and CR; a final newline adds no empty line; an empty line in the middle stays", async () => {
    expect((await text("a\nb\r\nc\rd\n\ne\n")).lines).toEqual(["a", "b", "c", "d", "", "e"]);
    expect((await text("ohne Ende")).lines).toEqual(["ohne Ende"]);
    expect((await text("")).lines).toEqual([]);
    expect((await text("\n")).lines).toEqual([""]);
  });
  test("BOM, windows-1252, and a CRLF that straddles two 1 MiB reads", async () => {
    expect((await text(Uint8Array.from([0xef, 0xbb, 0xbf, ...enc.encode("Ä\nB")]))).lines).toEqual(["Ä", "B"]);
    expect((await text(Uint8Array.from([...enc.encode("Stra"), 0xdf, ...enc.encode("e\nx")]))).lines).toEqual(["Straße", "x"]);
    const head = "x".repeat((1 << 20) - 1); // the \r is the last byte of read 1, the \n the first of read 2
    const d = await text(head + "\r\nzwei\r\ndrei\n");
    expect(d.lines.length).toBe(3);
    expect(d.lines[1]).toBe("zwei");
    const u = await text("x" + "ä".repeat(600_000) + "\nende"); // a UTF-8 character cut at the boundary
    expect(u.lines[0].length).toBe(600_001);
    expect(u.lines[0].includes("�")).toBe(false);
    expect(u.lines[1]).toBe("ende");
  });
  test("progress after the first screenful, done once, 500,000 lines", async () => {
    const big = Array.from({ length: 500_000 }, (_, i) => `Zeile ${i}`).join("\n");
    const seen: { n: number; done: boolean }[] = [];
    const t0 = performance.now();
    const d = await text(big, x => seen.push({ n: x.lines.length, done: x.done }));
    console.log(`text: 500000 lines in ${Math.round(performance.now() - t0)} ms`);
    expect(d.lines.length).toBe(500_000);
    expect(d.lines[499_999]).toBe("Zeile 499999");
    expect(d.truncated).toBeUndefined();
    expect(seen[0].n).toBeGreaterThanOrEqual(60);
    expect(seen.filter(x => x.done).length).toBe(1);
  });
});
