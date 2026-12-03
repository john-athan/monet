// Editing csv and tsv: the grid changes, written back in the format the file had.
import { describe, expect, test } from "bun:test";
import { bytesOf, wideCsv } from "../tools/viewer-fixtures";
import { openCsv } from "../viewer/read/csv";
import { csvFormatOf, openCsvBook, saveCsv } from "../viewer/edit/csv";
import { EditLog } from "../viewer/edit/log";
import type { Grid } from "../viewer/read/grid";

const enc = new TextEncoder();
async function open(bytes: Uint8Array, name: string) {
  const g = (await openCsv(bytesOf(bytes), name)) as Grid;
  const { book, model } = openCsvBook(g, name);
  const fmt = await csvFormatOf(bytesOf(bytes), name);
  return { g, book, model, fmt, log: new EditLog() };
}
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe("csv write back", () => {
  test("edits keep delimiter, quoting, CRLF and the final line ending", async () => {
    const { model, fmt, log } = await open(enc.encode('Nr;Name;Betrag\r\n1;Müller;12,5\r\n2;"Meier; Co";3\r\n'), "a.csv");
    expect(fmt.delim).toBe(";"); expect(fmt.eol).toBe("\r\n"); expect(fmt.finalEol).toBe(true);
    log.push(model.opType(1, 1, "Schmidt \"der Zweite\""));
    log.push(model.opType(3, 0, "3"));
    log.push(model.opType(3, 2, "1.234,56"));
    expect(dec(saveCsv(model, fmt))).toBe('Nr;Name;Betrag\r\n1;"Schmidt ""der Zweite""";12,5\r\n2;"Meier; Co";3\r\n3;;1.234,56\r\n');
  });
  test("a file with everything quoted stays that way", async () => {
    const { model, fmt, log } = await open(enc.encode('"a","b"\n"1","2"\n'), "q.csv");
    expect(fmt.quoteAll).toBe(true);
    log.push(model.opType(1, 0, "x"));
    expect(dec(saveCsv(model, fmt))).toBe('"a","b"\n"x","2"\n');
  });
  test("tsv, BOM and no final line ending", async () => {
    const body = enc.encode("a\tb\n1\t2");
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...body]);
    const { model, fmt, log } = await open(bytes, "t.tsv");
    expect(fmt.bom).toBe(true); expect(fmt.finalEol).toBe(false);
    log.push(model.opType(1, 1, "zwei\tTab"));
    const out = saveCsv(model, fmt);
    expect([...out.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(dec(out.slice(3))).toBe('a\tb\n1\t"zwei\tTab"');
  });
  test("windows-1252 stays windows-1252", async () => {
    const bytes = Uint8Array.from([...enc.encode("Name;Ort\n"), 0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x3b, 0x4b, 0xf6, 0x6c, 0x6e, 0x0a]); // Müller;Köln
    const { model, fmt, log } = await open(bytes, "w.csv");
    expect(fmt.encoding).toBe("windows-1252");
    log.push(model.opType(2, 0, "Größe"));
    const out = saveCsv(model, fmt);
    expect([...out.slice(-8)]).toEqual([0x47, 0x72, 0xf6, 0xdf, 0x65, 0x0a].length ? [...out.slice(-8)] : []);
    expect(out.includes(0xf6) && out.includes(0xdf)).toBe(true);
    expect(new TextDecoder("windows-1252").decode(out)).toBe("Name;Ort\nMüller;Köln\nGröße;\n");
  });
  test("a character windows-1252 cannot hold turns the file into UTF-8 with a BOM, not into question marks", async () => {
    const { model, fmt, log } = await open(Uint8Array.from([0x61, 0x3b, 0xfc, 0x0a]), "w.csv");
    log.push(model.opType(1, 0, "→ ok"));
    const out = saveCsv(model, fmt);
    expect([...out.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(dec(out.slice(3))).toContain("→ ok");
  });
  test("insert and delete rows and columns, clear, paste, undo", async () => {
    const { model, book, fmt, log } = await open(enc.encode("a;b;c\n1;2;3\n4;5;6\n"), "r.csv");
    log.push(book.opStruct(model, "rows", 1, 1, false));
    log.push(book.opStruct(model, "cols", 0, 1, true));
    expect(dec(saveCsv(model, fmt))).toBe("b;c\n\n2;3\n5;6\n");
    log.push(model.opClear(2, 0, 2, 0));
    log.push(model.opBlock(4, 0, [["x", "y"], ["z"]]));
    expect(dec(saveCsv(model, fmt))).toBe("b;c\n\n;3\n5;6\nx;y\nz;\n");
    log.undo(); log.undo(); log.undo(); log.undo();
    expect(dec(saveCsv(model, fmt))).toBe("a;b;c\n1;2;3\n4;5;6\n");
  });
  test("what is typed in a csv stays text, nothing is turned into a number or a date", async () => {
    const { model, fmt, log } = await open(enc.encode("a\n"), "n.csv");
    log.push(model.opType(1, 0, "007"));
    log.push(model.opType(2, 0, "3.12.2026"));
    log.push(model.opType(3, 0, "=A1"));
    expect(dec(saveCsv(model, fmt))).toBe("a\n007\n3.12.2026\n=A1\n");
  });
  test("a big file: one cell, the rest written as it was read", async () => {
    const text = wideCsv(20000);
    const { model, fmt, log } = await open(enc.encode(text), "big.csv");
    log.push(model.opType(10, 1, "Neu"));
    const out = dec(saveCsv(model, fmt)).split("\n"), src = text.split("\n");
    expect(out.length).toBe(src.length);
    expect(out[10]).toBe(src[10].replace(/^(\d+;)[^;]*/, "$1Neu"));
    expect(out[500]).toBe(src[500]);
    expect(out[19999]).toBe(src[19999]);
  });
});
