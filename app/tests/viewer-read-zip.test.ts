// viewer/read/zip.ts and kind.ts: the directory at the end, stored and deflated entries, zip64, ranged reads.
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { bytesOf, zipWrite } from "../tools/viewer-fixtures";
import { kindOf } from "../viewer/read/kind";
import { openZip } from "../viewer/read/zip";
import { localBytes } from "../shared/bytes";

test("byte ranges passed to document APIs preserve offsets and only copy shared buffers", () => {
  const bytes = Uint8Array.of(0, 7, 8, 0);
  const local = localBytes(bytes.subarray(1, 3));
  expect(local.buffer).toBe(bytes.buffer);
  expect([...local]).toEqual([7, 8]);
  const shared = new Uint8Array(new SharedArrayBuffer(4));
  shared.set(bytes);
  const copied = localBytes(shared.subarray(1, 3));
  shared.fill(0);
  expect(copied.buffer).toBeInstanceOf(ArrayBuffer);
  expect([...copied]).toEqual([7, 8]);
});

const dec = new TextDecoder();

describe("openZip", () => {
  test("finds the end record behind a zip comment, stored and deflated entries", async () => {
    const big = "Hallo Welt, äöü. ".repeat(5000);
    const z = zipWrite([{ name: "a.txt", data: "eins" }, { name: "dir/b.txt", data: big }, { name: "c.bin", data: "stored", store: true }, { name: "leer.txt", data: "" }], { comment: "PK\x05\x06 ein Kommentar mit Signatur".repeat(40) });
    const zip = await openZip(bytesOf(z));
    expect(zip).not.toBeNull();
    expect([...zip!.entries.keys()]).toEqual(["a.txt", "dir/b.txt", "c.bin", "leer.txt"]);
    expect(zip!.entries.get("dir/b.txt")!.method).toBe(8);
    expect(zip!.entries.get("c.bin")!.method).toBe(0);
    expect(await zip!.text("a.txt")).toBe("eins");
    expect(await zip!.text("dir/b.txt")).toBe(big);
    expect(await zip!.text("c.bin")).toBe("stored");
    expect(await zip!.text("leer.txt")).toBe("");
    expect(await zip!.bytes("fehlt")).toBeNull();
    expect(zip!.stream("fehlt")).toBeNull();
  });
  test("not a zip: null", async () => {
    expect(await openZip(bytesOf(new TextEncoder().encode("das ist keine zip-datei, sondern Text".repeat(5))))).toBeNull();
    expect(await openZip(bytesOf(new Uint8Array(0)))).toBeNull();
    expect(await openZip(bytesOf(new Uint8Array(10)))).toBeNull();
    const z = zipWrite([{ name: "a", data: "x" }]);
    z[z.length - 22] = 0; // the end record is gone
    expect(await openZip(bytesOf(z))).toBeNull();
  });
  test("reads only the tail and the directory to open, and the entry's own bytes to read it", async () => {
    const noise = new Uint8Array(randomBytes(6 << 20));
    const z = zipWrite([{ name: "noise.bin", data: noise, store: true }, { name: "small.txt", data: "klein" }]);
    const src = bytesOf(z);
    const zip = (await openZip(src))!;
    expect(src.readBytes).toBeLessThan(200_000);
    src.readBytes = 0;
    expect(await zip.text("small.txt")).toBe("klein");
    expect(src.readBytes).toBeLessThan(1000);
  });
  test("a big incompressible deflated entry comes in 1 MiB reads and is inflated whole", async () => {
    const noise = new Uint8Array(randomBytes(5 << 20));
    const z = zipWrite([{ name: "n", data: noise }]);
    const src = bytesOf(z), zip = (await openZip(src))!;
    const before = src.reads;
    const out = await zip.bytes("n");
    expect(out!.length).toBe(noise.length);
    expect(Buffer.compare(Buffer.from(out!), Buffer.from(noise))).toBe(0);
    expect(src.reads - before).toBeGreaterThanOrEqual(5); // 1 header read and at least 5 data reads
  });
  test("zip64: end record locator and extra fields", async () => {
    // one stored entry; sizes and offset written as 0xffffffff with the real numbers in zip64 records
    const name = new TextEncoder().encode("g.txt"), data = new TextEncoder().encode("gross");
    const lh = new Uint8Array(30 + name.length), lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true); lh.set(name, 30);
    const extra = new Uint8Array(4 + 24), ev = new DataView(extra.buffer);
    ev.setUint16(0, 1, true); ev.setUint16(2, 24, true); ev.setBigUint64(4, BigInt(data.length), true); ev.setBigUint64(12, BigInt(data.length), true); ev.setBigUint64(20, 0n, true);
    const cd = new Uint8Array(46 + name.length + extra.length), cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint32(20, 0xffffffff, true); cv.setUint32(24, 0xffffffff, true); cv.setUint16(28, name.length, true); cv.setUint16(30, extra.length, true); cv.setUint32(42, 0xffffffff, true);
    cd.set(name, 46); cd.set(extra, 46 + name.length);
    const cdOff = lh.length + data.length;
    const z64 = new Uint8Array(56), zv = new DataView(z64.buffer);
    zv.setUint32(0, 0x06064b50, true); zv.setBigUint64(4, 44n, true); zv.setBigUint64(24, 1n, true); zv.setBigUint64(32, 1n, true); zv.setBigUint64(40, BigInt(cd.length), true); zv.setBigUint64(48, BigInt(cdOff), true);
    const loc = new Uint8Array(20), kv = new DataView(loc.buffer);
    kv.setUint32(0, 0x07064b50, true); kv.setBigUint64(8, BigInt(cdOff + cd.length), true); kv.setUint32(16, 1, true);
    const end = new Uint8Array(22), nv = new DataView(end.buffer);
    nv.setUint32(0, 0x06054b50, true); nv.setUint16(8, 0xffff, true); nv.setUint16(10, 0xffff, true); nv.setUint32(12, 0xffffffff, true); nv.setUint32(16, 0xffffffff, true);
    const all = [lh, data, cd, z64, loc, end], z = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
    for (let i = 0, p = 0; i < all.length; p += all[i++].length) z.set(all[i], p);
    const zip = await openZip(bytesOf(z));
    expect(zip!.entries.get("g.txt")).toMatchObject({ size: 5, csize: 5, off: 0, method: 0 });
    expect(await zip!.text("g.txt")).toBe("gross");
  });
  test("stream() yields chunks, text() strips nothing but a BOM", async () => {
    const z = zipWrite([{ name: "b.txt", data: "﻿mit BOM" }]);
    const zip = (await openZip(bytesOf(z)))!;
    expect(dec.decode(await zip.bytes("b.txt"))).toBe("mit BOM");
    let n = 0;
    const rd = zip.stream("b.txt")!.getReader();
    for (;;) { const r = await rd.read(); if (r.done) break; n += r.value.length; }
    expect(n).toBeGreaterThan(5);
  });
});

describe("kindOf", () => {
  test("the table of docs/viewer.md, case-insensitive", () => {
    const cases: Record<string, string> = {
      "a.JPG": "image", "b.heic": "image", "c.CR3": "image", "d.rw2": "image", "e.pdf": "pdf", "f.XLSX": "sheet", "g.xlsm": "sheet", "h.csv": "csv", "i.TSV": "csv",
      "j.docx": "docx", "a.eml": "mail", "b.MSG": "mail", "c.emlx": "mail", "d.oft": "mail", "k.md": "markdown", "l.Markdown": "markdown", "m.txt": "text", "n.json": "text", "o.swift": "text", "p.sql": "text", "q.html": "html", "q2.HTM": "html", "r.log": "text",
      "s.doc": "other", "t.xls": "other", "u.pptx": "other", "v.zip": "other", "w.mp4": "video", "w2.MKV": "video", "w3.mp3": "audio", "w4.opus": "audio", "x": "other", "y.": "other", "dir.x/readme": "other", "/a/b/c.PNG": "image", "arch.tar.gz": "other",
    };
    for (const [n, k] of Object.entries(cases)) expect([n, kindOf(n)]).toEqual([n, k]);
    expect(kindOf("constructor")).toBe("other");
    expect(kindOf("a.constructor")).toBe("other");
  });
});
