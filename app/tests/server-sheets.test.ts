// server/office: the readers of ods, xls, numbers and xlsx that replace LibreOffice for spreadsheets, and what they
// refuse. The kasse* fixtures are an invented household workbook, written once by LibreOffice; kasse-werte.xls is the
// same without formulas.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesOf, zipWrite } from "../tools/viewer-fixtures";
import { parseCsv } from "../server/docsniff";
import { iwaObjects, iwaText, unsnappy } from "../server/office/iwa";
import { numbersTables } from "../server/office/numbers";
import { odsTables } from "../server/office/ods";
import { byCode, german } from "../server/office/shown";
import { boundedZip, sheetsToCsv } from "../server/office/sheets";
import { xlsTables } from "../server/office/xls";

process.env.LANG = "de_DE.UTF-8"; delete process.env.LC_ALL; delete process.env.LC_CTYPE; // the German side; the English one below
const dir = mkdtempSync(join(tmpdir(), "monet-sheets-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fixture = (name: string) => join(import.meta.dir, "fixtures", name);
let n = 0;
const put = (b: Uint8Array) => { const p = join(dir, `f${n++}`); writeFileSync(p, b); return p; };
async function read(format: string, path: string) {
  const out = mkdtempSync(join(dir, "out-"));
  return (await sheetsToCsv(format, path, out)).map(s => ({ name: s.name, rows: parseCsv(readFileSync(s.path, "utf8"), ",") }));
}

describe.each([["ods", "kasse.ods"], ["xls", "kasse-werte.xls"]])("the household workbook as %s", (format, file) => {
  test("sheets in order, dates, money, quotes, line breaks, sums", async () => {
    const [kasse, liste] = await read(format, fixture(file));
    expect([kasse.name, liste.name]).toEqual(["Haushaltskasse", "Liste"]);
    expect(kasse.rows[0]).toEqual(["Datum", "Posten", "Betrag", "Anteil", "Bezahlt"]);
    expect(kasse.rows[1][0]).toBe("10.03.2026"); // a German server (LANG above)
    expect(kasse.rows[1][1]).toBe("Bäckerei");
    expect(kasse.rows[1][2]).toBe("24,95"); // the number as stored, without the currency sign, as before
    expect(kasse.rows[2][1]).toBe("Strom, Wasser");
    expect(kasse.rows[3][1]).toBe('Zoo "Tageskarte"');
    expect(kasse.rows[4][1]).toBe("Schulheft\nkariert");
    expect(kasse.rows[6][2]).toBe("374,33");
    // long and non-Latin strings (in xls they run on through CONTINUE records)
    expect(liste.rows).toHaveLength(130);
    for (const i of [0, 1, 77, 129]) expect(liste.rows[i]).toEqual([`Eintrag ${i} ` + (i % 3 ? "Äpfel und Birnen " : "Ünicode Ωμέγα ").repeat(6), String(i)]);
  });
});

/* ---------- numbers: a small file built by hand (Apple's own files are not ours to keep here) ---------- */
const varint = (v: number): number[] => (v < 128 ? [v] : [(v % 128) | 128, ...varint(Math.floor(v / 128))]);
const bytes = (no: number, b: number[] | Uint8Array): number[] => [...varint(no * 8 + 2), ...varint(b.length), ...b];
const int = (no: number, v: number): number[] => [...varint(no * 8), ...varint(v)];
const text = (no: number, s: string) => bytes(no, new TextEncoder().encode(s));
const ref = (no: number, id: number) => bytes(no, int(1, id));
const object = (id: number, type: number, data: number[]): number[] => {
  const info = [...int(1, id), ...bytes(2, [...int(1, type), ...int(3, data.length)])];
  return [...varint(info.length), ...info, ...data];
};
/** One Snappy block of literals only, framed as iWork frames it. */
const iwa = (objects: number[]): Uint8Array => {
  const block = [...varint(objects.length), 63 << 2, ...[0, 8, 16, 24].map(s => (objects.length - 1) >> s & 255), ...objects];
  return Uint8Array.from([0, block.length & 255, block.length >> 8 & 255, block.length >> 16, ...block]);
};
const le = (v: number, n: number) => Array.from({ length: n }, (_, i) => v / 2 ** (8 * i) & 255);
/** A stored cell: version 5, type, flags, then a double (0x2), a date (0x4) or a string's key (0x8). */
const cellOf = (type: number, flags: number, value: number[]) => [5, type, 0, 0, 0, 0, 0, 0, ...le(flags, 4), ...value];
const f64 = (v: number) => [...new Uint8Array(new Float64Array([v]).buffer)];
function numbersFile(extra: { rows?: number; offsets?: number[] } = {}): Uint8Array {
  const cells = [cellOf(3, 0x8, le(1, 4)), cellOf(2, 0x2, f64(12.5)), cellOf(5, 0x4, f64(86400))], buf = cells.flat();
  const offsets = extra.offsets ?? [0, cells[0].length, cells[0].length + cells[1].length];
  const row = [...int(1, 0), ...bytes(6, buf), ...bytes(7, offsets.flatMap(o => le(o, 2)))];
  return zipWrite([{ name: "Index/Document.iwa", data: iwa([
    ...object(1, 1, ref(1, 2)),
    ...object(2, 2, [...text(1, "Kasse"), ...ref(2, 3)]),
    ...object(3, 6000, ref(2, 4)),
    ...object(4, 6001, [...bytes(4, [...bytes(3, bytes(1, [...int(1, 0), ...ref(2, 5)])), ...ref(4, 6)]), ...int(6, extra.rows ?? 1), ...int(7, 3), ...text(8, "Tabelle")]),
    ...object(5, 6002, bytes(5, row)),
    ...object(6, 6005, [...int(1, 1), ...bytes(3, [...int(1, 1), ...text(3, "Miete, \"warm\"")])]),
    ...object(7, 2001, text(3, "Ein Satz aus Pages\ufffc")),
  ]) }]);
}
const objectsOf = async (b: Uint8Array) => iwaObjects(await boundedZip(bytesOf(b)));

describe("numbers", () => {
  test("cells by their type, the sheet's name, and the words of a text store", async () => {
    const [t] = numbersTables(await objectsOf(numbersFile()));
    expect([t.name, t.rows, t.cols]).toEqual(["Kasse", 1, 3]);
    expect(t.row(0)).toEqual(['Miete, "warm"', "12,5", "02.01.2001"]);
    expect(iwaText(await objectsOf(numbersFile()))).toBe("Ein Satz aus Pages");
    expect((await read("numbers", put(numbersFile())))[0].rows).toEqual([['Miete, "warm"', "12,5", "02.01.2001"]]);
  });
  test("offsets that point outside and absurd sizes end in nothing or an error, not in a crash", async () => {
    const [t] = numbersTables(await objectsOf(numbersFile({ offsets: [30000, 40000, 65534] })));
    expect(t.row(0)).toEqual([]);
    expect(numbersTables(await objectsOf(numbersFile({ rows: 4e12 })))[0].rows).toBe(1_000_000);
  });
  test("broken snappy and cut files throw", async () => {
    expect(() => unsnappy(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0x7f))).toThrow(); // announces gigabytes
    expect(() => unsnappy(Uint8Array.of(4, 0x01, 0x09))).toThrow(); // copies from before the start
    expect(() => unsnappy(Uint8Array.of(9, 0x10, 1, 2))).toThrow(); // literal past the end
    const whole = numbersFile();
    for (const cut of [10, whole.length >> 1, whole.length - 3]) await expect(read("numbers", put(whole.subarray(0, cut)))).rejects.toThrow();
    await expect(read("numbers", put(zipWrite([{ name: "Index/Document.iwa", data: Uint8Array.of(0, 9, 0, 0, 1) }])))).rejects.toThrow();
  });
});

describe("broken and hostile files", () => {
  const ods = (content: string) => zipWrite([{ name: "content.xml", data: content }]);
  const table = (rows: string) => `<office:document-content><table:table table:name="t">${rows}</table:table></office:document-content>`;
  test("a zip entry that inflates to more than it says is refused", async () => {
    const z = ods(table("<table:table-row><table:table-cell><text:p>" + "a".repeat(100_000) + "</text:p></table:table-cell></table:table-row>"));
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    for (let i = 0; i + 46 < z.length; i++) if (dv.getUint32(i, true) === 0x02014b50) dv.setUint32(i + 24, 200, true);
    await expect(read("ods", put(z))).rejects.toThrow();
  });
  test("a directory that announces gigabytes is refused before anything is inflated", async () => {
    const z = ods(table(""));
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    for (let i = 0; i + 46 < z.length; i++) if (dv.getUint32(i, true) === 0x02014b50) dv.setUint32(i + 24, 0xf0000000, true);
    await expect(boundedZip(bytesOf(z))).rejects.toThrow();
  });
  test("repeat counts in the billions, deep nesting, script in a cell and a path in a sheet name stay harmless", async () => {
    const deep = "<text:span>".repeat(100_000) + "<script>alert(1)</script>&lt;img onerror=x&gt;" + "</text:span>".repeat(100_000);
    const [t] = await odsTables(await boundedZip(bytesOf(ods(table(
      `<table:table-row><table:table-cell><text:p>${deep}</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2000000000"/></table:table-row>` +
      `<table:table-row table:number-rows-repeated="2000000000"><table:table-cell/></table:table-row>`).replace('table:name="t"', 'table:name="../../etc"')))));
    expect(t.row(0)).toEqual(["alert(1)<img onerror=x>"]); // text, and the client escapes it
    expect(t.name).toBe("../../etc"); // only a label: the files written are numbered
    expect((await read("ods", put(ods(table("<table:table-row><table:table-cell><text:p>a</text:p></table:table-cell></table:table-row>").replace('table:name="t"', 'table:name="../x"')))))[0].name).toBe("../x");
    await expect(odsTables(await boundedZip(bytesOf(ods(table(
      `<table:table-row table:number-rows-repeated="2000000000"><table:table-cell table:number-columns-repeated="2000000000"><text:p>x</text:p></table:table-cell></table:table-row>`)))))).rejects.toThrow();
  });
  test("cut and scrambled xls files throw or give what is left", () => {
    const whole = new Uint8Array(readFileSync(fixture("kasse-werte.xls")));
    for (const cut of [0, 100, 600, 5000]) expect(() => xlsTables(whole.subarray(0, cut))).toThrow();
    for (let seed = 1; seed < 200; seed++) {
      const b = whole.slice();
      for (let k = 0, x = seed; k < 40; k++) { x = (x * 48271) % 2147483647; b[512 + (x % (b.length - 512))] = x >> 8 & 255; }
      try { xlsTables(b); } catch (e) { expect(e).toBeInstanceOf(Error); }
    }
  }, 60_000);
  test("an xlsx that is none", async () => {
    await expect(read("xlsx", put(zipWrite([{ name: "xl/other.xml", data: "<x/>" }])))).rejects.toThrow();
    await expect(read("xlsx", put(new TextEncoder().encode("not a zip at all")))).rejects.toThrow();
  });
});

describe("cells are written as LibreOffice wrote them", () => {
  const english = <T>(f: () => T) => { const was = process.env.LANG; process.env.LANG = "en_US.UTF-8"; try { return f(); } finally { process.env.LANG = was; } };
  test("German only with a de locale", () => {
    expect([german({ LANG: "de_DE.UTF-8" }), german({ LANG: "en_US.UTF-8" }), german({}), german({ LC_ALL: "C", LANG: "de_DE" })]).toEqual([true, false, false, false]);
  });
  test("numbers, percentages, dates and times by their format (values taken from LibreOffice 26.8, en_US)", () => {
    for (const [v, code, want] of [
      [1234567.891, undefined, "1234567.891"], [1 / 3, undefined, "0.333333333333333"], [1e20, "0.00", "1E+020"], [-1234.5, "#,##0.00", "-1234.5"],
      [1234.5, '#,##0.00 "€"', "1234.5"], [0.123456789, "0%", "12.3456789%"], [46091, "dd\\.mm\\.yyyy", "03/10/2026"], [46091, "yyyy-mm-dd", "2026-03-10"],
      [46091.5, "dd.mm.yyyy h:mm", "03/10/2026 12:00:00"], [0.25, "h:mm AM/PM", "06:00:00 AM"], [1.5, "[h]:mm:ss", "36:00:00"], [0.0123, "mm:ss", "17:42.72"],
    ] as const) expect([code, english(() => byCode(v, code))]).toEqual([code, want]);
    expect([byCode(0.1234, "0.00%"), byCode(46091, "d. mmmm yyyy"), byCode(0.75, "h:mm:ss")]).toEqual(["12,34%", "10.03.2026", "18:00:00"]);
  });
  test("an xls on an English server", async () => {
    process.env.LANG = "en_US.UTF-8";
    try {
      const [kasse] = await read("xls", fixture("kasse-werte.xls"));
      expect(kasse.rows[1].slice(0, 4)).toEqual(["03/10/2026", "Bäckerei", "24.95", "10%"]);
    } finally { process.env.LANG = "de_DE.UTF-8"; }
  });
});

describe("formulas saved without a result", () => {
  test("xls: any formula, since the stored result may be a wrong one", async () => {
    await expect(read("xls", fixture("kasse.xls"))).rejects.toThrow("may be wrong");
  });
  test("ods: handed back, never an empty cell", async () => {
    const z = zipWrite([{ name: "content.xml", data: `<a><table:table table:name="t"><table:table-row><table:table-cell table:formula="of:=1+1"/></table:table-row></table:table></a>` }]);
    await expect(read("ods", put(z))).rejects.toThrow("without a result");
  });
  test("xlsx: the same", async () => {
    const z = zipWrite([
      { name: "xl/workbook.xml", data: `<workbook><sheets><sheet name="t" r:id="r1"/></sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", data: `<Relationships><Relationship Id="r1" Target="s.xml"/></Relationships>` },
      { name: "xl/s.xml", data: `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><f>A1+1</f></c></row></sheetData></worksheet>` },
    ]);
    await expect(read("xlsx", put(z))).rejects.toThrow("without a result");
  });
});
