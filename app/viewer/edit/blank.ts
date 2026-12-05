// The empty files "Neu" makes (docs/files.md, "New files"; docs/viewer.md, "Editing"): one per format, as small as the
// format allows and still opened by Word, Excel and the readers here. Pure, no DOM: the server and the viewer share it.
import { storeZip } from "./zipwrite";

export const BLANK_FORMATS = ["docx", "xlsx", "md", "csv", "txt"] as const;
export type BlankFormat = typeof BLANK_FORMATS[number];
/** The name a new file starts with, before " 2", " 3" make it unique. */
export const BLANK_NAMES: Record<BlankFormat, string> = { docx: "Neues Dokument", xlsx: "Neue Tabelle", md: "Neue Notiz", csv: "Neue Tabelle", txt: "Neuer Text" };
export const isBlankFormat = (f: unknown): f is BlankFormat => typeof f === "string" && (BLANK_FORMATS as readonly string[]).includes(f);

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument.";

/** docProps/core.xml with the moment it was made: two new files are never the same bytes. */
function core(when: Date): string {
  const t = when.toISOString().replace(/\.\d+Z$/, "Z");
  return `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:creator>Monet</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${t}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${t}</dcterms:modified></cp:coreProperties>`;
}
const rootRels = (main: string) => `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="${main}"/>`
  + `<Relationship Id="rId2" Type="${PKG}/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;

function docx(when: Date): [string, string][] {
  const style = (id: string, name: string, rpr: string, ppr = "") =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>${ppr}<w:rPr>${rpr}</w:rPr></w:style>`;
  return [
    ["[Content_Types].xml", `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/word/document.xml" ContentType="${CT}wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}wordprocessingml.styles+xml"/>`
      + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ["_rels/.rels", rootRels("word/document.xml")],
    ["word/document.xml", `${XML}<w:document ${W}><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ["word/_rels/document.xml.rels", `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ["word/styles.xml", `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`
      + style("Title", "Title", '<w:sz w:val="56"/>', '<w:pPr><w:spacing w:after="240"/></w:pPr>')
      + style("Heading1", "heading 1", '<w:b/><w:sz w:val="32"/>', '<w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>')
      + style("Heading2", "heading 2", '<w:b/><w:sz w:val="28"/>', '<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr>')
      + style("Heading3", "heading 3", '<w:b/><w:sz w:val="24"/>', '<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr>')
      + style("Quote", "Quote", "<w:i/>", '<w:pPr><w:ind w:left="567" w:right="567"/></w:pPr>')
      + "</w:styles>"],
    ["docProps/core.xml", core(when)],
  ];
}
function xlsx(when: Date): [string, string][] {
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return [
    ["[Content_Types].xml", `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="${CT}spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}spreadsheetml.worksheet+xml"/>`
      + `<Override PartName="/xl/styles.xml" ContentType="${CT}spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ["_rels/.rels", rootRels("xl/workbook.xml")],
    ["xl/workbook.xml", `${XML}<workbook ${S} xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets><sheet name="Tabelle1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/worksheets/sheet1.xml", `${XML}<worksheet ${S}><dimension ref="A1"/><sheetData/></worksheet>`],
    ["xl/styles.xml", `${XML}<styleSheet ${S}><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>`
      + `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
      + `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Standard" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ["docProps/core.xml", core(when)],
  ];
}

/** The bytes of an empty file of `format`. Text formats are one line break (an empty file is no file to the server's sniffing). */
export function blankFile(format: BlankFormat, when = new Date()): Uint8Array {
  const enc = new TextEncoder();
  if (format === "docx" || format === "xlsx") return storeZip((format === "docx" ? docx(when) : xlsx(when)).map(([n, s]) => [n, enc.encode(s)]), when);
  return enc.encode("\n");
}

/** "Neues Dokument.docx", then "Neues Dokument 2.docx" and so on, the first name `taken` does not know. */
export function freshName(format: BlankFormat, taken: (name: string) => boolean): string {
  const stem = BLANK_NAMES[format];
  for (let k = 1; ; k++) { const n = `${stem}${k > 1 ? ` ${k}` : ""}.${format}`; if (!taken(n)) return n; }
}
