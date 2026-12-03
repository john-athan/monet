// Tiny PDF writers for the tests: classic xref, xref stream with an object stream, incremental, form, encrypted.
import { deflate } from "../viewer/edit/pdf/objects";

const enc = new TextEncoder();
export const latin = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
export function cat(...parts: (Uint8Array | string)[]): Uint8Array {
  const bs = parts.map(p => (typeof p === "string" ? enc.encode(p) : p));
  const o = new Uint8Array(bs.reduce((a, b) => a + b.length, 0)); let p = 0;
  for (const b of bs) { o.set(b, p); p += b.length; }
  return o;
}

export interface Obj { n: number; body: string | Uint8Array }
const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** "n 0 obj ... endobj" pieces with their offsets, after a header. */
function layout(objs: Obj[]) {
  const head = enc.encode("%PDF-1.7\n%\xe2\xe3\n");
  const parts: Uint8Array[] = [head], at = new Map<number, number>();
  let off = head.length;
  for (const o of objs) {
    at.set(o.n, off);
    const b = cat(`${o.n} 0 obj\n`, o.body, "\nendobj\n");
    parts.push(b); off += b.length;
  }
  return { parts, at, off };
}
export function stream(dict: string, data: string | Uint8Array): Uint8Array {
  const d = typeof data === "string" ? enc.encode(data) : data;
  return cat(`<<${dict}/Length ${d.length}>>\nstream\n`, d, "\nendstream");
}

/** A classic file: header, objects, xref table, trailer. `extraTrailer` e.g. "/Encrypt 9 0 R". */
export function classic(objs: Obj[], root = 1, extraTrailer = ""): Uint8Array {
  const { parts, at, off } = layout(objs);
  const size = Math.max(...objs.map(o => o.n)) + 1;
  let x = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) x += at.has(n) ? `${pad(at.get(n)!, 10)} 00000 n \n` : "0000000000 00000 f \n";
  x += `trailer\n<</Size ${size}/Root ${root} 0 R${extraTrailer}>>\nstartxref\n${off}\n%%EOF\n`;
  return cat(...parts, x);
}

/** An xref-stream file where objects `packed` live in one object stream (compressed); the rest are plain. */
export async function streamFile(objs: Obj[], packed: number[], root = 1, predictor = false): Promise<Uint8Array> {
  const pk = objs.filter(o => packed.includes(o.n)), plain = objs.filter(o => !packed.includes(o.n));
  const stmNum = Math.max(...objs.map(o => o.n)) + 1, xrefNum = stmNum + 1;
  let header = "", bodies = "";
  for (const o of pk) { header += `${o.n} ${bodies.length} `; bodies += (typeof o.body === "string" ? o.body : latin(o.body)) + "\n"; }
  const stmData = await deflate(enc.encode(header + bodies));
  const all: Obj[] = [...plain, { n: stmNum, body: stream(`/Type/ObjStm/N ${pk.length}/First ${header.length}/Filter/FlateDecode`, stmData) }];
  const { parts, at, off } = layout(all);
  const size = xrefNum + 1;
  const rows: number[][] = [];
  for (let n = 0; n < size; n++) {
    if (n === 0) rows.push([0, 0, 255]);
    else if (n === xrefNum) rows.push([1, off, 0]);
    else if (packed.includes(n)) rows.push([2, stmNum, pk.findIndex(o => o.n === n)]);
    else if (at.has(n)) rows.push([1, at.get(n)!, 0]);
    else rows.push([0, 0, 0]);
  }
  // W [1 3 1]
  let raw = new Uint8Array(rows.length * 5);
  rows.forEach((r, i) => { raw[i * 5] = r[0]; raw[i * 5 + 1] = (r[1] >> 16) & 255; raw[i * 5 + 2] = (r[1] >> 8) & 255; raw[i * 5 + 3] = r[1] & 255; raw[i * 5 + 4] = r[2]; });
  let extra = "";
  if (predictor) {
    // PNG "up" predictor, 5 columns
    const out = new Uint8Array(rows.length * 6);
    for (let i = 0; i < rows.length; i++) { out[i * 6] = 2; for (let k = 0; k < 5; k++) out[i * 6 + 1 + k] = (raw[i * 5 + k] - (i ? raw[(i - 1) * 5 + k] : 0)) & 255; }
    raw = out; extra = "/DecodeParms<</Predictor 12/Columns 5>>";
  }
  const xdata = await deflate(raw);
  const xs = cat(`${xrefNum} 0 obj\n`, stream(`/Type/XRef/Size ${size}/W[1 3 1]/Root ${root} 0 R/Filter/FlateDecode${extra}`, xdata), `\nendobj\nstartxref\n${off}\n%%EOF\n`);
  return cat(...parts, xs);
}

export const pageObj = (n: number, parent: number, content: number, extra = "") => ({ n, body: `<</Type/Page/Parent ${parent} 0 R/Contents ${content} 0 R${extra}>>` });
export const contentObj = (n: number, text: string): Obj => ({ n, body: stream("", `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`) });
export const fontObj = (n: number): Obj => ({ n, body: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>" });

/** Three pages. Resources and MediaBox are inherited from the page tree, page 2 turned. */
export function threePages(): Obj[] {
  return [
    { n: 1, body: "<</Type/Catalog/Pages 2 0 R>>" },
    { n: 2, body: "<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R]/Count 3/MediaBox[0 0 612 792]/Resources<</Font<</F1 9 0 R>>>>>>" },
    pageObj(3, 2, 6), pageObj(4, 2, 7, "/Rotate 90"), pageObj(5, 2, 8),
    contentObj(6, "Eins"), contentObj(7, "Zwei"), contentObj(8, "Drei"), fontObj(9),
  ];
}

/** One page with a text field, a check box, a radio group (two widgets) and a combo box. */
export function formPdf(): Uint8Array {
  return classic([
    { n: 1, body: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[5 0 R 6 0 R 7 0 R 10 0 R]/DA(/Helv 0 Tf 0 g)>>>>" },
    { n: 2, body: "<</Type/Pages/Kids[3 0 R]/Count 1>>" },
    { n: 3, body: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 12 0 R>>>>/Annots[5 0 R 6 0 R 8 0 R 9 0 R 10 0 R]>>" },
    contentObj(4, "Formular"),
    { n: 5, body: "<</Type/Annot/Subtype/Widget/FT/Tx/T(Name)/V(Alt)/Rect[72 600 272 620]/P 3 0 R/DA(/Helv 12 Tf 0 g)>>" },
    { n: 6, body: "<</Type/Annot/Subtype/Widget/FT/Btn/T(Haken)/V/Off/AS/Off/Rect[72 560 90 578]/P 3 0 R/AP<</N<</Yes 11 0 R/Off 11 0 R>>>>>>" },
    { n: 7, body: "<</FT/Btn/Ff 32768/T(Wahl)/Kids[8 0 R 9 0 R]/V/Off>>" },
    { n: 8, body: "<</Type/Annot/Subtype/Widget/Parent 7 0 R/Rect[72 520 90 538]/P 3 0 R/AS/Off/AP<</N<</A 11 0 R/Off 11 0 R>>>>>>" },
    { n: 9, body: "<</Type/Annot/Subtype/Widget/Parent 7 0 R/Rect[120 520 138 538]/P 3 0 R/AS/Off/AP<</N<</B 11 0 R/Off 11 0 R>>>>>>" },
    { n: 10, body: "<</Type/Annot/Subtype/Widget/FT/Ch/Ff 131072/T(Land)/Opt[(DE)(AT)[(CH)(Schweiz)]]/V(DE)/Rect[72 480 200 500]/P 3 0 R>>" },
    { n: 11, body: stream("/Type/XObject/Subtype/Form/BBox[0 0 18 18]", "q Q") },
    fontObj(12),
  ]);
}
