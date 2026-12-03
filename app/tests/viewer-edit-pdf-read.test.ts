import { test, expect } from "bun:test";
import { PdfDoc } from "../viewer/edit/pdf/reader";
import { Lexer, Ref, Stream, Str, isDict, textOf, writeObj, Out, unpredict, type PObj } from "../viewer/edit/pdf/objects";
import { fromView, toView, rectToView, rectFromView } from "../viewer/edit/pdf/geom";
import { cat, classic, contentObj, formPdf, latin, pageObj, stream, streamFile, threePages } from "./viewer-edit-pdf-fixtures";

const unlatin = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
const lex = (s: string) => new Lexer(new TextEncoder().encode(s)).object();

test("lexer: names, strings, arrays, dictionaries, references, comments", () => {
  const d = lex("<< /A 1 /B [1 2.5 -3 (a\\(b\\)\\n\\101) <48 65 6C6C6F> /N#20x true null 5 0 R] % c\n /C << /D (x) >> >>") as Map<string, PObj>;
  expect(d.get("A")).toBe(1);
  const b = d.get("B") as PObj[];
  expect(b.slice(0, 3)).toEqual([1, 2.5, -3]);
  expect(textOf(b[3])).toBe("a(b)\nA");
  expect(textOf(b[4])).toBe("Hello");
  expect((b[5] as any).v).toBe("N x");
  expect(b[6]).toBe(true); expect(b[7]).toBeNull();
  expect(b[8]).toEqual(new Ref(5, 0));
  expect(isDict(d.get("C"))).toBe(true);
  // damaged: missing value, stray bracket
  const bad = lex("<< /A /B /C >>") as Map<string, PObj>;
  expect((bad.get("A") as any).v).toBe("B");
  expect(bad.has("C")).toBe(true);
});

test("serializer: strings, names and nesting round trip", () => {
  const o = new Out();
  const src = new Map<string, PObj>([["K", [1, 2.25, new Str(Uint8Array.from([40, 41, 92, 65, 200]))]], ["N", lex("/a#20b") as PObj]]);
  writeObj(src, o);
  const back = lex(latin(o.done())) as Map<string, PObj>;
  expect((back.get("K") as PObj[])[1]).toBe(2.25);
  expect(Array.from((back.get("K") as any)[2].b)).toEqual([40, 41, 92, 65, 200]);
  expect((back.get("N") as any).v).toBe("a b");
});

test("png predictor up", () => {
  expect(Array.from(unpredict(Uint8Array.from([2, 1, 2, 2, 1, 1]), 12, 2, 1, 8))).toEqual([1, 2, 2, 3]);
});

test("classic file: pages with inherited MediaBox, Resources, Rotate", async () => {
  const doc = await PdfDoc.open(classic(threePages()));
  const p = doc.pages();
  expect(p.length).toBe(3);
  expect(p[0].box).toEqual([0, 0, 612, 792]);
  expect(p.map(x => x.rotate)).toEqual([0, 90, 0]);
  expect(doc.encrypted).toBe(false);
  expect(doc.streamSections).toBe(false);
});

test("xref stream with an object stream, with and without a predictor", async () => {
  for (const pred of [false, true]) {
    const doc = await PdfDoc.open(await streamFile(threePages(), [1, 2, 3, 4, 5], 1, pred));
    expect(doc.streamSections).toBe(true);
    expect(doc.pages().length).toBe(3);
    expect(doc.pages()[1].rotate).toBe(90);
    expect(doc.xref.get(3)!.t).toBe(2);
  }
});

test("indirect /Length, comments and odd whitespace", async () => {
  const f = classic([
    { n: 1, body: "<</Type/Catalog%c\n/Pages 2 0 R>>" },
    { n: 2, body: "<< /Type /Pages /Kids [ 3 0 R ] /Count 1 >>" },
    { n: 3, body: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/CropBox[10 10 190 90]/Contents 4 0 R>>" },
    { n: 4, body: cat("<</Length 5 0 R>>\nstream\r\nBT ET\nendstream") },
    { n: 5, body: "5" },
  ]);
  const doc = await PdfDoc.open(f);
  expect(doc.pages()[0].box).toEqual([10, 10, 190, 90]);
  const c = doc.get(doc.pages()[0].dict.get("Contents")) as Stream;
  expect(latin(c.raw)).toBe("BT ET");
});

test("a wrong startxref and a wrong table are rebuilt by scanning", async () => {
  const ok = classic(threePages());
  const s = latin(ok);
  const wrong = new TextEncoder().encode(s.replace(/startxref\n\d+/, "startxref\n7"));
  const d1 = await PdfDoc.open(wrong);
  expect(d1.rebuilt).toBe(true);
  expect(d1.pages().length).toBe(3);
  const noXref = new TextEncoder().encode(s.slice(0, s.indexOf("xref\n0 ")));
  const d2 = await PdfDoc.open(noXref);
  expect(d2.rebuilt).toBe(true);
  expect(d2.pages().length).toBe(3);
  // an xref-stream file with no usable xref: object streams are found by the scan
  const sf = latin(await streamFile(threePages(), [1, 2, 3, 4, 5]));
  const d3 = await PdfDoc.open(unlatin(sf.replace(/startxref\n\d+/, "startxref\n3")));
  expect(d3.pages().length).toBe(3);
});

test("incremental sections: the newest object wins, /Prev chains", async () => {
  const base = classic(threePages());
  const baseDoc = await PdfDoc.open(base);
  const tail = `4 0 obj\n<</Type/Page/Parent 2 0 R/Contents 7 0 R/Rotate 270>>\nendobj\n`;
  const off = base.length + tail.length;
  const upd = cat(base, tail, `xref\n4 1\n${String(base.length).padStart(10, "0")} 00000 n \ntrailer\n<</Size 10/Root 1 0 R/Prev ${baseDoc.lastStart}>>\nstartxref\n${off}\n%%EOF\n`);
  const doc = await PdfDoc.open(upd);
  expect(doc.pages()[1].rotate).toBe(270);
  expect(doc.pages()[0].rotate).toBe(0);
});

test("hybrid file: a table whose /XRefStm describes objects in an object stream", async () => {
  // objects 3 to 5 sit in an object stream that only the XRefStm knows
  const sf = await streamFile(threePages(), [3, 4, 5]);
  const doc0 = await PdfDoc.open(sf);
  expect(doc0.pages().length).toBe(3);
  // rewrite the trailer as a table with /XRefStm: reuse the xref stream as the hybrid part
  const text = latin(sf);
  const xsAt = text.lastIndexOf("\n", text.indexOf("/Type/XRef") - 12) ; void xsAt;
  const m = /(\d+) 0 obj\n<<\/Type\/XRef/.exec(text)!;
  const xrefStmOff = m.index;
  const entries = new Map<number, number>();
  const re = /(\d+) 0 obj/g; let r: RegExpExecArray | null;
  while ((r = re.exec(text))) entries.set(+r[1], r.index);
  const size = doc0.nextNumber;
  let x = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) x += [3, 4, 5].includes(n) || !entries.has(n) ? "0000000000 00000 f \n" : `${String(entries.get(n)).padStart(10, "0")} 00000 n \n`;
  const body = text.slice(0, text.lastIndexOf("startxref"));
  const tableAt = body.length;
  const hybrid = unlatin(body + x + `trailer\n<</Size ${size}/Root 1 0 R/XRefStm ${xrefStmOff}>>\nstartxref\n${tableAt}\n%%EOF\n`);
  const doc = await PdfDoc.open(hybrid);
  expect(doc.streamSections).toBe(false);
  expect(doc.rebuilt).toBe(false);
  expect(doc.pages().length).toBe(3);
});

test("encrypted files are detected and left alone", async () => {
  const objs = threePages(); objs.push({ n: 10, body: "<</Filter/Standard/V 1/R 2/O(x)/U(y)/P -4>>" });
  const doc = await PdfDoc.open(classic(objs, 1, "/Encrypt 10 0 R"));
  expect(doc.encrypted).toBe(true);
});

test("form fields: text, check box, radio group, combo box with names, values, rects, page", async () => {
  const doc = await PdfDoc.open(formPdf());
  const f = doc.fields();
  expect(f.map(x => [x.name, x.type, x.value])).toEqual([["Name", "text", "Alt"], ["Haken", "check", "Off"], ["Wahl", "radio", "Off"], ["Land", "choice", "DE"]]);
  expect(f[0].widgets[0].rect).toEqual([72, 600, 272, 620]);
  expect(f[0].widgets[0].page).toBe(0);
  expect(f[1].widgets[0].on).toBe("Yes");
  expect(f[2].widgets.map(w => w.on)).toEqual(["A", "B"]);
  expect(f[3].combo).toBe(true);
  expect(f[3].options).toEqual([{ value: "DE", label: "DE" }, { value: "AT", label: "AT" }, { value: "CH", label: "Schweiz" }]);
});

test("geometry: every rotation maps points and back", () => {
  for (const rot of [0, 90, 180, 270]) {
    const g = { box: [10, 20, 110, 320] as [number, number, number, number], rot };
    for (const [x, y] of [[10, 20], [110, 320], [50, 100]]) {
      const [u, v] = toView(g, x, y);
      const [x2, y2] = fromView(g, u, v);
      expect([x2, y2]).toEqual([x, y]);
    }
    const r = rectToView(g, [10, 20, 60, 70]);
    expect(rectFromView(g, r.x, r.y, r.x + r.w, r.y + r.h)).toEqual([10, 20, 60, 70]);
  }
  // 90: the page's bottom left corner is the displayed top left
  expect(toView({ box: [0, 0, 100, 200], rot: 90 }, 0, 0)).toEqual([0, 0]);
  expect(toView({ box: [0, 0, 100, 200], rot: 90 }, 0, 200)).toEqual([200, 0]);
});
void pageObj; void contentObj; void stream;
