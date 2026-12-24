import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PdfDoc } from "../viewer/edit/pdf/reader";
import { Name, Out, Ref, Stream, deflate, inflate, isDict, isName, textOf, type PObj } from "../viewer/edit/pdf/objects";
import { buildUpdate, newState, type EditState } from "../viewer/edit/pdf/edits";
import { buildCopy, pagesLabel } from "../viewer/edit/pdf/copy";
import { decodePng } from "../viewer/edit/pdf/png";
import type { Annot } from "../viewer/edit/pdf/annots";
import { classic, cat, formPdf, latin, streamFile, threePages } from "./viewer-edit-pdf-fixtures";

test("PDF compression preserves just the requested range of a shared buffer", async () => {
  const range = (bytes: Uint8Array) => {
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.length + 4));
    shared.set(bytes, 2);
    return shared.subarray(2, 2 + bytes.length);
  };
  const bytes = new TextEncoder().encode("Monet · Unterschrift");
  expect(await inflate(range(await deflate(range(bytes))))).toEqual(bytes);
});

test("classic xref entries occupy exactly 20 bytes, including the space before LF", () => {
  const out = new Out();
  out.xref(null, 65535);
  out.xref(7);
  expect(out.length).toBe(40);
  expect(new TextDecoder().decode(out.done())).toBe("0000000000 65535 f \n0000000007 00000 n \n");
});

async function save(bytes: Uint8Array, edit: (st: EditState, doc: PdfDoc) => void): Promise<{ out: Uint8Array; doc: PdfDoc }> {
  const doc = await PdfDoc.open(bytes), st = newState(doc);
  edit(st, doc);
  const out = (await buildUpdate(doc, st)).serialize();
  return { out, doc: await PdfDoc.open(out) };
}
const same = (a: Uint8Array, b: Uint8Array) => b.length >= a.length && a.every((v, i) => b[i] === v);
let ids = 0;
const A = <T extends Omit<Annot, "id" | "page">>(page: number, a: T) => ({ id: ++ids, page, ...a }) as Annot;

/** every reference reachable from the root resolves; returns the count of reachable objects */
export function reachable(doc: PdfDoc): number {
  const seen = new Set<number>(), todo: PObj[] = [doc.trailer.get("Root") ?? null];
  while (todo.length) {
    const o = todo.pop()!;
    if (o instanceof Ref) {
      if (seen.has(o.n)) continue;
      seen.add(o.n);
      const t = doc.getNum(o.n);
      if (t === null && !(doc.xref.get(o.n) && doc.xref.get(o.n)!.t !== 0)) throw new Error("dangling " + o.n);
      todo.push(t);
    } else if (Array.isArray(o)) todo.push(...o);
    else if (o instanceof Stream) todo.push(o.dict);
    else if (isDict(o)) todo.push(...o.values());
  }
  return seen.size;
}

const files: [string, () => Promise<Uint8Array>][] = [
  ["classic", async () => classic(threePages())],
  ["xref stream", () => streamFile(threePages(), [1, 2, 3, 4, 5], 1, true)],
];

async function makePng(): Promise<Uint8Array> {
  const w = 2, h = 2, raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([x * 100, y * 100, 50, x === 0 && y === 0 ? 0 : 255], y * (1 + w * 4) + 1 + x * 4);
  const z = await deflate(raw);
  const chunk = (t: string, d: Uint8Array) => { const b = new Uint8Array(12 + d.length), dv = new DataView(b.buffer); dv.setUint32(0, d.length); b.set(Array.from(t, c => c.charCodeAt(0)), 4); b.set(d, 8); return b; };
  const ihdr = new Uint8Array(13); new DataView(ihdr.buffer).setUint32(0, w); new DataView(ihdr.buffer).setUint32(4, h); ihdr.set([8, 6, 0, 0, 0], 8);
  return cat(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array(0)));
}

for (const [label, make] of files) {
  test(`${label}: every annotation kind, appended, prefix identical, read back with its appearance`, async () => {
    const base = await make();
    const img = await decodePng(await makePng());
    expect(img.alpha![0]).toBe(0);
    const { out, doc } = await save(base, st => {
      st.annots.push(
        A(0, { kind: "highlight", rect: [72, 690, 200, 720], color: [1, 0.9, 0.2] }),
        A(0, { kind: "note", x: 300, y: 500, text: "Prüfen bitte" }),
        A(0, { kind: "ink", pts: [[[10, 10], [20, 30], [40, 20]], [[50, 50]]], color: [0, 0, 1], width: 2 }),
        A(1, { kind: "text", rect: [100, 100, 200, 140], text: "Hallo\nWelt ä", size: 12, color: [0, 0, 0] }),
        A(2, { kind: "stamp", rect: [100, 100, 220, 160], img }),
      );
    });
    expect(same(base, out)).toBe(true);
    expect(doc.rebuilt).toBe(false);
    expect(doc.streamSections).toBe(label === "xref stream");
    expect(doc.lastStart).toBeGreaterThan(base.length);
    const kinds = (i: number) => (doc.get(doc.pages()[i].dict.get("Annots")) as PObj[]).map(r => {
      const a = doc.get(r) as Map<string, PObj>;
      const n = doc.get((doc.get(a.get("AP") ?? null) as Map<string, PObj>).get("N") ?? null);
      expect(n instanceof Stream).toBe(true);
      expect(isName((n as Stream).dict.get("Subtype"), "Form")).toBe(true);
      return (a.get("Subtype") as Name).v;
    });
    expect(kinds(0)).toEqual(["Highlight", "Text", "Ink"]);
    expect(kinds(1)).toEqual(["FreeText"]);
    expect(kinds(2)).toEqual(["Stamp"]);
    const note = doc.get((doc.get(doc.pages()[0].dict.get("Annots")) as PObj[])[1]) as Map<string, PObj>;
    expect(textOf(note.get("Contents"))).toBe("Prüfen bitte");
    const hl = doc.get((doc.get(doc.pages()[0].dict.get("Annots")) as PObj[])[0]) as Map<string, PObj>;
    expect((hl.get("QuadPoints") as number[]).length).toBe(8);
    reachable(doc);
    // a second save on top of the first: two sections
    const again = await save(out, st => st.annots.push(A(0, { kind: "highlight", rect: [1, 1, 50, 50], color: [1, 0.9, 0.2] })));
    expect(same(out, again.out)).toBe(true);
    expect((again.doc.get(again.doc.pages()[0].dict.get("Annots")) as PObj[]).length).toBe(4);
  });

  test(`${label}: rotate, delete, move pages`, async () => {
    const base = await make();
    const r = await save(base, st => { st.slots[0].turn = 90; st.slots[2].turn = 270; });
    expect(same(base, r.out)).toBe(true);
    expect(r.doc.pages().map(p => p.rotate)).toEqual([90, 90, 270]);
    const m = await save(base, st => { st.slots = [st.slots[2], st.slots[0]]; });
    expect(m.doc.pages().length).toBe(2);
    const text = async (d: PdfDoc, i: number) => latin(await d.decode(d.get(d.pages()[i].dict.get("Contents")) as Stream));
    expect(await text(m.doc, 0)).toContain("Drei");
    expect(await text(m.doc, 1)).toContain("Eins");
    // inherited MediaBox and Resources came along
    expect(m.doc.pages()[0].box).toEqual([0, 0, 612, 792]);
    expect(isDict(m.doc.get(m.doc.pages()[0].dict.get("Resources")))).toBe(true);
    const turnedMoved = await save(base, st => { st.slots = [st.slots[1]]; st.slots[0].turn = 90; });
    expect(turnedMoved.doc.pages().map(p => p.rotate)).toEqual([180]);
    reachable(m.doc);
  });
}

test("form fields: values, /AS, NeedAppearances and an appearance for text", async () => {
  const base = formPdf();
  const { out, doc } = await save(base, st => {
    st.fields.set("Name", "Jörg Müller"); st.fields.set("Haken", "on"); st.fields.set("Wahl", "B"); st.fields.set("Land", "AT");
  });
  expect(same(base, out)).toBe(true);
  const f = doc.fields();
  expect(f.map(x => x.value)).toEqual(["Jörg Müller", "Yes", "B", "AT"]);
  const af = doc.acroForm()!;
  expect(af.get("NeedAppearances")).toBe(true);
  const wd = (n: number) => doc.getNum(n) as Map<string, PObj>;
  expect((wd(6).get("AS") as Name).v).toBe("Yes");
  expect((wd(8).get("AS") as Name).v).toBe("Off");
  expect((wd(9).get("AS") as Name).v).toBe("B");
  const ap = doc.get((doc.get(wd(5).get("AP") ?? null) as Map<string, PObj>).get("N") ?? null) as Stream;
  expect(latin(ap.raw)).toContain("/Tx BMC");
  // and off again
  const off = await save(out, st => { st.fields.set("Haken", "off"); st.fields.set("Wahl", ""); });
  expect(off.doc.fields().map(x => x.value).slice(1, 3)).toEqual(["Off", "Off"]);
});

test("a rebuilt file gets a complete new section and opens again", async () => {
  const s = latin(classic(threePages()));
  const broken = Uint8Array.from(s.replace(/startxref\n\d+/, "startxref\n7"), c => c.charCodeAt(0));
  const { out, doc } = await save(broken, st => st.annots.push(A(0, { kind: "note", x: 100, y: 100, text: "x" })));
  expect(doc.rebuilt).toBe(false);
  expect(doc.pages().length).toBe(3);
  expect((doc.get(doc.pages()[0].dict.get("Annots")) as PObj[]).length).toBe(1);
  expect(same(broken, out)).toBe(true);
});

test("encrypted files get no update", async () => {
  const objs = threePages(); objs.push({ n: 10, body: "<</Filter/Standard>>" });
  const doc = await PdfDoc.open(classic(objs, 1, "/Encrypt 10 0 R"));
  await expect(buildUpdate(doc, newState(doc))).rejects.toThrow("verschlüsselt");
  expect(() => buildCopy([{ doc, pages: [0] }])).toThrow("verschlüsselt");
});

test("extract: chosen pages only, resources once, no dangling references", async () => {
  const base = await streamFile(threePages(), [1, 2, 3, 4, 5]);
  const doc = await PdfDoc.open(base);
  const out = buildCopy([{ doc, pages: [2, 0] }]);
  const d = await PdfDoc.open(out);
  expect(d.pages().length).toBe(2);
  expect(d.rebuilt).toBe(false);
  expect(latin(await d.decode(d.get(d.pages()[0].dict.get("Contents")) as Stream))).toContain("Drei");
  reachable(d);
  // the font is shared by both pages: one object
  const fonts = new Set([0, 1].map(i => ((d.get((d.get(d.pages()[i].dict.get("Resources")) as Map<string, PObj>).get("Font")) as Map<string, PObj>).get("F1") as Ref).n));
  expect(fonts.size).toBe(1);
  // the text of the third page was not in the file
  expect(latin(out)).not.toContain("Zwei");
  expect(pagesLabel([2, 3, 4, 7])).toBe("2-4,7");
});

test("merge: order of the selection, forms kept with unique names, links to dropped pages removed", async () => {
  const a = await PdfDoc.open(formPdf());
  const withLink = classic([
    { n: 1, body: "<</Type/Catalog/Pages 2 0 R>>" },
    { n: 2, body: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 100 100]>>" },
    { n: 3, body: "<</Type/Page/Parent 2 0 R/Annots[5 0 R 6 0 R]>>" },
    { n: 4, body: "<</Type/Page/Parent 2 0 R>>" },
    { n: 5, body: "<</Type/Annot/Subtype/Link/Rect[0 0 10 10]/Dest[4 0 R/Fit]/P 3 0 R>>" },
    { n: 6, body: "<</Type/Annot/Subtype/Widget/FT/Tx/T(Name)/V(x)/Rect[0 0 10 10]/P 3 0 R>>" },
  ]);
  const b = await PdfDoc.open(withLink);
  const out = buildCopy([{ doc: b, pages: [0] }, { doc: a, pages: [0] }, { doc: b, pages: [1] }]);
  const d = await PdfDoc.open(out);
  expect(d.pages().length).toBe(3);
  expect(d.pages()[0].box).toEqual([0, 0, 100, 100]);
  expect(d.pages()[1].box).toEqual([0, 0, 612, 792]);
  reachable(d);
  const names = d.fields().map(f => f.name);
  expect(names.length).toBe(5);
  expect(new Set(names).size).toBe(5);
  expect(names).toContain("Name_2");
  // page 2 of the second file is in the merge, so the link to it stays
  expect((d.get(d.pages()[0].dict.get("Annots")) as PObj[]).length).toBe(2);
  // without that page the link goes, and the page is not taken along
  const alone = await PdfDoc.open(buildCopy([{ doc: b, pages: [0] }]));
  expect(alone.pages().length).toBe(1);
  expect((alone.get(alone.pages()[0].dict.get("Annots")) as PObj[]).length).toBe(1);
  reachable(alone);
  expect(d.fields().every(f => f.widgets.every(w => w.page >= 0))).toBe(true);
});

test("extract from a form keeps only the widgets of the chosen page", async () => {
  const two = classic([
    { n: 1, body: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[5 0 R]>>>>" },
    { n: 2, body: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 100 100]>>" },
    { n: 3, body: "<</Type/Page/Parent 2 0 R/Annots[6 0 R]>>" },
    { n: 4, body: "<</Type/Page/Parent 2 0 R/Annots[7 0 R]>>" },
    { n: 5, body: "<</FT/Tx/T(Zeile)/V(v)/Kids[6 0 R 7 0 R]>>" },
    { n: 6, body: "<</Type/Annot/Subtype/Widget/Parent 5 0 R/Rect[0 0 10 10]/P 3 0 R>>" },
    { n: 7, body: "<</Type/Annot/Subtype/Widget/Parent 5 0 R/Rect[0 0 10 10]/P 4 0 R>>" },
  ]);
  const d = await PdfDoc.open(buildCopy([{ doc: await PdfDoc.open(two), pages: [1] }]));
  expect(d.pages().length).toBe(1);
  expect(d.fields().map(f => [f.name, f.widgets.length])).toEqual([["Zeile", 1]]);
  reachable(d);
});

test("macOS opens the written files and counts the pages (qpdf --check when it is there)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monet-pdf-"));
  try {
    const make = await streamFile(threePages(), [1, 2, 3, 4, 5], 1, true);
    const img = await decodePng(await makePng());
    const cases: [string, Uint8Array, number][] = [];
    const annotated = await save(await PdfDoc.open(classic(threePages())).then(() => classic(threePages())), st => {
      st.annots.push(A(0, { kind: "highlight", rect: [72, 690, 200, 720], color: [1, 0.9, 0.2] }), A(0, { kind: "ink", pts: [[[10, 10], [20, 30]]], color: [0, 0, 1], width: 2 }), A(1, { kind: "stamp", rect: [100, 100, 220, 160], img }));
      st.slots = [st.slots[2], st.slots[0], st.slots[1]];
    });
    cases.push(["classic-annot-moved", annotated.out, 3]);
    const sres = await save(make, st => { st.annots.push(A(0, { kind: "text", rect: [100, 100, 200, 140], text: "Hallo", size: 12, color: [0, 0, 0] })); st.slots.splice(1, 1); });
    cases.push(["stream-annot-deleted", sres.out, 2]);
    cases.push(["form", (await save(formPdf(), st => { st.fields.set("Name", "Anna"); st.fields.set("Haken", "on"); })).out, 1]);
    const a = await PdfDoc.open(make);
    cases.push(["extract", buildCopy([{ doc: a, pages: [2, 1] }]), 2]);
    cases.push(["merge", buildCopy([{ doc: a, pages: [0, 1, 2] }, { doc: await PdfDoc.open(formPdf()), pages: [0] }]), 4]);
    for (const [n, b] of cases) writeFileSync(join(dir, n + ".pdf"), b);
    if (process.env.PDF_KEEP) console.log("KEEP", dir);
    const script = `import PDFKit\nimport Foundation\nfor a in CommandLine.arguments.dropFirst() { let d = PDFDocument(url: URL(fileURLWithPath: a)); print((a as NSString).lastPathComponent, d?.pageCount ?? -1) }`;
    writeFileSync(join(dir, "count.swift"), script);
    const q = Bun.spawnSync(["which", "qpdf"]);
    if (q.exitCode === 0) for (const [n] of cases) expect(Bun.spawnSync(["qpdf", "--check", join(dir, n + ".pdf")]).exitCode).toBeLessThan(3);
    if (process.platform !== "darwin") return;
    const r = Bun.spawnSync(["swift", join(dir, "count.swift"), ...cases.map(([n]) => join(dir, n + ".pdf"))], { env: { ...process.env, CLANG_MODULE_CACHE_PATH: join(dir, "mc") } });
    const lines = r.stdout.toString().trim().split("\n");
    if (r.exitCode !== 0 && lines.length < cases.length) { console.warn("swift/PDFKit unavailable:", r.stderr.toString().slice(0, 200)); return; }
    for (const [n, , pages] of cases) expect(lines).toContain(`${n}.pdf ${pages}`);
  } finally { if (!process.env.PDF_KEEP) rmSync(dir, { recursive: true, force: true }); }
}, 120000);
