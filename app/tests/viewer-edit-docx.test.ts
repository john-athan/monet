// edit/docx.ts: the model of paragraphs, and the file it writes (docs/viewer.md, "Editing").
import { describe, expect, test } from "bun:test";
import { IMG_REL, PNG1, bytesOf, docxFile, drawing, li, longDocx, p, para } from "../tools/viewer-fixtures";
import { openDocx } from "../viewer/read/docx";
import { openZip } from "../viewer/read/zip";
import { DocxEdit, type Chg } from "../viewer/edit/docx";
import { serPara } from "../viewer/edit/docxpara";
import type { Block } from "../viewer/types";

async function load(body: string, extra: Partial<Parameters<typeof docxFile>[0]> = {}) {
  const bytes = docxFile({ body, ...extra });
  const doc = await openDocx(bytesOf(bytes));
  const ed = await DocxEdit.open(bytesOf(bytes), doc.env!);
  return { bytes, doc, ed, id: (n: number) => ed.recs[n].id };
}
const xmlOf = async (b: Uint8Array, name = "word/document.xml") => (await (await openZip(bytesOf(b)))!.text(name))!;
async function saved(ed: DocxEdit) {
  const out = await ed.toBytes();
  const doc = await openDocx(bytesOf(out));
  return { out, doc, xml: await xmlOf(out) };
}
const texts = (bl: Block[]): string[] => bl.map(b => (b.t === "p" ? b.runs.map(r => r.text).join("") : b.t));
function wellFormed(xml: string): boolean {
  const r = Bun.spawnSync(["python3", "-I", "-c", "import sys,xml.dom.minidom as m; m.parseString(sys.stdin.buffer.read())"], { stdin: new TextEncoder().encode(xml) });
  return r.exitCode === 0;
}
const run = (c: Chg | null | undefined, ed: DocxEdit) => { expect(c).toBeTruthy(); ed.apply(c!); return c!; };

describe("text", () => {
  test("typing changes one paragraph; the others stay the bytes they were", async () => {
    const a = p("Eins"), b = `<w:p w:rsidR="00AA"><w:bookmarkStart w:id="0" w:name="m"/><w:r><w:rPr><w:b/></w:rPr><w:t>Zwei</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>`, c = p("Drei");
    const { ed, id } = await load(a + b + c + `<w:sectPr><w:pgSz w:w="11906"/></w:sectPr>`);
    run(ed.setText(id(1), 4, 0, " und mehr"), ed);
    const { doc, xml } = await saved(ed);
    expect(texts(doc.blocks)).toEqual(["Eins", "Zwei und mehr", "Drei"]);
    expect(xml).toContain(a + `<w:p w:rsidR="00AA"><w:bookmarkStart w:id="0" w:name="m"/><w:r><w:rPr><w:b/></w:rPr><w:t>Zwei und mehr</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>` + c + `<w:sectPr><w:pgSz w:w="11906"/></w:sectPr>`);
    expect(wellFormed(xml)).toBe(true);
  });
  test("leading and trailing spaces keep xml:space, special characters are escaped", async () => {
    const { ed, id } = await load(p("a"));
    run(ed.setText(id(0), 1, 0, " & <b> "), ed);
    const { doc, xml } = await saved(ed);
    expect(texts(doc.blocks)).toEqual(["a & <b> "]);
    expect(xml).toContain('xml:space="preserve"');
    expect(wellFormed(xml)).toBe(true);
  });
  test("undo and redo are the inverse change", async () => {
    const { ed, id } = await load(p("Eins") + p("Zwei"));
    const before = ed.documentXml();
    const c = run(ed.setText(id(0), 0, 4, "Neu"), ed);
    expect(ed.documentXml()).not.toBe(before);
    ed.revert(c);
    expect(ed.documentXml()).toBe(before);
    ed.apply(c);
    expect(texts((await saved(ed)).doc.blocks)).toEqual(["Neu", "Zwei"]);
  });
  test("Enter splits, the new paragraph has the kind; after a heading it is body text; the list continues", async () => {
    const { ed, id } = await load(para("berschrift1", "Kopfzeile") + li(1, 0, "Punkt"));
    const h = ed.replaceRange({ id: id(0), off: 4 }, { id: id(0), off: 4 }, ["", ""])!;
    ed.apply(h.chg);
    const l = ed.replaceRange({ id: id(2), off: 2 }, { id: id(2), off: 2 }, ["", ""])!;
    ed.apply(l.chg);
    const { doc, xml } = await saved(ed);
    const bl = doc.blocks as (Block & { t: "p" })[];
    expect(texts(bl)).toEqual(["Kopf", "zeile", "Pu", "nkt"]);
    expect(bl.map(b => b.style)).toEqual(["h1", "p", "p", "p"]);
    expect(bl.map(b => !!b.list)).toEqual([false, false, true, true]);
    expect(wellFormed(xml)).toBe(true);
  });
  test("Backspace at the start joins with the paragraph before; Delete at the end joins the next; the second one is gone from the file", async () => {
    const { ed, id } = await load(p("Eins") + p("Zwei") + p("Drei") + p("Vier"));
    const j = ed.replaceRange({ id: id(0), off: 4 }, { id: id(1), off: 0 }, [""])!;
    expect(j.caret).toEqual({ id: id(0), off: 4 });
    ed.apply(j.chg);
    const k = ed.replaceRange({ id: id(1), off: 4 }, { id: id(2), off: 0 }, [""])!; // recs shifted: "Drei" is now 1
    ed.apply(k.chg);
    const { doc, xml } = await saved(ed);
    expect(texts(doc.blocks)).toEqual(["EinsZwei", "DreiVier"]);
    expect(wellFormed(xml)).toBe(true);
  });
  test("paste: lines become paragraphs; a range over several paragraphs is replaced", async () => {
    const { ed, id } = await load(p("Anfang Ende") + p("Mitte") + p("Rest"));
    const r = ed.replaceRange({ id: id(0), off: 7 }, { id: id(2), off: 2 }, ["x", "y", "z"])!;
    ed.apply(r.chg);
    expect(texts((await saved(ed)).doc.blocks)).toEqual(["Anfang x", "y", "zst"]);
  });
  test("a paragraph inside a table cell can be edited; joining does not cross cells", async () => {
    const cell = (t: string) => `<w:tc><w:tcPr/>${p(t)}</w:tc>`;
    const { ed, id } = await load(`<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${cell("A")}${cell("B")}</w:tr></w:tbl>` + p("Danach"));
    expect(ed.replaceRange({ id: id(0), off: 1 }, { id: id(1), off: 0 }, [""])).toBeNull();
    run(ed.setText(id(1), 1, 0, "x"), ed);
    const { doc, xml } = await saved(ed);
    const t = doc.blocks[0] as Extract<Block, { t: "table" }>;
    expect(texts(t.rows[0].cells[1].blocks)).toEqual(["Bx"]);
    expect(wellFormed(xml)).toBe(true);
  });
});

describe("formats", () => {
  test("bold on a selection splits the run; a second time takes it off; italic and underline", async () => {
    const { ed, id } = await load(`<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Hallo schöne Welt</w:t></w:r></w:p>`);
    run(ed.format({ id: id(0), off: 6 }, { id: id(0), off: 12 }, "b"), ed);
    let runs = ((await saved(ed)).doc.blocks[0] as Extract<Block, { t: "p" }>).runs;
    expect(runs).toEqual([{ text: "Hallo ", i: true }, { text: "schöne", i: true, b: true }, { text: " Welt", i: true }]);
    const c = run(ed.format({ id: id(0), off: 6 }, { id: id(0), off: 12 }, "b"), ed);
    runs = ((await saved(ed)).doc.blocks[0] as Extract<Block, { t: "p" }>).runs;
    expect(runs).toEqual([{ text: "Hallo schöne Welt", i: true }]);
    ed.revert(c);
    run(ed.format({ id: id(0), off: 0 }, { id: id(0), off: 5 }, "u"), ed);
    const x = await xmlOf((await saved(ed)).out);
    expect(x).toContain('<w:u w:val="single"/>');
    expect(wellFormed(x)).toBe(true);
  });
  test("a run keeps the rPr it had; bold over a character style that is bold stays off with w:val=0", async () => {
    const { ed, id } = await load(`<w:p><w:r><w:rPr><w:rStyle w:val="Fett"/><w:color w:val="FF0000"/></w:rPr><w:t>stark</w:t></w:r></w:p>`);
    run(ed.format({ id: id(0), off: 0 }, { id: id(0), off: 5 }, "b"), ed);
    const { doc, xml } = await saved(ed);
    expect((doc.blocks[0] as Extract<Block, { t: "p" }>).runs).toEqual([{ text: "stark", color: "#ff0000" }]);
    expect(xml).toContain('<w:rStyle w:val="Fett"/>');
    expect(xml).toContain('<w:b w:val="0"/>');
  });
});

describe("kinds and lists", () => {
  test("kind: the style the document has; a missing Heading 3 is added to styles.xml", async () => {
    const { ed, id } = await load(p("Text") + p("Noch"));
    run(ed.setKind([id(0)], "h1"), ed);
    run(ed.setKind([id(1)], "h3"), ed);
    const { doc, out } = await saved(ed);
    expect((doc.blocks as any[]).map(b => b.style)).toEqual(["h1", "h3"]);
    const xml = await xmlOf(out);
    expect(xml).toContain('<w:pStyle w:val="berschrift1"/>');
    const st = await xmlOf(out, "word/styles.xml");
    expect(st).toContain('w:styleId="Heading3"');
    expect(wellFormed(st)).toBe(true);
    // and back to body text
    run(ed.setKind([id(0)], "p"), ed);
    expect(((await saved(ed)).doc.blocks[0] as any).style).toBe("p");
  });
  test("a list uses the numbering the document has; off removes it", async () => {
    const { ed, id } = await load(p("Eins") + p("Zwei"));
    run(ed.setList([id(0), id(1)], "bullet"), ed);
    let s = await saved(ed);
    expect((s.doc.blocks as any[]).map(b => b.list?.marker)).toEqual(["•", "•"]);
    expect(s.xml).toContain('<w:numId w:val="1"/>');
    run(ed.setList([id(0), id(1)], "bullet"), ed);
    s = await saved(ed);
    expect((s.doc.blocks as any[]).map(b => b.list)).toEqual([undefined, undefined]);
    run(ed.setList([id(0)], "number"), ed);
    s = await saved(ed);
    expect((s.doc.blocks[0] as any).list.marker).toBe("1.");
    expect(wellFormed(s.xml)).toBe(true);
  });
  test("no numbering part: one abstract numbering for each type is added, with content type and relationship", async () => {
    const bytes = docxFile({ body: p("Eins") + p("Zwei") });
    // a docx without numbering.xml
    const { zipWrite } = await import("../tools/viewer-fixtures");
    const z = await openZip(bytesOf(bytes))!;
    const files = [...z!.entries.keys()].filter(n => n !== "word/numbering.xml");
    const parts = await Promise.all(files.map(async n => ({ name: n, data: (await z!.bytes(n))! })));
    const fix = parts.map(x => x.name === "[Content_Types].xml" ? { ...x, data: new TextEncoder().encode(new TextDecoder().decode(x.data).replace(/<Override PartName="\/word\/numbering.xml"[^>]*>/, "")) } : x.name === "word/_rels/document.xml.rels" ? { ...x, data: new TextEncoder().encode(new TextDecoder().decode(x.data).replace(/<Relationship Id="rIdN"[^>]*>/, "")) } : x);
    const b2 = zipWrite(fix);
    const doc = await openDocx(bytesOf(b2));
    const ed = await DocxEdit.open(bytesOf(b2), doc.env!);
    run(ed.setList([ed.recs[0].id], "bullet"), ed);
    run(ed.setList([ed.recs[1].id], "number"), ed);
    const s = await saved(ed);
    const num = await xmlOf(s.out, "word/numbering.xml");
    expect(num.match(/<w:abstractNum /g)?.length).toBe(2);
    expect(num.indexOf("<w:abstractNum ")).toBeLessThan(num.indexOf("<w:num "));
    expect(await xmlOf(s.out, "[Content_Types].xml")).toContain("/word/numbering.xml");
    expect(await xmlOf(s.out, "word/_rels/document.xml.rels")).toContain('Target="numbering.xml"');
    expect((s.doc.blocks as any[]).map(b => b.list?.marker)).toEqual(["•", "1."]);
    expect(wellFormed(num)).toBe(true);
  });
});

describe("pictures and tracked changes", () => {
  test("deleting a picture removes the drawing run and keeps the text", async () => {
    const { ed, doc } = await load(`<w:p><w:r><w:t>vor </w:t></w:r>${drawing(952500, 952500)}<w:r><w:t> nach</w:t></w:r></w:p>` + p("Ende"), { rels: IMG_REL, media: { "word/media/image1.png": PNG1 } });
    const img = doc.blocks.find(b => b.t === "img") as Extract<Block, { t: "img" }>;
    expect(img.pi).toBe(0); expect(img.ord).toBe(0);
    run(ed.deleteImage(img.pi!, img.ord!), ed);
    const s = await saved(ed);
    expect(texts(s.doc.blocks)).toEqual(["vor  nach", "Ende"]);
    expect(s.xml).not.toContain("w:drawing");
  });
  const TC = `<w:p><w:r><w:t xml:space="preserve">alt </w:t></w:r><w:del w:id="5" w:author="A"><w:r><w:delText>weg</w:delText></w:r></w:del><w:ins w:id="6" w:author="A"><w:r><w:t>neu</w:t></w:r></w:ins></w:p>`;
  test("the reader shows insertions and deletions", async () => {
    const { doc } = await load(TC);
    const runs = (doc.blocks[0] as Extract<Block, { t: "p" }>).runs;
    expect(runs).toEqual([{ text: "alt " }, { text: "weg", tc: "del", tid: "5" }, { text: "neu", tc: "ins", tid: "6" }]);
  });
  test("accept all: the deletion goes, the insertion stays; reject all: the reverse", async () => {
    const a = await load(TC);
    expect(a.ed.countChanges()).toBe(2);
    run(a.ed.resolve(true), a.ed);
    let s = await saved(a.ed);
    expect(texts(s.doc.blocks)).toEqual(["alt neu"]);
    expect(s.xml).not.toContain("<w:ins"); expect(s.xml).not.toContain("<w:del");
    const b = await load(TC);
    const c = run(b.ed.resolve(false), b.ed);
    s = await saved(b.ed);
    expect(texts(s.doc.blocks)).toEqual(["alt weg"]);
    expect(s.xml).toContain("<w:t>weg</w:t>");
    expect(s.xml).not.toContain("delText");
    expect(wellFormed(s.xml)).toBe(true);
    b.ed.revert(c);
    expect(b.ed.countChanges()).toBe(2);
  });
  test("one change by its id", async () => {
    const { ed, id } = await load(TC);
    run(ed.resolve(true, { id: id(0), tid: "6" }), ed);
    const s = await saved(ed);
    expect(s.xml).toContain('<w:del w:id="5"');
    expect(texts(s.doc.blocks)).toEqual(["alt wegneu"]);
  });
});

describe("find and replace, and the rest of the file", () => {
  test("a match across runs is replaced in the formatting of the run where it starts", async () => {
    const { ed, id } = await load(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Haus</w:t></w:r><w:r><w:t>tür offen</w:t></w:r></w:p>`);
    run(ed.replaceMany([{ id: id(0), from: 0, to: 7 }], "Tor"), ed);
    const s = await saved(ed);
    expect((s.doc.blocks[0] as Extract<Block, { t: "p" }>).runs).toEqual([{ text: "Tor", b: true }, { text: " offen" }]);
  });
  test("everything else stays: headers, other parts and untouched paragraphs, byte for byte; a long file", async () => {
    const bytes = longDocx(3000);
    const doc = await openDocx(bytesOf(bytes));
    const ed = await DocxEdit.open(bytesOf(bytes), doc.env!);
    const orig = await xmlOf(bytes);
    expect(ed.documentXml()).toBe(orig);
    // every paragraph the reader numbered is the one the editor finds
    const bad = doc.blocks.filter(b => b.t === "p" && b.pi !== undefined && !b.split).filter(b => ed.text(ed.recs[(b as any).pi]) !== texts([b])[0]);
    expect(bad.map(b => [(b as any).pi, texts([b])[0]])).toEqual([]);
    const target = ed.recs[500];
    run(ed.setText(target.id, 0, 0, "ZZ"), ed);
    const nx = ed.documentXml();
    const i = orig.indexOf(ed.ser({ ...target, pm: null }));
    expect(nx.slice(0, i)).toBe(orig.slice(0, i));
    expect(nx.length).toBeGreaterThan(orig.length);
    const s = await saved(ed);
    expect(await xmlOf(s.out, "word/styles.xml")).toBe(await xmlOf(bytes, "word/styles.xml"));
    expect(s.doc.blocks.length).toBe(doc.blocks.length);
    expect(texts(s.doc.blocks).filter((t, k) => t !== texts(doc.blocks)[k]).length).toBe(1);
  });
});

describe("typing as the page did it", () => {
  test("the change sits at the caret", async () => {
    const { diff } = await import("../viewer/ui/readedit");
    expect(diff("aaa", "aaaa", 2)).toEqual({ from: 1, removed: 0, added: "a" }); // caret pins the end of the change
    expect(diff("Hallo Welt", "Hallo schöne Welt", 12)).toEqual({ from: 5, removed: 0, added: " schöne" });
    expect(diff("Hallo Welt", "Hallo", 5)).toEqual({ from: 5, removed: 5, added: "" });
    expect(diff("abc", "aXc", 2)).toEqual({ from: 1, removed: 1, added: "X" });
  });
});
