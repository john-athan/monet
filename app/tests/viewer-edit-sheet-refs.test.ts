// Cell references in formulas: what moves on insert and delete, what a copy shifts, German input, the row and column maps.
import { describe, expect, test } from "bun:test";
import { AxisMap, applyOp, cellRef, moveSpan, parseCell, replay, shiftRel, shiftSqref, storedFormula } from "../viewer/edit/refs";
import { daysFromCivil, parseGermanDate, parseGermanNumber, parseTime, serialOfDate } from "../viewer/read/numfmt";

const ins = (at: number, n = 1) => ({ k: "rows", sheet: "S", at, n, del: false }) as const;
const del = (at: number, n = 1) => ({ k: "rows", sheet: "S", at, n, del: true }) as const;
const insC = (at: number, n = 1) => ({ k: "cols", sheet: "S", at, n, del: false }) as const;
const delC = (at: number, n = 1) => ({ k: "cols", sheet: "S", at, n, del: true }) as const;

describe("references move with rows and columns", () => {
  test("insert rows: refs at or below move, above stay, $ does not matter", () => {
    expect(applyOp("A1+A2+$A$3+A$4+$A5", "S", ins(2))).toBe("A1+A2+$A$4+A$5+$A6");
    expect(applyOp("SUM(A1:A5)", "S", ins(2))).toBe("SUM(A1:A6)");
    expect(applyOp("SUM(A3:A5)", "S", ins(2))).toBe("SUM(A4:A6)");
    expect(applyOp("A:A+1:1+2:3", "S", ins(0, 2))).toBe("A:A+3:3+4:5");
  });
  test("delete rows: refs into them are #REF!, ranges shrink, later refs move up", () => {
    expect(applyOp("A1+A2+A3", "S", del(1))).toBe("A1+#REF!+A2");
    expect(applyOp("SUM(A1:A5)", "S", del(1, 2))).toBe("SUM(A1:A3)");
    expect(applyOp("SUM(A2:A3)", "S", del(1, 2))).toBe("SUM(#REF!)");
    expect(applyOp("SUM(A3:A9)", "S", del(1, 3))).toBe("SUM(A2:A6)");
  });
  test("columns", () => {
    expect(applyOp("B2+$C$3", "S", insC(1))).toBe("C2+$D$3");
    expect(applyOp("SUM(B:D)", "S", delC(2))).toBe("SUM(B:C)");
    expect(applyOp("B2*3", "S", delC(1))).toBe("#REF!*3");
  });
  test("other sheets: only references to the changed sheet move", () => {
    expect(applyOp("Daten!A5+A5", "Other", { k: "rows", sheet: "daten", at: 0, n: 1, del: false })).toBe("Daten!A6+A5");
    expect(applyOp("'Mein Blatt'!A5+Daten!A5", "Daten", { k: "rows", sheet: "Mein Blatt", at: 0, n: 2, del: false })).toBe("'Mein Blatt'!A7+Daten!A5");
    expect(applyOp("A5", "S", { k: "rows", sheet: "Other", at: 0, n: 1, del: false })).toBe("A5");
    expect(applyOp("Daten!A5", "X", { k: "rows", sheet: "Daten", at: 0, n: 1, del: true })).toBe("Daten!A4");
    expect(applyOp("Daten!A1", "X", { k: "rows", sheet: "Daten", at: 0, n: 1, del: true })).toBe("Daten!#REF!");
  });
  test("strings, function names and look-alikes are left alone", () => {
    expect(applyOp('IF(A1="A5 and B2",LOG10(A9),"x""A3")', "S", ins(0))).toBe('IF(A2="A5 and B2",LOG10(A10),"x""A3")');
    expect(applyOp("ATAN2(A1,B1)+Tabelle1[Spalte]", "S", ins(0))).toBe("ATAN2(A2,B2)+Tabelle1[Spalte]");
    expect(applyOp("1E5+A1", "S", ins(0))).toBe("1E5+A2");
  });
  test("rename and delete a sheet", () => {
    expect(applyOp("Alt!A1+'Alt'!B2+A1", "S", { k: "rename", from: "alt", to: "Neu Blatt" })).toBe("'Neu Blatt'!A1+'Neu Blatt'!B2+A1");
    expect(applyOp("Alt!A1:B2+A1", "S", { k: "dropsheet", name: "Alt" })).toBe("#REF!+A1");
  });
  test("replay follows the own sheet's name through a rename", () => {
    const ops = [{ k: "rename", from: "S", to: "T" }, { k: "rows", sheet: "T", at: 0, n: 1, del: false }] as const;
    expect(replay("A1+S!A1", "S", ops)).toBe("A2+T!A2");
  });
  test("span arithmetic", () => {
    expect(moveSpan(3, 5, 4, 1, false)).toEqual([3, 6]);
    expect(moveSpan(3, 5, 0, 2, true)).toEqual([1, 3]);
    expect(moveSpan(3, 5, 3, 3, true)).toBeNull();
  });
  test("range lists: moved, shrunk, dropped", () => {
    expect(shiftSqref("A1:B2 D5", ins(0))).toBe("A2:B3 D6");
    expect(shiftSqref("A2:B2 D5", del(1))).toBe("D4");
    expect(shiftSqref("A2", del(1))).toBe("");
  });
});

describe("copying a formula", () => {
  test("relative references shift, absolute stay", () => {
    expect(shiftRel("A1+$A$1+A$1+$A1", 2, 3)).toBe("D3+$A$1+D$1+$A3");
    expect(shiftRel("SUM(A1:A5)*B2", 1, 0)).toBe("SUM(A2:A6)*B3");
    expect(shiftRel("A1", -1, 0)).toBe("#REF!");
    expect(shiftRel("Daten!B2", 1, 1)).toBe("Daten!C3");
  });
});

describe("typed formulas", () => {
  test("German names and separators become the file's", () => {
    expect(storedFormula("=SUMME(A1;B2)")).toBe("SUM(A1,B2)");
    expect(storedFormula("=WENN(A1>1,5;\"ja; nein\";\"x\")")).toBe('IF(A1>1.5,"ja; nein","x")');
    expect(storedFormula("=SUM(A1,B2)")).toBe("SUM(A1,B2)");
    expect(storedFormula("=A1*2")).toBe("A1*2");
  });
});

describe("numbers and dates the German way", () => {
  test("numbers", () => {
    expect(parseGermanNumber("1.234,56")).toBe(1234.56);
    expect(parseGermanNumber("1234,5")).toBe(1234.5);
    expect(parseGermanNumber("-3")).toBe(-3);
    expect(parseGermanNumber("0,5")).toBe(0.5);
    expect(parseGermanNumber("1,5E3")).toBe(1500);
    expect(parseGermanNumber("007")).toBeNaN();
    expect(parseGermanNumber("1.2.3")).toBeNaN();
    expect(parseGermanNumber("12.5")).toBeNaN();
    expect(parseGermanNumber("abc")).toBeNaN();
  });
  test("dates", () => {
    expect(parseGermanDate("3.12.2026")).toBe(46359);
    expect(parseGermanDate("03.12.26")).toBe(46359);
    expect(parseGermanDate("2026-12-03")).toBe(46359);
    expect(parseGermanDate("31.2.2026")).toBeNull();
    expect(parseGermanDate("1.1.1900")).toBe(1);
    expect(serialOfDate(1904, 1, 1, true)).toBe(0);
    expect(daysFromCivil(1970, 1, 1)).toBe(0);
    expect(parseTime("12:30")?.n).toBeCloseTo(0.520833, 5);
    expect(parseTime("25:00")).toBeNull();
  });
  test("cell names", () => { expect(cellRef(2, 27)).toBe("AB3"); expect(parseCell("$B$7")).toEqual([6, 1]); });
});

describe("AxisMap", () => {
  test("insert, delete, and the way back", () => {
    const m = new AxisMap(10);
    expect(m.plain).toBe(true);
    m.insert(3, 2);
    expect([0, 2, 3, 4, 5, 11].map(i => m.toOld(i))).toEqual([0, 2, -1, -1, 3, 9]);
    expect(m.fromOld(3)).toBe(5);
    expect(m.plain).toBe(false);
    m.remove(3, 2);
    expect(m.plain).toBe(true);
    m.remove(8, 2);
    expect(m.plain).toBe(false);
    expect(m.length).toBe(8);
    expect(m.fromOld(9)).toBe(-1);
  });
  test("growing at the end keeps it plain", () => {
    const m = new AxisMap(3);
    m.ensure(6);
    expect(m.plain).toBe(true);
    expect(m.toOld(4)).toBe(-1);
    m.insert(5, 1);
    expect(m.length).toBe(7);
  });
});
