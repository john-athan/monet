// viewer/read/xlsx.ts on small in-memory workbooks: formats, cell types, shared strings, layout, the load contract.
import { describe, expect, test } from "bun:test";
import { STYLES, bytesOf, colName, worksheet, xlsxFile, zipWrite, type XlsxIn } from "../tools/viewer-fixtures";
import { compileFormat } from "../viewer/read/numfmt";
import { XmlScanner } from "../viewer/read/util";
import { openXlsx } from "../viewer/read/xlsx";
import type { Sheet } from "../viewer/types";

const load = async (o: XlsxIn, i = 0) => { const wb = await openXlsx(bytesOf(xlsxFile(o))); return { wb, sh: await wb.load(i) }; };
const v = (sh: Sheet, r: number, c: number) => sh.cell(r, c)?.v;
const FILL = '<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>';

/** A workbook with one number per format code, one row per code: A = number, formatted by the code. */
async function formats(rows: [string, number][], date1904 = false) {
  const nf = rows.map(([c], i) => `<numFmt numFmtId="${200 + i}" formatCode="${c.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"/>`).join("");
  const xfs = '<xf numFmtId="0"/>' + rows.map((_, i) => `<xf numFmtId="${200 + i}"/>`).join("");
  const body = rows.map(([, n], i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${i + 1}"><v>${n}</v></c></row>`).join("");
  const { sh } = await load({ sheets: [{ name: "F", xml: worksheet(body) }], styles: STYLES(`<numFmts count="${rows.length}">${nf}</numFmts>`, "<font/>", FILL, xfs), date1904 });
  return rows.map((_, i) => v(sh, i, 0));
}

describe("number formats (de-DE)", () => {
  test("General: integers as they are, no float noise", async () => {
    const out = await formats([["General", 1234], ["General", 0.1 + 0.2], ["General", 1234.5678], ["General", -0.5], ["General", 1e-7], ["General", 123456789012], ["General", 0], ["General", 1 / 3]]);
    expect(out).toEqual(["1234", "0,3", "1234,5678", "-0,5", "1E-07", "1,23457E+11", "0", "0,3333333333"]);
  });
  test("0, 0.00, #,##0, #,##0.00, with Excel rounding", async () => {
    const out = await formats([["0", 2.5], ["0", 1234.4], ["0.00", 3.14159], ["0.00", 1.005], ["#,##0", 1234567], ["#,##0.00", 1234567.891], ["#,##0.00", -1234.5], ["0.00", 0], ["000", 7], ["0.0#", 1.5], ["0.0#", 1.25], ["#.##", 0.5], ["#,##0", 999.5]]);
    expect(out).toEqual(["3", "1234", "3,14", "1,01", "1.234.567", "1.234.567,89", "-1.234,50", "0,00", "007", "1,5", "1,25", ",5", "1.000"]);
  });
  test("percent, scientific, scaling", async () => {
    const out = await formats([["0%", 0.256], ["0.00%", 0.2567], ["0.00E+00", 12345.678], ["0.0E+0", 0.000123], ["0.0,", 12345], ["#,##0,", 1234567], ["0%", -0.1]]);
    expect(out).toEqual(["26%", "25,67%", "1,23E+04", "1,2E-4", "12,3", "1.235", "-10%"]);
  });
  test("literals, currency in [$€-407], sections, colours and conditions ignored", async () => {
    const out = await formats([
      ['0 "Stk"', 5], ["[$€-407] #,##0.00", 1234.5], ["#,##0.00 [$€-407]", 1234.5], ["#,##0.00\\ \"€\"", 3], ['0;-0;"null"', 0], ['0;-0;"null"', -4], ["0.00;[Red]-0.00", -2.5], ["0.00;[Red](0.00)", -2.5],
      ["[Blue]0.0", 2], ["#,##0_);(#,##0)", -5], ["#,##0_);(#,##0)", 5], [";;;", 5], ['"Summe: "0', 3], ["@", 12],
    ]);
    expect(out).toEqual(["5 Stk", "€ 1.234,50", "1.234,50 €", "3,00 €", "null", "-4", "-2,50", "(2,50)", "2,0", "(5)", "5 ", "", "Summe: 3", "12"]);
  });
  test("dates and times: builtin 14 to 22, 45 to 47, custom tokens", async () => {
    const wb = [14, 15, 18, 19, 20, 21, 22, 45, 46, 47];
    const xfs = '<xf numFmtId="0"/>' + wb.map(id => `<xf numFmtId="${id}"/>`).join("");
    const nums = [45000, 45000, 0.75, 0.75, 0.75, 0.75 + 1 / 86400, 45000.5, 0.000694444, 1.5, 0.000694444 + 0.5 / 86400];
    const body = nums.map((n, i) => `<row><c s="${i + 1}"><v>${n}</v></c></row>`).join("");
    const { sh } = await load({ sheets: [{ name: "D", xml: worksheet(body) }], styles: STYLES("", "<font/>", FILL, xfs) });
    expect(nums.map((_, i) => v(sh, i, 0))).toEqual(["15.03.2023", "15. Mrz 23", "6:00 PM", "6:00:00 PM", "18:00", "18:00:01", "15.03.2023 12:00", "01:00", "36:00:00", "01:00,5"]);
  });
  test("custom date formats", async () => {
    const out = await formats([["yyyy-mm-dd", 45000], ["dd.mm.yy", 45000], ["d/m/yyyy", 45000], ["dddd, d. mmmm yyyy", 45000], ["ddd d. mmm", 45000], ["mmm yy", 45000], ["yyyy-mm-dd hh:mm:ss", 45000.75], ["hh:mm", 0.5], ["m", 45000], ["h:mm:ss.000", 0.5], ['dd/mm/yyyy "Uhr"', 45000], ["[$-F800]dddd, mmmm dd, yyyy", 45000], ["yyyy-mm-dd", 1], ["yyyy-mm-dd", 59], ["yyyy-mm-dd", 61], ["h:mm AM/PM", 0.25]]);
    expect(out).toEqual(["2023-03-15", "15.03.23", "15/3/2023", "Mittwoch, 15. März 2023", "Mi 15. Mrz", "Mrz 23", "2023-03-15 18:00:00", "12:00", "3", "12:00:00,000", "15/03/2023 Uhr", "Mittwoch, März 15, 2023", "1900-01-01", "1900-02-28", "1900-03-01", "6:00 AM"]);
  });
  test("date1904 of the workbook", async () => {
    expect(await formats([["dd.mm.yyyy", 0], ["dd.mm.yyyy", 1], ["dd.mm.yyyy", 1462]], true)).toEqual(["01.01.1904", "02.01.1904", "02.01.1908"]);
    expect(await formats([["dd.mm.yyyy", 1462]], false)).toEqual(["01.01.1904"]);
  });
  test("compileFormat knows what is a date", () => {
    expect(compileFormat("dd.mm.yyyy").isDate).toBe(true);
    expect(compileFormat("#,##0.00").isDate).toBe(false);
    expect(compileFormat('0.0 "m"').isDate).toBe(false);
    expect(compileFormat("[h]:mm").isDate).toBe(true);
  });
});

describe("cells", () => {
  test("shared strings: rich text, entities, numeric references, _xHHHH_ escapes, phonetic runs, xml:space", async () => {
    const sst = '<si><r><rPr><b/></rPr><t>Ein</t></r><r><t xml:space="preserve"> Text</t></r></si>'
      + "<si><t>A &amp; B &lt;c&gt; &#228;&#xFC; &quot;q&quot;</t></si>"
      + "<si><t>Zeile_x000D__x000A_zwei _x005F_x0041_</t></si>"
      + "<si><t>Haupt</t><rPh sb=\"0\" eb=\"1\"><t>Furigana</t></rPh></si>"
      + '<si><t xml:space="preserve">  Rand  </t></si>';
    const body = '<row r="1">' + [0, 1, 2, 3, 4].map((i) => `<c r="${colName(i)}1" t="s"><v>${i}</v></c>`).join("") + "</row>";
    const { sh } = await load({ sheets: [{ name: "S", xml: worksheet(body) }], sst });
    expect([0, 1, 2, 3, 4].map(c => v(sh, 0, c))).toEqual(["Ein Text", 'A & B <c> äü "q"', "Zeile\r\nzwei _x0041_", "Haupt", "  Rand  "]);
  });
  test("inline strings, formula strings, booleans, errors, numbers, ISO dates, empty and missing", async () => {
    const body = '<row r="1">'
      + '<c r="A1" t="inlineStr"><is><t>inline &amp; so</t></is></c>'
      + '<c r="B1" t="inlineStr"><is><r><t>ri</t></r><r><t>ch</t></r></is></c>'
      + '<c r="C1" t="str"><f>A1&amp;"x"</f><v>Ergebnis &lt;1&gt;</v></c>'
      + '<c r="D1" t="b"><v>1</v></c><c r="E1" t="b"><v>0</v></c>'
      + '<c r="F1" t="e"><v>#DIV/0!</v></c>'
      + '<c r="G1"><f>1+1</f><v>2</v></c>'
      + '<c r="H1" s="0"/>'
      + '<c r="I1" t="d"><v>2026-03-04T10:30:00</v></c>'
      + '<c r="J1"><v>1.5E3</v></c></row>';
    const { sh } = await load({ sheets: [{ name: "T", xml: worksheet(body) }] });
    expect([0, 1, 2, 3, 4, 5, 6].map(c => v(sh, 0, c))).toEqual(["inline & so", "rich", "Ergebnis <1>", "WAHR", "FALSCH", "#DIV/0!", "2"]);
    expect(sh.cell(0, 6)!.n).toBe(2);
    expect(sh.cell(0, 7)).toBeNull(); // an empty cell stores nothing
    expect(v(sh, 0, 8)).toBe("2026-03-04T10:30:00"); // t="d" without a date style stays as written
    expect(v(sh, 0, 9)).toBe("1500");
    expect(sh.cell(0, 20)).toBeNull();
    expect(sh.cell(5, 0)).toBeNull();
    expect(sh.cell(-1, 0)).toBeNull();
    expect(sh.rows).toBe(1);
    expect(sh.cols).toBe(10);
  });
  test("t=\"d\" cells with a date style show the date, and follow date1904", async () => {
    const styles = STYLES("", "<font/>", FILL, '<xf numFmtId="0"/><xf numFmtId="14"/>');
    const body = '<row r="1"><c r="A1" s="1" t="d"><v>2026-03-04T12:00:00</v></c><c r="B1" s="1" t="d"><v>2023-03-15</v></c></row>';
    const a = (await load({ sheets: [{ name: "D", xml: worksheet(body) }], styles })).sh;
    expect([v(a, 0, 0), v(a, 0, 1), a.cell(0, 1)!.n]).toEqual(["04.03.2026", "15.03.2023", 45000]);
    const b = (await load({ sheets: [{ name: "D", xml: worksheet(body) }], styles, date1904: true })).sh;
    expect(v(b, 0, 1)).toBe("15.03.2023");
  });
  test("cells without r are sequential, rows without r too, rows may be skipped, cells out of order", async () => {
    const body = '<row><c><v>1</v></c><c><v>2</v></c><c r="D1"><v>4</v></c><c><v>5</v></c></row>'
      + '<row><c t="inlineStr"><is><t>zweite</t></is></c></row>'
      + '<row r="6"><c r="C6"><v>3</v></c><c r="A6"><v>1</v></c><c r="B6"><v>2</v></c></row>';
    const { sh } = await load({ sheets: [{ name: "R", xml: worksheet(body) }] });
    expect([0, 1, 2, 3, 4].map(c => v(sh, 0, c))).toEqual(["1", "2", undefined, "4", "5"]);
    expect(v(sh, 1, 0)).toBe("zweite");
    expect(sh.cell(2, 0)).toBeNull();
    expect(sh.cell(4, 0)).toBeNull();
    expect([0, 1, 2].map(c => v(sh, 5, c))).toEqual(["1", "2", "3"]);
    expect(sh.rows).toBe(6);
  });
  test("merges, frozen panes, column widths, row heights, default sizes, hidden rows and columns", async () => {
    const before = '<sheetViews><sheetView><pane xSplit="2" ySplit="3" topLeftCell="C4" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="13.5"/><cols><col min="1" max="1" width="30" customWidth="1"/><col min="3" max="4" width="8.43"/><col min="5" max="5" width="0" hidden="1"/></cols>';
    const body = '<row r="1" ht="30" customHeight="1"><c r="A1"><v>1</v></c></row><row r="2" ht="13.5"><c r="A2"/></row><row r="3" hidden="1"><c r="A3"><v>3</v></c></row><row r="4" ht="13.5"><c r="A4"><v>4</v></c></row>';
    const { sh } = await load({ sheets: [{ name: "L", xml: worksheet(body, before, '<mergeCells count="2"><mergeCell ref="A1:B2"/><mergeCell ref="D5:D5"/><mergeCell ref="C3:E3"/></mergeCells>') }] });
    expect(sh.merges).toEqual([{ r0: 0, c0: 0, r1: 1, c1: 1 }, { r0: 2, c0: 2, r1: 2, c1: 4 }]);
    expect(sh.frozen).toEqual({ rows: 3, cols: 2 });
    expect(sh.colWidth(0)).toBe(210);
    expect(sh.colWidth(1)).toBe(64);
    expect(sh.colWidth(2)).toBe(59);
    expect(sh.colWidth(4)).toBe(0);
    expect(sh.rowHeight(0)).toBe(40);
    expect(sh.rowHeight(1)).toBe(18);
    expect(sh.rowHeight(2)).toBe(0);
    expect(sh.rowHeight(3)).toBe(18);
    expect(sh.rowHeight(99)).toBe(18);
    const d = await load({ sheets: [{ name: "D", xml: worksheet('<row r="1"><c r="A1"><v>1</v></c></row>') }] });
    expect(d.sh.rowHeight(0)).toBe(20);
    expect(d.sh.colWidth(0)).toBe(64);
  });
  test("a blank cell is kept only when its style paints a fill", async () => {
    const styles = STYLES("", '<font/>', FILL + '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>', '<xf numFmtId="0"/><xf numFmtId="0" fillId="2"/>');
    const { sh } = await load({ sheets: [{ name: "B", xml: worksheet('<row r="1"><c r="A1" s="1"/><c r="B1"/><c r="C1" s="0"/></row>') }], styles });
    expect(sh.cell(0, 0)).toEqual({ v: "", s: 1 });
    expect(sh.cell(0, 1)).toBeNull();
    expect(sh.cell(0, 2)).toBeNull();
  });
});

describe("styles", () => {
  const theme = '<a:theme xmlns:a="x"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2></a:clrScheme></a:themeElements></a:theme>';
  const fonts = '<font/><font><b/><i/><u/><strike/><color rgb="FFFF0000"/></font><font><b val="0"/><color theme="4"/></font><font><color theme="1"/></font>';
  const fills = FILL + '<fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="5"/></patternFill></fill>';
  const xfs = '<xf numFmtId="0" fontId="0" fillId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="2"><alignment horizontal="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="3"/>'
    + '<xf numFmtId="0" fontId="3" fillId="0"><alignment horizontal="left"/></xf>';
  test("bold, italic, underline, strike, rgb and theme colours, fills, alignment, wrap; index = cellXfs index", async () => {
    const body = '<row r="1"><c r="A1" s="0"><v>1</v></c><c r="B1" s="1" t="inlineStr"><is><t>x</t></is></c><c r="C1" s="2" t="inlineStr"><is><t>y</t></is></c><c r="D1" s="3"><v>4</v></c></row>';
    const { sh } = await load({ sheets: [{ name: "S", xml: worksheet(body) }], styles: STYLES("", fonts, fills, xfs), theme });
    expect(sh.styles[1]).toEqual({ bold: true, italic: true, underline: true, strike: true, color: "#ff0000", fill: "#ddebf7", align: "center", wrap: true });
    expect(sh.styles[2]).toEqual({ color: "#4472c4", fill: "#ed7d31" });
    expect(sh.styles[3]).toEqual({ align: "left" }); // theme 1 is black: left to the default
    expect(sh.cell(0, 1)!.s).toBe(1);
    expect(sh.cell(0, 2)!.s).toBe(2);
    expect(sh.cell(0, 3)!.s).toBe(3); // a number with an explicit alignment keeps it
    expect(sh.styles[sh.cell(0, 0)!.s!].align).toBe("right"); // a plain number is right aligned
  });
  test("without theme the theme colours are skipped", async () => {
    const body = '<row r="1"><c r="A1" s="2" t="inlineStr"><is><t>y</t></is></c></row>';
    const { sh } = await load({ sheets: [{ name: "S", xml: worksheet(body) }], styles: STYLES("", fonts, fills, xfs) });
    expect(sh.styles[2]).toEqual({});
  });
});

describe("workbook", () => {
  const sheets = [
    { name: "Eins & Co", xml: worksheet('<row r="1"><c r="A1"><v>1</v></c></row>') },
    { name: "Versteckt", xml: worksheet('<row r="1"><c r="A1"><v>2</v></c></row>'), hidden: true },
    { name: "Drei", xml: worksheet('<row r="1"><c r="A1"><v>3</v></c></row>') },
  ];
  test("sheet names, hidden state, activeTab; sheets found through rels", async () => {
    const wb = await openXlsx(bytesOf(xlsxFile({ sheets, activeTab: 2 })));
    expect(wb.sheets).toEqual([{ name: "Eins & Co", hidden: false }, { name: "Versteckt", hidden: true }, { name: "Drei", hidden: false }]);
    expect(wb.active).toBe(2);
    expect(v(await wb.load(1), 0, 0)).toBe("2");
    expect(v(await wb.load(2), 0, 0)).toBe("3");
    await expect(wb.load(7)).rejects.toThrow();
  });
  test("a rels target that is not sheetN.xml, and an absolute one", async () => {
    const z = xlsxFile({ sheets: [sheets[0], sheets[2]] });
    // rename the entries inside the package: rebuild with other paths
    const re = (await import("../viewer/read/zip")).openZip;
    const zip = (await re(bytesOf(z)))!;
    const files = [...zip.entries.keys()].map(n => ({ name: n }));
    const out = await Promise.all(files.map(async f => {
      let name = f.name, data = (await zip.text(f.name))!;
      if (name === "xl/worksheets/sheet1.xml") name = "xl/worksheets/gross.xml";
      if (name === "xl/worksheets/sheet2.xml") name = "xl/ws/zwei.xml";
      if (name === "xl/_rels/workbook.xml.rels") data = data.replace("worksheets/sheet1.xml", "worksheets/gross.xml").replace("worksheets/sheet2.xml", "/xl/ws/zwei.xml");
      return { name, data };
    }));
    const wb = await openXlsx(bytesOf(zipWrite(out)));
    expect(v(await wb.load(0), 0, 0)).toBe("1");
    expect(v(await wb.load(1), 0, 0)).toBe("3");
  });
  test("not an xlsx: the German message", async () => {
    const msg = "Diese Datei lässt sich nicht lesen.";
    await expect(openXlsx(bytesOf(new TextEncoder().encode("kein zip".repeat(10))))).rejects.toThrow(msg);
    await expect(openXlsx(bytesOf(zipWrite([{ name: "a.txt", data: "x" }])))).rejects.toThrow(msg);
    await expect(openXlsx(bytesOf(zipWrite([{ name: "xl/workbook.xml", data: "<workbook><sheets/></workbook>" }])))).rejects.toThrow(msg);
  });
  test("progress: first call after about 60 rows, then done once; same Sheet; second load returns it", async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join("");
    const wb = await openXlsx(bytesOf(xlsxFile({ sheets: [{ name: "P", xml: worksheet(rows) }], store: true })));
    const seen: { rows: number; done: boolean; s: Sheet }[] = [];
    const sh = await wb.load(0, s => seen.push({ rows: s.rows, done: s.done, s }));
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen[0].rows).toBeGreaterThanOrEqual(60);
    expect(seen.every(x => x.s === sh)).toBe(true);
    expect(seen.filter(x => x.done).length).toBe(1);
    expect(seen[seen.length - 1].done).toBe(true);
    expect(sh.rows).toBe(3000);
    expect(await wb.load(0)).toBe(sh);
    let again = 0;
    expect(await wb.load(0, () => again++)).toBe(sh);
    expect(again).toBe(1);
  });
  test("a small sheet reports once, done", async () => {
    const wb = await openXlsx(bytesOf(xlsxFile({ sheets })));
    const calls: boolean[] = [];
    await wb.load(0, s => calls.push(s.done));
    expect(calls).toEqual([true]);
  });
  test("abort rejects with AbortError and a later load starts over", async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join("");
    const wb = await openXlsx(bytesOf(xlsxFile({ sheets: [{ name: "P", xml: worksheet(rows) }] })));
    const ac = new AbortController();
    const p = wb.load(0, () => ac.abort(), ac.signal);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    const again = await wb.load(0);
    expect(again.done).toBe(true);
    expect(again.rows).toBe(5000);
    expect(wb.load(0, undefined, AbortSignal.abort())).resolves.toBe(again);
  });
});

describe("XmlScanner", () => {
  test("the same events whatever the piece size: tags, text and comments cut anywhere", () => {
    const xml = '<?xml version="1.0"?><!-- ein > Kommentar --><a x="1" y=\'2 > 3\'><b>text &amp; mehr</b><c/><![CDATA[roh <x>]]><d>  </d></a>';
    const run = (size: number) => {
      const ev: string[] = [], sc = new XmlScanner({ open: (n, a, s) => ev.push(`<${n}${a}${s ? "/" : ""}>`), close: n => ev.push(`</${n}>`), text: t => ev.push(`"${t}"`) });
      for (let i = 0; i < xml.length; i += size) sc.feed(xml.slice(i, i + size));
      return ev.join("");
    };
    const whole = run(xml.length);
    expect(whole).toContain('"text &amp; mehr"');
    expect(whole).toContain('"roh <x>"'.replace("<x>", "<x>"));
    for (const n of [1, 2, 3, 5, 7, 11]) expect(run(n).replace(/""/g, "")).toBe(whole);
  });
});
