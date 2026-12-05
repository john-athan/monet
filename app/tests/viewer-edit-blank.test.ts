// "Neu": the empty files (viewer/edit/blank.ts) open in the readers, take an edit, and are what the server sniffs them as.
import { describe, expect, test } from "bun:test";
import { bytesOf } from "../tools/viewer-fixtures";
import { openDocx } from "../viewer/read/docx";
import { openXlsx } from "../viewer/read/xlsx";
import { openZip } from "../viewer/read/zip";
import { DocxEdit } from "../viewer/edit/docx";
import { openBook, saveXlsx } from "../viewer/edit/xlsx";
import { EditLog } from "../viewer/edit/log";
import { BLANK_FORMATS, blankFile, freshName } from "../viewer/edit/blank";
import { sniffDoc } from "../server/docsniff";

const src = (b: Uint8Array) => ({ size: b.length, read: (o: number, l: number) => b.subarray(o, o + l) });
function wellFormed(xml: string): boolean {
  const r = Bun.spawnSync(["python3", "-I", "-c", "import sys,xml.dom.minidom as m; m.parseString(sys.stdin.buffer.read())"], { stdin: new TextEncoder().encode(xml) });
  return r.exitCode === 0;
}

describe("blank files", () => {
  test("every format is sniffed as itself", () => {
    for (const f of BLANK_FORMATS) expect(sniffDoc(src(blankFile(f)), `x.${f}`)?.format).toBe(f);
  });
  test("two new files made a second apart are not the same bytes (the server keys files by their hash)", () => {
    const a = blankFile("docx", new Date(2026, 11, 5, 10, 0, 0)), b = blankFile("docx", new Date(2026, 11, 5, 10, 0, 1));
    expect(Bun.hash(a)).not.toBe(Bun.hash(b));
  });
  test("every part of the zips is well formed xml", async () => {
    for (const f of ["docx", "xlsx", "pptx"] as const) {
      const z = (await openZip(bytesOf(blankFile(f))))!;
      for (const name of z.entries.keys()) expect(wellFormed((await z.text(name))!)).toBe(true);
    }
  });
  test("docx: one empty paragraph, then typed text and a heading survive a save", async () => {
    const bytes = blankFile("docx");
    const doc = await openDocx(bytesOf(bytes));
    expect(doc.blocks.length).toBe(1);
    const ed = await DocxEdit.open(bytesOf(bytes), doc.env!);
    ed.apply(ed.setText(ed.recs[0].id, 0, 0, "Hallo Welt")!);
    expect(ed.styleFor("h1")).toBe("Heading1");
    const back = await openDocx(bytesOf(await ed.toBytes()));
    expect(back.blocks[0].t === "p" && back.blocks[0].runs.map(r => r.text).join("")).toBe("Hallo Welt");
  });
  test("xlsx: one empty sheet, then a typed cell survives a save", async () => {
    const bytes = blankFile("xlsx");
    const wb = await openXlsx(bytesOf(bytes));
    expect(wb.sheets.map(s => s.name)).toEqual(["Tabelle1"]);
    const book = (await openBook(bytesOf(bytes), wb))!;
    const m = book.attach(book.sheets[0], await wb.load(0));
    new EditLog().push(m.opType(0, 0, "Miete"));
    const wb2 = await openXlsx(bytesOf(await saveXlsx(book)));
    expect((await wb2.load(0)).cell(0, 0)?.v).toBe("Miete");
  });
  test("pptx: LibreOffice converts it to a one-page PDF (where it is installed; the server renders with it)", async () => {
    const soffice = Bun.which("soffice");
    if (!soffice) return;
    const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join((await import("node:os")).tmpdir(), "monet-pptx-"));
    try {
      writeFileSync(join(dir, "n.pptx"), blankFile("pptx"));
      const p = Bun.spawnSync([soffice, `-env:UserInstallation=file://${dir}/lo`, "--headless", "--convert-to", "pdf", "--outdir", dir, join(dir, "n.pptx")], { stdout: "ignore", stderr: "ignore" });
      expect(p.exitCode).toBe(0);
      expect(existsSync(join(dir, "n.pdf"))).toBe(true);
      const info = Bun.spawnSync(["pdfinfo", join(dir, "n.pdf")]).stdout.toString();
      if (info) expect(info).toMatch(/Pages:\s+1\b/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
  test("names: the first free one", () => {
    const have = new Set(["Neues Dokument.docx", "Neues Dokument 2.docx"]);
    expect(freshName("docx", n => have.has(n))).toBe("Neues Dokument 3.docx");
    expect(freshName("md", () => false)).toBe("Neue Notiz.md");
  });
});
