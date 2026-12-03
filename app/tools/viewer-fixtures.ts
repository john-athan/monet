// Test files for the viewer readers: `bun tools/viewer-fixtures.ts <dir>` writes big and realistic ones, and
// lets LibreOffice rewrite some (<dir>/lo/) so the readers also meet files a real office suite wrote.
// The builders are exported for tests/viewer-read-*.test.ts: a tiny zip writer and small xlsx and docx packages.
import { deflateRawSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Bytes } from "../viewer/types";

/* ---------- zip writer ---------- */
const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Uint8Array): number {
  const bun = (globalThis as { Bun?: { hash: { crc32(d: Uint8Array): number } } }).Bun;
  if (bun) return bun.hash.crc32(b) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const enc = new TextEncoder();
export interface ZipIn { name: string; data: Uint8Array | string; /** store without compression (method 0) */ store?: boolean }
/** A zip with a central directory and an optional end comment. Deflated entries use level 1: fast, and the readers do not care. */
export function zipWrite(entries: ZipIn[], opts: { comment?: string; level?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [], cd: Uint8Array[] = [];
  let off = 0;
  const u16 = (v: DataView, o: number, n: number) => v.setUint16(o, n, true), u32 = (v: DataView, o: number, n: number) => v.setUint32(o, n >>> 0, true);
  for (const e of entries) {
    const name = enc.encode(e.name), raw = typeof e.data === "string" ? enc.encode(e.data) : e.data;
    const crc = crc32(raw), method = e.store || raw.length === 0 ? 0 : 8;
    const body = method === 0 ? raw : new Uint8Array(deflateRawSync(raw, { level: opts.level ?? 1 }));
    const lh = new Uint8Array(30 + name.length), lv = new DataView(lh.buffer);
    u32(lv, 0, 0x04034b50); u16(lv, 4, 20); u16(lv, 6, 0x0800); u16(lv, 8, method); u32(lv, 14, crc); u32(lv, 18, body.length); u32(lv, 22, raw.length); u16(lv, 26, name.length);
    lh.set(name, 30);
    parts.push(lh, body);
    const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
    u32(cv, 0, 0x02014b50); u16(cv, 4, 20); u16(cv, 6, 20); u16(cv, 8, 0x0800); u16(cv, 10, method); u32(cv, 16, crc); u32(cv, 20, body.length); u32(cv, 24, raw.length); u16(cv, 28, name.length); u32(cv, 42, off);
    ch.set(name, 46);
    cd.push(ch);
    off += lh.length + body.length;
  }
  const cdSize = cd.reduce((a, c) => a + c.length, 0), comment = enc.encode(opts.comment ?? "");
  const end = new Uint8Array(22 + comment.length), ev = new DataView(end.buffer);
  u32(ev, 0, 0x06054b50); u16(ev, 8, entries.length); u16(ev, 10, entries.length); u32(ev, 12, cdSize); u32(ev, 16, off); u16(ev, 20, comment.length);
  end.set(comment, 22);
  const all = [...parts, ...cd, end], out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  for (let i = 0, p = 0; i < all.length; p += all[i++].length) out.set(all[i], p);
  return out;
}
/** A Bytes over an array, counting what is read (tests assert that only the tail and the entry are touched). */
export function bytesOf(b: Uint8Array): Bytes & { reads: number; readBytes: number } {
  const o = { size: b.length, reads: 0, readBytes: 0, async read(off: number, len: number) { o.reads++; const s = b.subarray(off, off + len); o.readBytes += s.length; return s; } };
  return o;
}

/* ---------- xlsx ---------- */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const colName = (c: number) => { let s = ""; for (let k = c + 1; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s; return s; };
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
/** A worksheet: `rows` is the inside of <sheetData>, `before` goes ahead of it (views, formatPr, cols), `after` behind (mergeCells). */
export const worksheet = (rows: string, before = "", after = "") => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${NS}>${before}<sheetData>${rows}</sheetData>${after}</worksheet>`;
export const STYLES = (numFmts: string, fonts: string, fills: string, xfs: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmts}<fonts>${fonts}</fonts><fills>${fills}</fills><borders><border/></borders><cellStyleXfs><xf numFmtId="0" fontId="0" fillId="0"/></cellStyleXfs><cellXfs>${xfs}</cellXfs></styleSheet>`;
export interface XlsxIn {
  sheets: { name: string; xml: string; hidden?: boolean }[];
  /** the inside of <sst> */ sst?: string; styles?: string; theme?: string; date1904?: boolean; activeTab?: number; comment?: string; store?: boolean;
}
export function xlsxFile(o: XlsxIn): Uint8Array {
  const rels = o.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
    + `<Relationship Id="rId90" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + (o.sst !== undefined ? `<Relationship Id="rId91" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` : "");
  const wb = `<?xml version="1.0" encoding="UTF-8"?><workbook ${NS}><workbookPr${o.date1904 ? ' date1904="1"' : ""}/><bookViews><workbookView activeTab="${o.activeTab ?? 0}"/></bookViews><sheets>`
    + o.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ""} r:id="rId${i + 1}"/>`).join("") + `</sheets></workbook>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
    + o.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
    + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
    + (o.sst !== undefined ? `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` : "") + `</Types>`;
  const st = o.store;
  const files: ZipIn[] = [
    { name: "[Content_Types].xml", data: types, store: st },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`, store: st },
    { name: "xl/workbook.xml", data: wb, store: st },
    { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`, store: st },
    { name: "xl/styles.xml", data: o.styles ?? STYLES("", "<font/>", '<fill><patternFill patternType="none"/></fill>', '<xf numFmtId="0" fontId="0" fillId="0"/>'), store: st },
  ];
  if (o.theme) files.push({ name: "xl/theme/theme1.xml", data: o.theme, store: st });
  if (o.sst !== undefined) files.push({ name: "xl/sharedStrings.xml", data: `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${o.sst}</sst>`, store: st });
  o.sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml, store: st }));
  return zipWrite(files, { comment: o.comment });
}

/** The big one: `rows` x 12, header row bold and frozen, formats, a merged cell, umlauts and & < > in the shared strings. */
export function bigXlsx(rows: number): Uint8Array {
  const NSTR = 5000;
  const sst = Array.from({ length: NSTR }, (_, i) => `<si><t>${esc(`Größe & Maße <${i}> Müller-Straße ${i % 97}`)}</t></si>`).join("");
  const styles = STYLES(
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>',
    '<font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font>',
    '<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill>',
    '<xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0"/><xf numFmtId="14" fontId="0" fillId="0"/><xf numFmtId="10" fontId="0" fillId="0"/>');
  const out: string[] = [];
  const head = Array.from({ length: 12 }, (_, c) => `<c r="${colName(c)}1" s="1" t="s"><v>${c}</v></c>`).join("");
  out.push(`<row r="1">${head}</row>`);
  for (let r = 2; r <= rows; r++) {
    let x = `<row r="${r}">`;
    for (let c = 0; c < 12; c++) {
      const ref = colName(c) + r, k = c % 5;
      if (k === 0) x += `<c r="${ref}" t="s"><v>${(r * 7 + c) % NSTR}</v></c>`;
      else if (k === 1) x += `<c r="${ref}"><v>${r * 3 + c}</v></c>`;
      else if (k === 2) x += `<c r="${ref}" s="2"><v>${(r * 1.37 + c).toFixed(4)}</v></c>`;
      else if (k === 3) x += `<c r="${ref}" s="3"><v>${44000 + (r % 1000)}</v></c>`;
      else x += `<c r="${ref}" s="4"><v>${((r % 100) / 100).toFixed(2)}</v></c>`;
    }
    out.push(x + "</row>");
  }
  const sheet = worksheet(out.join(""), `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="30" customWidth="1"/><col min="2" max="12" width="14" customWidth="1"/></cols>`, `<mergeCells count="1"><mergeCell ref="F3:G4"/></mergeCells>`);
  return xlsxFile({ sheets: [{ name: "Daten", xml: sheet }], sst, styles });
}

/* ---------- docx ---------- */
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
export const PNG1 = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
/** Styles as Word writes them in a German install: the ids lost their umlaut, the names are the English ones. */
export const DOCX_STYLES = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${W}>
<w:style w:type="paragraph" w:default="1" w:styleId="Standard"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/><w:basedOn w:val="Standard"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="berschrift2"><w:name w:val="heading 2"/><w:basedOn w:val="Standard"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Titel"><w:name w:val="Title"/><w:basedOn w:val="Standard"/></w:style>
<w:style w:type="paragraph" w:styleId="Zitat"><w:name w:val="Quote"/><w:basedOn w:val="Standard"/></w:style>
<w:style w:type="paragraph" w:styleId="Listenabsatz"><w:name w:val="List Paragraph"/><w:basedOn w:val="Standard"/></w:style>
<w:style w:type="paragraph" w:styleId="MeineUeberschrift"><w:name w:val="Meine Ueberschrift"/><w:basedOn w:val="berschrift2"/></w:style>
<w:style w:type="character" w:styleId="Fett"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
</w:styles>`;
const lvl = (i: number, fmt: string, text: string, start = 1) => `<w:lvl w:ilvl="${i}"><w:start w:val="${start}"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`;
export const DOCX_NUMBERING = `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${W}>
<w:abstractNum w:abstractNumId="0">${lvl(0, "bullet", "")}${lvl(1, "bullet", "o")}</w:abstractNum>
<w:abstractNum w:abstractNumId="1">${lvl(0, "decimal", "%1.")}${lvl(1, "lowerLetter", "%2)")}${lvl(2, "lowerRoman", "%3.")}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
</w:numbering>`;
export const p = (text: string, ppr = "") => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
export const para = (style: string, text: string) => p(text, `<w:pStyle w:val="${style}"/>`);
export const li = (numId: number, ilvl: number, text: string) => p(text, `<w:pStyle w:val="Listenabsatz"/><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);
export interface DocxIn { body: string; styles?: string; numbering?: string; rels?: string; media?: Record<string, Uint8Array>; store?: boolean }
export function docxFile(o: DocxIn): Uint8Array {
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${o.rels ?? ""}</Relationships>`;
  const st = o.store;
  const files: ZipIn[] = [
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`, store: st },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`, store: st },
    { name: "word/document.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${o.body}</w:body></w:document>`, store: st },
    { name: "word/_rels/document.xml.rels", data: rels, store: st },
    { name: "word/styles.xml", data: o.styles ?? DOCX_STYLES, store: st },
    { name: "word/numbering.xml", data: o.numbering ?? DOCX_NUMBERING, store: st },
  ];
  for (const [n, d] of Object.entries(o.media ?? {})) files.push({ name: n, data: d, store: true });
  return zipWrite(files);
}
export const IMG_REL = `<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>`;
export const LINK_REL = `<Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/a?x=1&amp;y=2" TargetMode="External"/>`;
export const drawing = (cx: number, cy: number, alt = "Ein Bild") => `<w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Bild 1" descr="${esc(alt)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
const cell = (blocks: string, tcPr = "") => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${blocks}</w:tc>`;

/** 3,000 paragraphs: headings in German style ids, bullets, numbers, a nested list, a table with a merged cell, a picture, a link. */
export function longDocx(paras: number): Uint8Array {
  let b = para("Titel", "Handbuch der Prüfungen");
  for (let i = 0; i < paras; i++) {
    if (i % 100 === 0) b += para("berschrift1", `Kapitel ${i / 100 + 1}: Übersicht & Ziele`);
    else if (i % 25 === 0) b += para("berschrift2", `Abschnitt ${i / 25}`);
    else if (i === 13) b += `<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${cell(p("Kopf A"))}${cell(p("Kopf B"))}</w:tr><w:tr>${cell(p("Verbunden über zwei"), '<w:gridSpan w:val="2"/>')}</w:tr></w:tbl>`;
    else if (i % 10 === 3) b += li(1, 0, `Punkt ${i} mit Umlauten äöüß`) + li(1, 1, `Unterpunkt ${i}`);
    else if (i % 10 === 5) b += li(2, 0, `Schritt ${i}`) + li(2, 1, `Teilschritt ${i}`);
    else if (i === 7) b += `<w:p><w:r><w:t xml:space="preserve">Siehe </w:t></w:r><w:hyperlink r:id="rIdLink"><w:r><w:t>diese Seite</w:t></w:r></w:hyperlink></w:p>`;
    else if (i === 11) b += `<w:p>${drawing(1905000, 952500)}</w:p>`;
    else b += `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Absatz ${i}: </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>Dies ist ein längerer Satz mit etwas Text, damit das Dokument eine realistische Größe hat &amp; Zeichen wie &lt;a&gt; enthält.</w:t></w:r></w:p>`;
  }
  return docxFile({ body: b, rels: IMG_REL + LINK_REL, media: { "word/media/image1.png": PNG1 } });
}

/* ---------- the tool ---------- */
export function wideCsv(rows: number): string {
  const out = ["Nr;Name;Betrag;Datum;Bemerkung"];
  for (let i = 1; i <= rows; i++) out.push(`${i};Müller ${i % 311};${((i * 37.31) % 9999).toFixed(2).replace(".", ",")};${String(1 + (i % 28)).padStart(2, "0")}.${String(1 + (i % 12)).padStart(2, "0")}.2026;"Zeile ""${i}"", ok"`);
  return out.join("\n") + "\n";
}
async function main(dir: string) {
  mkdirSync(join(dir, "lo"), { recursive: true });
  const w = (n: string, d: Uint8Array | string) => { writeFileSync(join(dir, n), d); console.log("wrote", n); };
  w("big.xlsx", bigXlsx(200_000));
  w("small.xlsx", xlsxFile({
    sheets: [
      { name: "Eins", xml: worksheet('<row r="1"><c r="A1" t="inlineStr"><is><t>Hallo</t></is></c><c r="B1"><v>1.5</v></c></row>') },
      { name: "Versteckt", xml: worksheet('<row r="1"><c r="A1" t="b"><v>1</v></c></row>'), hidden: true },
      { name: "Drei", xml: worksheet('<row r="1"><c r="A1" t="e"><v>#DIV/0!</v></c></row>') },
    ], activeTab: 1,
  }));
  w("wide.csv", wideCsv(100_000));
  w("long.docx", longDocx(3000));
  w("notes.md", "# Notizen\n\nEin **Test** mit Umlauten: äöüß.\n\n- eins\n- zwei\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  w("big.txt", Array.from({ length: 500_000 }, (_, i) => `Zeile ${i + 1}: Die Möwe fliegt über das Meer & die Stadt ${"x".repeat(i % 40)}`).join("\n") + "\n");
  const soffice = Bun.which("soffice");
  if (!soffice) { console.log("soffice not found, skipping lo/"); return; }
  const run = async (file: string, to: string, filter?: string) => {
    const args = [soffice, "--headless", `-env:UserInstallation=file://${join(dir, ".lo-profile")}`, ...(filter ? [`--infilter=${filter}`] : []), "--convert-to", to, "--outdir", join(dir, "lo"), join(dir, file)];
    const p = Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });
    const t = setTimeout(() => p.kill(), 300_000);
    await p.exited; clearTimeout(t);
    console.log("lo", file, "->", to, p.exitCode);
  };
  await run("small.xlsx", "xlsx");
  await run("long.docx", "docx");
  await run("wide.csv", "xlsx", "CSV:59,34,76,1");
  await run("big.xlsx", "xlsx");
}
if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) { console.error("usage: bun tools/viewer-fixtures.ts <dir>"); process.exit(1); }
  await main(dir);
}
