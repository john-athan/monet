// viewer/read/docx.ts on small in-memory documents.
import { describe, expect, test } from "bun:test";
import { IMG_REL, LINK_REL, PNG1, bytesOf, docxFile, drawing, li, p, para, zipWrite } from "../tools/viewer-fixtures";
import { openDocx } from "../viewer/read/docx";
import type { Block, Doc, Run } from "../viewer/types";

const open = (body: string, extra: Partial<Parameters<typeof docxFile>[0]> = {}) => openDocx(bytesOf(docxFile({ body, ...extra })));
type P = Extract<Block, { t: "p" }>;
const text = (b: Block) => b.t === "p" ? b.runs.map(r => r.text).join("") : "";
/** a block without the numbers that tie it to its XML (pi, ord, num, split), which have their own tests */
const bare = (b: Block): Block => { const { pi, ord, num, split, ...r } = b as any; return r; };
const kinds = (d: Doc) => d.blocks.map(b => b.t === "p" ? b.style : b.t);

describe("paragraphs and styles", () => {
  test("headings through the style name even when the id is German; based-on and outlineLvl; title and quote", async () => {
    const d = await open(
      para("Titel", "Der Titel") + para("berschrift1", "Eins") + para("berschrift2", "Zwei") + para("MeineUeberschrift", "Abgeleitet")
      + para("Zitat", "Ein Zitat") + p("Mit outlineLvl", '<w:outlineLvl w:val="2"/>') + p("Normal") + para("Unbekannt", "Auch normal"));
    expect(kinds(d)).toEqual(["title", "h1", "h2", "h2", "quote", "h3", "p", "p"]);
    expect(d.outline).toEqual([{ level: 1, text: "Eins", block: 1 }, { level: 2, text: "Zwei", block: 2 }, { level: 2, text: "Abgeleitet", block: 3 }, { level: 3, text: "Mit outlineLvl", block: 5 }]);
  });
  test("style names of English documents: Heading 1, Intense Quote", async () => {
    const styles = `<w:styles xmlns:w="x"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style><w:style w:type="paragraph" w:styleId="IntenseQuote"><w:name w:val="Intense Quote"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Source Code"/></w:style></w:styles>`;
    const d = await open(para("Heading1", "H") + para("IntenseQuote", "Q") + para("Code", "x = 1"), { styles });
    expect(kinds(d)).toEqual(["h1", "quote", "code"]);
  });
  test("runs: b i u strike sup sub color highlight; equal neighbours merge; w:val=0 switches off", async () => {
    const r = (rpr: string, t: string) => `<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`;
    const d = await open(`<w:p>${r("<w:b/>", "fett ")}${r("<w:b/>", "weiter")}${r("<w:i/><w:u w:val=\"single\"/><w:strike/>", " schräg")}${r("<w:vertAlign w:val=\"superscript\"/>", "2")}${r("<w:vertAlign w:val=\"subscript\"/>", "i")}${r('<w:color w:val="FF0000"/><w:highlight w:val="yellow"/>', " bunt")}${r('<w:b w:val="0"/><w:u w:val="none"/><w:color w:val="auto"/>', " normal")}</w:p>`);
    const runs = (d.blocks[0] as P).runs;
    expect(runs).toEqual([{ text: "fett weiter", b: true }, { text: " schräg", i: true, u: true, s: true }, { text: "2", sup: true }, { text: "i", sub: true }, { text: " bunt", color: "#ff0000", mark: "#ffff00" }, { text: " normal" }]);
  });
  test("character styles: Strong gives bold", async () => {
    const d = await open(`<w:p><w:r><w:rPr><w:rStyle w:val="Fett"/></w:rPr><w:t>stark</w:t></w:r></w:p>`);
    expect((d.blocks[0] as P).runs).toEqual([{ text: "stark", b: true }]);
  });
  test("tab, line break as its own run, alignment, entities", async () => {
    const d = await open(`<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>a</w:t><w:tab/><w:t>b &amp; c</w:t><w:br/><w:t>zwei</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>`);
    expect(bare(d.blocks[0])).toEqual({ t: "p", style: "p", runs: [{ text: "a\tb & c" }, { text: "\n" }, { text: "zwei" }], align: "justify" });
    expect((d.blocks[1] as P).runs).toEqual([]);
    expect((d.blocks[1] as P).align).toBe("center");
  });
  test("deleted text is kept as a tracked deletion, inserted text, smart tags and content controls are read", async () => {
    const d = await open(`<w:p><w:r><w:t>vorher </w:t></w:r><w:del w:id="1"><w:r><w:delText>weg</w:delText><w:tab/></w:r></w:del><w:ins w:id="2"><w:r><w:t>neu </w:t></w:r></w:ins><w:smartTag w:uri="x" w:element="y"><w:r><w:t>tag </w:t></w:r></w:smartTag><w:sdt><w:sdtPr><w:alias w:val="A"/></w:sdtPr><w:sdtContent><w:r><w:t>sdt</w:t></w:r></w:sdtContent></w:sdt></w:p>`
      + `<w:sdt><w:sdtContent><w:p><w:r><w:t>Absatz im sdt</w:t></w:r></w:p></w:sdtContent></w:sdt>`);
    expect(text(d.blocks[0])).toBe("vorher weg\tneu tag sdt");
    expect((d.blocks[0] as P).runs.map(r => r.tc)).toEqual([undefined, "del", "ins", undefined]);
    expect(text(d.blocks[1])).toBe("Absatz im sdt");
  });
  test("mc:AlternateContent: the Choice is read, the Fallback is not", async () => {
    const d = await open(`<w:p><w:r><mc:AlternateContent xmlns:mc="m"><mc:Choice Requires="wps"><w:t>wahl</w:t></mc:Choice><mc:Fallback><w:t>doppelt</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>`);
    expect(text(d.blocks[0])).toBe("wahl");
  });
  test("fields keep the result and drop the instruction; fldSimple; a HYPERLINK field makes a link", async () => {
    const d = await open(
      `<w:p><w:r><w:t xml:space="preserve">Seite </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> von </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple></w:p>`
      + `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK "https://example.org/x?a=1&amp;b=2"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Link</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t> danach</w:t></w:r></w:p>`);
    expect(text(d.blocks[0])).toBe("Seite 7 von 9");
    expect((d.blocks[1] as P).runs).toEqual([{ text: "Link", href: "https://example.org/x?a=1&b=2" }, { text: " danach" }]);
  });
  test("page break splits the paragraph; a paragraph with only the break is just the break", async () => {
    const d = await open(`<w:p><w:r><w:t>vor</w:t><w:br w:type="page"/><w:t>nach</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>neue Seite</w:t></w:r></w:p>`);
    expect(d.blocks.map(b => (b.t === "p" ? text(b) : b.t))).toEqual(["vor", "break", "nach", "break", "break", "neue Seite"]);
  });
});

describe("lists", () => {
  test("bullets, numbers with counters per numId and level, deeper levels reset, startOverride", async () => {
    const d = await open(
      li(1, 0, "b1") + li(1, 1, "b1a") + li(2, 0, "n1") + li(2, 1, "n1a") + li(2, 1, "n1b") + li(2, 2, "n1b-i") + li(2, 2, "n1b-ii") + li(2, 0, "n2") + li(2, 1, "n2a") + p("Zwischentext") + li(2, 0, "n3") + li(3, 0, "ab fünf") + li(3, 0, "sechs"));
    const marks = d.blocks.map(b => (b as P).list ? `${(b as P).list!.level}:${(b as P).list!.marker}` : "-");
    expect(marks).toEqual(["0:•", "1:◦", "0:1.", "1:a)", "1:b)", "2:i.", "2:ii.", "0:2.", "1:a)", "-", "0:3.", "0:5.", "0:6."]);
  });
  test("a list style that carries numPr; numId 0 is no list", async () => {
    const styles = `<w:styles xmlns:w="x"><w:style w:type="paragraph" w:styleId="Aufzaehlung"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style></w:styles>`;
    const d = await open(para("Aufzaehlung", "A") + p("B", '<w:pStyle w:val="Aufzaehlung"/><w:numPr><w:numId w:val="0"/></w:numPr>'), { styles });
    expect((d.blocks[0] as P).list).toEqual({ level: 1, marker: "◦" });
    expect((d.blocks[1] as P).list).toBeUndefined();
  });
});

describe("tables", () => {
  const cell = (inner: string, pr = "") => `<w:tc><w:tcPr>${pr}</w:tcPr>${inner}</w:tc>`;
  test("rows, cells, gridSpan, vMerge continuation left empty, nested table", async () => {
    const inner = `<w:tbl><w:tr>${cell(p("i1"))}${cell(p("i2"))}</w:tr></w:tbl>`;
    const d = await open(p("davor") + `<w:tbl><w:tblGrid/><w:tr>${cell(p("A"), '<w:vMerge w:val="restart"/>')}${cell(p("B"))}${cell(p("C"))}</w:tr><w:tr>${cell(p("verdeckt"), "<w:vMerge/>")}${cell(p("breit"), '<w:gridSpan w:val="2"/>')}</w:tr><w:tr>${cell(inner + p("nach innen"))}</w:tr></w:tbl>` + p("danach"));
    expect(kinds(d)).toEqual(["p", "table", "p"]);
    const t = d.blocks[1] as Extract<Block, { t: "table" }>;
    expect(t.rows.length).toBe(3);
    expect(t.rows[0].cells.map(c => text(c.blocks[0]))).toEqual(["A", "B", "C"]);
    expect(t.rows[1].cells[0].blocks).toEqual([]);
    expect(text(t.rows[1].cells[1].blocks[0])).toBe("breit");
    expect(t.rows[1].cells[1].span).toBe(2);
    expect(t.rows[0].cells[0].span).toBeUndefined();
    const c = t.rows[2].cells[0].blocks;
    expect(c.map(b => b.t)).toEqual(["table", "p"]);
    const nested = c[0] as Extract<Block, { t: "table" }>;
    expect(nested.rows[0].cells.map(x => text(x.blocks[0]))).toEqual(["i1", "i2"]);
    expect(text(c[1])).toBe("nach innen");
  });
  test("headings inside a table are not in the outline", async () => {
    const d = await open(para("berschrift1", "Draußen") + `<w:tbl><w:tr><w:tc>${para("berschrift1", "Drinnen")}</w:tc></w:tr></w:tbl>`);
    expect(d.outline).toEqual([{ level: 1, text: "Draußen", block: 0 }]);
  });
});

describe("links and images", () => {
  test("external hyperlink with & in the target; javascript: is no link; anchors are no link", async () => {
    const rel = LINK_REL + `<Relationship Id="rIdBad" Type="x/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`;
    const d = await open(`<w:p><w:r><w:t xml:space="preserve">Siehe </w:t></w:r><w:hyperlink r:id="rIdLink"><w:r><w:t>hier</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> und </w:t></w:r><w:hyperlink r:id="rIdBad"><w:r><w:t>da</w:t></w:r></w:hyperlink><w:hyperlink w:anchor="Marke"><w:r><w:t>innen</w:t></w:r></w:hyperlink></w:p>`, { rels: rel });
    expect((d.blocks[0] as P).runs).toEqual([{ text: "Siehe " }, { text: "hier", href: "https://example.org/a?x=1&y=2" }, { text: " und dainnen" }]);
  });
  test("a picture: id is the media path, size from EMU / 9525, alt text, image() gives a Blob with its MIME", async () => {
    const d = await open(p("vor") + `<w:p>${drawing(1905000, 952500, "Ein <Bild>")}</w:p>` + `<w:p><w:r><w:t>Text </w:t></w:r>${drawing(9525, 9525)}</w:p>`, { rels: IMG_REL, media: { "word/media/image1.png": PNG1 } });
    expect(bare(d.blocks[1])).toEqual({ t: "img", id: "word/media/image1.png", w: 200, h: 100, alt: "Ein <Bild>" });
    expect(kinds(d)).toEqual(["p", "img", "p", "img"]); // text first, then the picture of the same paragraph
    const blob = (await d.image("word/media/image1.png"))!;
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(PNG1.length);
    expect(await d.image("word/media/fehlt.png")).toBeNull();
  });
  test("a legacy VML picture", async () => {
    const d = await open(`<w:p><w:r><w:pict><v:shape xmlns:v="v" style="position:absolute;width:150pt;height:75px"><v:imagedata r:id="rIdImg"/></v:shape></w:pict></w:r></w:p>`, { rels: IMG_REL, media: { "word/media/image1.png": PNG1 } });
    expect(bare(d.blocks[0])).toEqual({ t: "img", id: "word/media/image1.png", w: 200, h: 75 });
  });
});

describe("the load contract", () => {
  test("not a docx: the German message", async () => {
    const msg = "Diese Datei lässt sich nicht lesen.";
    await expect(openDocx(bytesOf(enc("kein zip".repeat(9))))).rejects.toThrow(msg);
    await expect(openDocx(bytesOf(zipWrite([{ name: "a.txt", data: "x" }])))).rejects.toThrow(msg);
  });
  test("progress after about 40 blocks, done once, same Doc object", async () => {
    const body = Array.from({ length: 4000 }, (_, i) => p("Absatz " + i)).join("");
    const seen: { n: number; done: boolean; d: Doc }[] = [];
    const d = await openDocx(bytesOf(docxFile({ body, store: true })), x => seen.push({ n: x.blocks.length, done: x.done, d: x }));
    expect(d.blocks.length).toBe(4000);
    expect(seen[0].n).toBeGreaterThanOrEqual(40);
    expect(seen.every(x => x.d === d)).toBe(true);
    expect(seen.filter(x => x.done).length).toBe(1);
    expect(d.done).toBe(true);
    await expect(openDocx(bytesOf(docxFile({ body })), undefined, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  });
});
function enc(s: string) { return new TextEncoder().encode(s); }
void ({} as Run);

test("bullets written as symbol-font letters become real bullets (Word and LibreOffice: Wingdings l and §)", async () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const lvl = (i: number, text: string, font: string) => `<w:lvl w:ilvl="${i}"><w:numFmt w:val="bullet"/><w:lvlText w:val="${text}"/><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr></w:lvl>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${W}><w:abstractNum w:abstractNumId="1">${lvl(0, "l", "Wingdings")}${lvl(1, "o", "Courier New")}${lvl(2, "§", "Wingdings")}${lvl(3, "o", "OpenSymbol")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const item = (lv: number) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${lv}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>`;
  const doc = await openDocx(bytesOf(docxFile({ body: [0, 1, 2, 3].map(item).join(""), numbering })));
  expect(doc.blocks.map(b => (b as any).list?.marker)).toEqual(["•", "◦", "▪", "◦"]);
});

describe("what the editor needs from the reader", () => {
  test("every paragraph block carries its number in document order; pictures carry paragraph and order; a cut paragraph is marked split", async () => {
    const d = await open(p("a") + `<w:tbl><w:tr><w:tc>${p("b")}</w:tc></w:tr></w:tbl>` + `<w:p><w:r><w:t>x</w:t></w:r>${drawing(9525, 9525)}<w:r><w:t>y</w:t></w:r></w:p>` + p("c"), { rels: IMG_REL, media: { "word/media/image1.png": PNG1 } });
    const flat: Block[] = [];
    for (const b of d.blocks) { if (b.t === "table") b.rows.forEach(r => r.cells.forEach(c => flat.push(...c.blocks))); else flat.push(b); }
    expect(flat.map(b => (b.t === "p" ? `p${b.pi}${b.split ? "s" : ""}` : b.t === "img" ? `i${b.pi}.${b.ord}` : b.t))).toEqual(["p0", "p1", "p2s", "i2.0", "p2s", "p3"]);
  });
  test("tracked changes: runs carry their kind and id; the Fallback and moved-away text stay out", async () => {
    const d = await open(`<w:p><w:ins w:id="3"><w:r><w:t>neu</w:t></w:r></w:ins><w:r><w:rPr><w:ins w:id="9"/></w:rPr><w:t>mark</w:t></w:r><w:moveFrom w:id="4"><w:r><w:t>fort</w:t></w:r></w:moveFrom></w:p>`);
    expect((d.blocks[0] as P).runs).toEqual([{ text: "neu", tc: "ins", tid: "3" }, { text: "mark" }]);
  });
});
