// Editing workbooks: edit the model, save to bytes, read the bytes back with the reader (docs/viewer.md, "Editing").
import { describe, expect, test } from "bun:test";
import { STYLES, bytesOf, worksheet, xlsxFile, zipWrite } from "../tools/viewer-fixtures";
import { openXlsx } from "../viewer/read/xlsx";
import { openZip } from "../viewer/read/zip";
import { openBook, saveXlsx } from "../viewer/edit/xlsx";
import { EditLog } from "../viewer/edit/log";
import type { Book, EditSheet } from "../viewer/edit/sheetmodel";
import type { Sheet } from "../viewer/types";

const FILL = '<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>';
const STY = STYLES('<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>', "<font/><font><b/></font>", FILL,
  '<xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="0"/><xf numFmtId="164" fontId="0" fillId="0"/>');

async function open(bytes: Uint8Array) {
  const wb = await openXlsx(bytesOf(bytes));
  const book = (await openBook(bytesOf(bytes), wb))!;
  const models: EditSheet[] = [];
  for (let i = 0; i < wb.sheets.length; i++) models.push(book.attach(book.sheets[i], await wb.load(i)));
  return { wb, book, models, log: new EditLog() };
}
async function reopen(book: Book) {
  const out = await saveXlsx(book);
  const wb = await openXlsx(bytesOf(out));
  const sheets: Sheet[] = [];
  for (let i = 0; i < wb.sheets.length; i++) sheets.push(await wb.load(i));
  return { out, wb, sheets };
}
const grid = (sh: Sheet, rows: number, cols: number) => Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => sh.cell(r, c)?.v ?? ""));
const small = () => xlsxFile({
  sheets: [{ name: "Daten", xml: worksheet(
    '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" s="2"><v>1234.5</v></c><c r="C2"><f>B2*2</f><v>2469</v></c></row>' +
    '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" s="2"><v>10</v></c><c r="C3"><f>SUM(B2:B3)</f><v>1244.5</v></c></row>',
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="20" customWidth="1"/></cols>',
    '<mergeCells count="1"><mergeCell ref="A5:B6"/></mergeCells>') },
  { name: "Zwei", xml: worksheet('<row r="1"><c r="A1"><f>Daten!B2+1</f><v>1235.5</v></c></row>') }],
  sst: "<si><t>Name</t></si><si><t>Betrag</t></si><si><t>Doppelt</t></si><si><t>Müller &amp; Co</t></si><si><t>Zeile 3</t></si>", styles: STY,
});

describe("editing cells", () => {
  test("type text, number, date, percent, formula; saved and read back", async () => {
    const { book, models, log } = await open(small());
    const m = models[0];
    log.push(m.opType(3, 0, "Neu & <wichtig>"));
    log.push(m.opType(3, 1, "1.234,56"));
    log.push(m.opType(4, 0, "3.12.2026"));
    log.push(m.opType(4, 1, "50 %"));
    log.push(m.opType(4, 2, "=SUMME(B2;B3)"));
    expect(m.cell(3, 1)?.v).toBe("1234,56");
    expect(m.cell(4, 0)?.v).toBe("03.12.2026");
    expect(m.cell(4, 1)?.v).toBe("50%");
    const { sheets, out } = await reopen(book);
    const s = sheets[0];
    expect(s.cell(3, 0)?.v).toBe("Neu & <wichtig>");
    expect(s.cell(3, 1)?.v).toBe("1234,56");
    expect(s.cell(3, 1)?.n).toBe(1234.56);
    expect(s.cell(4, 0)?.v).toBe("03.12.2026");
    expect(s.cell(4, 0)?.n).toBe(46359);
    expect(s.cell(4, 1)?.v).toBe("50%");
    expect(s.cell(4, 1)?.n).toBe(0.5);
    // untouched cells keep value and style
    expect(s.cell(1, 1)?.v).toBe("1.234,50");
    expect(s.cell(0, 0)?.s).toBeGreaterThan(0);
    // the formula is stored as a formula, English, comma
    const zip = (await openZip(bytesOf(out)))!;
    const xml = (await zip.text("xl/worksheets/sheet1.xml"))!;
    expect(xml).toContain("<f>SUM(B2,B3)</f>");
    expect(xml).toContain("<f>B2*2</f>");
    expect(await zip.text("xl/workbook.xml")).toContain('<calcPr fullCalcOnLoad="1"/>');
  });
  test("a cell keeps its style when its value changes; clear keeps it too", async () => {
    const { book, models, log } = await open(small());
    const m = models[0];
    const before = m.cell(1, 1)!.s;
    log.push(m.opType(1, 1, "99"));
    expect(m.cell(1, 1)?.v).toBe("99,00");
    log.push(m.opClear(0, 0, 0, 0));
    expect(m.cell(0, 0)?.v).toBe("");
    const { sheets } = await reopen(book);
    expect(sheets[0].cell(1, 1)?.s).toBe(before);
    expect(sheets[0].cell(1, 1)?.v).toBe("99,00");
    const zip = (await openZip(bytesOf(await saveXlsx(book))))!;
    expect(await zip.text("xl/worksheets/sheet1.xml")).toContain('<c r="A1" s="1"/>');
  });
  test("undo and redo are exact", async () => {
    const { models, log } = await open(small());
    const m = models[0];
    log.push(m.opType(1, 1, "5"));
    log.push(m.opType(7, 3, "weit weg"));
    expect(m.usedRows).toBe(8);
    log.undo(); expect(m.cell(7, 3)).toBeNull(); expect(m.usedRows).toBe(3);
    log.undo(); expect(m.cell(1, 1)?.v).toBe("1.234,50");
    log.redo(); log.redo();
    expect(m.cell(7, 3)?.v).toBe("weit weg"); expect(m.cell(1, 1)?.v).toBe("5,00");
  });
  test("fill down shifts relative references, fill right copies", async () => {
    const { book, models, log } = await open(small());
    const m = models[0];
    const op = (await m.opFill(1, 2, 2, 2, true))!;
    log.push(op);
    expect(m.cell(2, 2)?.v).toBe("=B3*2");
    log.push((await m.opFill(1, 0, 1, 2, false))!);
    expect(m.cell(1, 2)?.v).toBe("Müller & Co");
    const { sheets } = await reopen(book);
    expect(sheets[0].cell(1, 0)?.v).toBe("Müller & Co");
  });
  test("paste grows the sheet", async () => {
    const { book, models, log } = await open(small());
    const m = models[0];
    log.push(m.opBlock(2, 1, [["a", "1,5"], ["b", "2"], ["c", "3"]]));
    const { sheets } = await reopen(book);
    expect(grid(sheets[0], 5, 3)[4]).toEqual(["", "c", "3"]);
    expect(sheets[0].cell(2, 2)?.n).toBe(1.5);
  });
});

describe("rows and columns", () => {
  test("insert a row: cells, merge, formulas in every sheet, frozen", async () => {
    const { book, models, log } = await open(small());
    const m = models[0];
    log.push(book.opStruct(m, "rows", 1, 1, false));
    const { sheets, out } = await reopen(book);
    const s = sheets[0];
    expect(grid(s, 4, 1).map(r => r[0])).toEqual(["Name", "", "Müller & Co", "Zeile 3"]);
    expect(s.merges).toEqual([{ r0: 5, c0: 0, r1: 6, c1: 1 }]);
    const zip = (await openZip(bytesOf(out)))!;
    const x1 = (await zip.text("xl/worksheets/sheet1.xml"))!, x2 = (await zip.text("xl/worksheets/sheet2.xml"))!;
    expect(x1).toContain("<f>B3*2</f>");
    expect(x1).toContain("<f>SUM(B3:B4)</f>");
    expect(x2).toContain("<f>Daten!B3+1</f>");
  });
  test("delete a row: references into it become #REF!, ranges shrink", async () => {
    const { book, models, log } = await open(small());
    log.push(book.opStruct(models[0], "rows", 1, 1, true));
    const { out, sheets } = await reopen(book);
    const zip = (await openZip(bytesOf(out)))!;
    expect(await zip.text("xl/worksheets/sheet1.xml")).toContain("<f>SUM(B2:B2)</f>");
    expect(sheets[0].rows).toBe(2);
    log.undo();
    expect(models[0].cell(2, 0)?.v).toBe("Zeile 3");
    log.push(book.opStruct(models[0], "rows", 1, 1, true));
    log.undo();
    log.push(book.opStruct(models[0], "rows", 1, 1, true));
    const r2 = await reopen(book);
    const z2 = (await openZip(bytesOf(r2.out)))!;
    expect((await z2.text("xl/worksheets/sheet2.xml"))).toContain("<f>Daten!#REF!+1</f>");
  });
  test("insert and delete columns, widths and merges follow", async () => {
    const { book, models, log } = await open(small());
    log.push(book.opStruct(models[0], "cols", 0, 1, false));
    const { out, sheets } = await reopen(book);
    expect(grid(sheets[0], 1, 4)[0]).toEqual(["", "Name", "Betrag", "Doppelt"]);
    expect(sheets[0].colWidth(1)).toBeGreaterThan(sheets[0].colWidth(0));
    const zip = (await openZip(bytesOf(out)))!;
    const x = (await zip.text("xl/worksheets/sheet1.xml"))!;
    expect(x).toContain("<f>C2*2</f>");
    expect(x).toContain('<mergeCell ref="B5:C6"/>');
    log.undo();
    log.push(book.opStruct(models[0], "cols", 1, 2, true));
    const r = await reopen(book);
    expect(grid(r.sheets[0], 1, 2)[0]).toEqual(["Name", ""]);
  });
  test("undo of a structure change restores everything", async () => {
    const { models, book, log } = await open(small());
    log.push(models[0].opType(5, 5, "x"));
    log.push(book.opStruct(models[0], "rows", 0, 2, false));
    expect(models[0].cell(7, 5)?.v).toBe("x");
    log.undo();
    expect(models[0].cell(5, 5)?.v).toBe("x");
    expect(models[0].merges).toEqual([{ r0: 4, c0: 0, r1: 5, c1: 1 }]);
    log.redo();
    expect(models[0].cell(7, 5)?.v).toBe("x");
  });
});

describe("sheets", () => {
  test("add, rename (references follow), move, delete", async () => {
    const { book, models, log } = await open(small());
    log.push(book.opAddSheet(2));
    expect(book.sheets.map(s => s.name)).toEqual(["Daten", "Zwei", "Tabelle1"]);
    book.sheets[2].model!.opType; log.push(book.sheets[2].model!.opType(0, 0, "neu"));
    log.push(book.opRenameSheet(book.sheets[0], "Zahlen & Co"));
    log.push(book.opMoveSheet(book.sheets[2], 0));
    const r = await reopen(book);
    expect(r.wb.sheets.map(s => s.name)).toEqual(["Tabelle1", "Zahlen & Co", "Zwei"]);
    expect(r.sheets[0].cell(0, 0)?.v).toBe("neu");
    const zip = (await openZip(bytesOf(r.out)))!;
    expect(await zip.text("xl/worksheets/sheet2.xml")).toContain("<f>'Zahlen &amp; Co'!B2+1</f>");
    expect(await zip.text("[Content_Types].xml")).toContain("/xl/worksheets/sheet3.xml");
    // delete the renamed sheet: the formula points nowhere
    log.push(book.opDeleteSheet(book.sheets[1]));
    const r2 = await reopen(book);
    expect(r2.wb.sheets.map(s => s.name)).toEqual(["Tabelle1", "Zwei"]);
    const z2 = (await openZip(bytesOf(r2.out)))!;
    expect(z2.entries.has("xl/worksheets/sheet1.xml")).toBe(false);
    expect(await z2.text("xl/worksheets/sheet2.xml")).toContain("<f>#REF!+1</f>");
    log.undo(); log.undo(); log.undo(); log.undo(); log.undo();
    expect(book.sheets.map(s => s.name)).toEqual(["Daten", "Zwei"]);
  });
  test("names: a sheet name that exists or is bad is refused", async () => {
    const { book } = await open(small());
    expect(book.nameError("zwei")).toBeTruthy();
    expect(book.nameError("a/b")).toBeTruthy();
    expect(book.nameError("Neu")).toBeNull();
  });
});

describe("what is not touched", () => {
  test("untouched zip entries keep their bytes, only the changed sheet is rewritten", async () => {
    const src = small();
    const { book, models, log } = await open(src);
    log.push(models[0].opType(1, 0, "geändert"));
    const out = await saveXlsx(book);
    const a = (await openZip(bytesOf(src)))!, b = (await openZip(bytesOf(out)))!;
    for (const n of ["xl/styles.xml", "xl/sharedStrings.xml", "xl/worksheets/sheet2.xml", "_rels/.rels"]) expect(await b.text(n)).toBe(await a.text(n));
    expect(await b.text("xl/worksheets/sheet1.xml")).not.toBe(await a.text("xl/worksheets/sheet1.xml"));
  });
});

/** The same package with some entries replaced (text) or removed (null) or added. */
async function patched(bytes: Uint8Array, changes: Record<string, string | null>): Promise<Uint8Array> {
  const zip = (await openZip(bytesOf(bytes)))!;
  const files: { name: string; data: string | Uint8Array }[] = [];
  for (const name of zip.entries.keys()) { if (name in changes) { if (changes[name] !== null) files.push({ name, data: changes[name]! }); } else files.push({ name, data: (await zip.bytes(name))! }); }
  for (const [name, d] of Object.entries(changes)) if (d !== null && !zip.entries.has(name)) files.push({ name, data: d });
  return zipWrite(files);
}
const text = async (bytes: Uint8Array, name: string) => (await (await openZip(bytesOf(bytes)))!.text(name))!;

describe("what a real workbook carries along", () => {
  const rich = async () => {
    const base = xlsxFile({
      sheets: [
        { name: "Daten", xml: worksheet(
          '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B4" si="0">A1*2</f><v>2</v></c></row>' +
          '<row r="2" ht="30" customHeight="1"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/><v>4</v></c></row>' +
          '<row r="3"><c r="A3"><v>3</v></c><c r="B3"><f t="shared" si="0"/><v>6</v></c></row>' +
          '<row r="4"><c r="A4"><v>4</v></c><c r="B4"><f t="shared" si="0"/><v>8</v></c><c r="C4"><f>SUM(A1:A4)</f><v>10</v></c></row>',
          '<dimension ref="A1:C4"/><sheetViews><sheetView workbookViewId="0"><selection activeCell="B3" sqref="B3"/></sheetView></sheetViews><cols><col min="2" max="3" width="12" customWidth="1" style="1"/></cols>',
          '<autoFilter ref="A1:B4"/><mergeCells count="1"><mergeCell ref="D2:E3"/></mergeCells>' +
          '<conditionalFormatting sqref="A2:A4"><cfRule type="expression" dxfId="0" priority="1"><formula>A2&gt;B2</formula></cfRule></conditionalFormatting>' +
          '<conditionalFormatting sqref="B2"><cfRule type="cellIs" operator="equal" priority="2"><formula>1</formula></cfRule></conditionalFormatting>' +
          '<dataValidations count="2"><dataValidation type="list" sqref="C1:C2"><formula1>$A$1:$A$4</formula1></dataValidation><dataValidation type="whole" sqref="B2"><formula1>0</formula1></dataValidation></dataValidations>' +
          '<hyperlinks><hyperlink ref="A3" location="Daten!A1" display="x"/><hyperlink ref="A2" location="Daten!A1"/></hyperlinks>') },
        { name: "Blatt 2", xml: worksheet('<row r="1"><c r="A1"><f>SUM(Daten!A1:A4)</f><v>10</v></c></row>') },
      ], styles: STY,
    });
    const wb = (await text(base, "xl/workbook.xml")).replace("</sheets>", '</sheets><definedNames><definedName name="Summe">Daten!$A$1:$A$4</definedName><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Daten!$A$1:$B$4</definedName><definedName name="Lokal" localSheetId="1">\'Blatt 2\'!$A$1</definedName></definedNames><calcPr calcId="1"/>');
    const ct = (await text(base, "[Content_Types].xml")).replace("</Types>", '<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>');
    const rels = (await text(base, "xl/_rels/workbook.xml.rels")).replace("</Relationships>", '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>');
    return patched(base, { "xl/workbook.xml": wb, "[Content_Types].xml": ct, "xl/_rels/workbook.xml.rels": rels, "xl/calcChain.xml": '<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="B1" i="1"/></calcChain>' });
  };

  test("insert a row: shared formulas become plain and move, CF, DV, links, filter, names, row heights, cols", async () => {
    const { book, models, log } = await open(await rich());
    log.push(book.opStruct(models[0], "rows", 1, 1, false));
    const { out } = await reopen(book);
    const x = await text(out, "xl/worksheets/sheet1.xml");
    expect(x).not.toContain('t="shared"');
    expect(x).toContain('<c r="B1"><f>A1*2</f>');
    expect(x).toContain('<c r="B3"><f>A3*2</f>');
    expect(x).toContain('<c r="B5"><f>A5*2</f>');
    expect(x).toContain("<f>SUM(A1:A5)</f>");
    expect(x).toContain('<row r="3" ht="30" customHeight="1">');
    expect(x).toContain('<autoFilter ref="A1:B5"/>');
    expect(x).toContain('<mergeCell ref="D3:E4"/>');
    expect(x).toContain('<conditionalFormatting sqref="A3:A5">');
    expect(x).toContain("<formula>A3&gt;B3</formula>");
    expect(x).toContain('<conditionalFormatting sqref="B3">');
    expect(x).toContain('sqref="C1:C3"');
    expect(x).toContain("<formula1>$A$1:$A$5</formula1>");
    expect(x).toContain('<hyperlink ref="A4" location="Daten!A1"');
    expect(x).toContain('<hyperlink ref="A3" location="Daten!A1"/>');
    expect(x).not.toContain("<selection");
    expect(x).toContain('<col min="2" max="3" width="12" customWidth="1" style="1"/>');
    const wb = await text(out, "xl/workbook.xml");
    expect(wb).toContain('<definedName name="Summe">Daten!$A$1:$A$5</definedName>');
    expect(wb).toContain('<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Daten!$A$1:$B$5</definedName>');
    expect(wb).toContain("localSheetId=\"1\">'Blatt 2'!$A$1</definedName>");
    expect(wb).toContain('<calcPr calcId="1" fullCalcOnLoad="1"/>');
    expect(await text(out, "xl/worksheets/sheet2.xml")).toContain("<f>SUM(Daten!A1:A5)</f>");
    // the calc chain would point at the wrong cells: gone, with its relationship and content type
    const zip = (await openZip(bytesOf(out)))!;
    expect(zip.entries.has("xl/calcChain.xml")).toBe(false);
    expect(await text(out, "xl/_rels/workbook.xml.rels")).not.toContain("calcChain");
    expect(await text(out, "[Content_Types].xml")).not.toContain("calcChain");
  });

  test("delete the row of a range's end and the row of a validation: ranges shrink, the emptied ones go", async () => {
    const { book, models, log } = await open(await rich());
    log.push(book.opStruct(models[0], "rows", 1, 1, true));
    const { out } = await reopen(book);
    const x = await text(out, "xl/worksheets/sheet1.xml");
    expect(x).toContain("<f>SUM(A1:A3)</f>");
    expect(x).toContain('<conditionalFormatting sqref="A2:A3">');
    expect(x).not.toContain('<conditionalFormatting sqref="B1">');
    expect(x).toContain("<formula>A2&gt;B2</formula>");
    expect(x).toContain('<dataValidations count="1">');
    expect(x).not.toContain('type="whole"');
    expect(x).toContain('<hyperlinks><hyperlink ref="A2" location="Daten!A1" display="x"/></hyperlinks>');
    expect(x).toContain('<mergeCell ref="D2:E2"/>');
  });

  test("a changed cell in a sheet with shared formulas keeps the others", async () => {
    const { book, models, log } = await open(await rich());
    log.push(models[0].opType(1, 1, "5"));
    const { out, sheets } = await reopen(book);
    const x = await text(out, "xl/worksheets/sheet1.xml");
    expect(x).not.toContain('t="shared"');
    expect(x).toContain('<c r="B3"><f>A3*2</f>');
    expect(sheets[0].cell(1, 1)?.v).toBe("5");
  });

  test("widths: the file's ranges kept, the dragged one written", async () => {
    const { book, models, log } = await open(await rich());
    log.push(models[0].opColWidth(2, 150));
    const { out, sheets } = await reopen(book);
    const x = await text(out, "xl/worksheets/sheet1.xml");
    expect(x).toContain('<col min="2" max="2" width="12" customWidth="1" style="1"/>');
    expect(x).toMatch(/<col min="3" max="3" width="21\.4\d*" customWidth="1" style="1"\/>/);
    expect(sheets[0].colWidth(2)).toBe(150);
    log.undo();
    expect(models[0].colWidth(2)).toBe(models[0].base.colWidth(2));
  });

  test("python opens what was written and every part is well formed XML", async () => {
    if (!Bun.which("python3")) return;
    const { book, models, log } = await open(await rich());
    log.push(models[0].opType(0, 0, "Hallo <&>"));
    log.push(book.opStruct(models[0], "cols", 0, 1, false));
    log.push(book.opAddSheet(2));
    log.push(book.sheets[2].model!.opType(0, 0, "a\nb  "));
    log.push(book.opRenameSheet(book.sheets[1], "Zwei"));
    const out = await saveXlsx(book);
    const dir = (await import("node:fs")).mkdtempSync((await import("node:os")).tmpdir() + "/sheetedit-");
    const file = dir + "/out.xlsx";
    await Bun.write(file, out);
    const py = `import sys, zipfile
from xml.dom import minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for n in z.namelist():
    if n.endswith('.xml') or n.endswith('.rels'): minidom.parseString(z.read(n))
print(len(z.namelist()))`;
    const p = Bun.spawnSync(["python3", "-I", "-c", py, file]);
    expect(p.stderr.toString()).toBe("");
    expect(p.exitCode).toBe(0);
    if (Bun.which("unzip")) expect(Bun.spawnSync(["unzip", "-tq", file]).exitCode).toBe(0);
    (await import("node:fs")).rmSync(dir, { recursive: true });
  });
});

describe("big sheets", () => {
  test("saving one cell leaves the other rows as the characters they are", async () => {
    const { bigXlsx } = await import("../tools/viewer-fixtures");
    const src = bigXlsx(20000);
    const { book, models, log } = await open(src);
    log.push(models[0].opType(500, 1, "42"));
    const out = await saveXlsx(book);
    const a = await text(src, "xl/worksheets/sheet1.xml"), b = await text(out, "xl/worksheets/sheet1.xml");
    const rowOf = (x: string, n: number) => { const s = x.indexOf(`<row r="${n}"`); return x.slice(s, x.indexOf("</row>", s) + 6); };
    expect(rowOf(b, 100)).toBe(rowOf(a, 100));
    expect(rowOf(b, 19999)).toBe(rowOf(a, 19999));
    expect(rowOf(b, 501)).not.toBe(rowOf(a, 501));
    expect(b.length).toBeLessThan(a.length + 200);
    expect(b.slice(0, a.indexOf('<row r="501"'))).toBe(a.slice(0, a.indexOf('<row r="501"')));
  });
});
