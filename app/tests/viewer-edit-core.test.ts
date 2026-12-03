// The shared part of editing (docs/viewer.md, "Editing"): the log, the zip patch, the text encoder, the keys.
import { describe, expect, test } from "bun:test";
import { EditLog, type Op } from "../viewer/edit/log";
import { patchZip, crc32 } from "../viewer/edit/zipwrite";
import { encodeText, textFormat, diff } from "../viewer/edit/text";
import { copyName } from "../viewer/edit/editor";
import { openZip } from "../viewer/read/zip";
import { mapKey } from "../viewer/ui/keys";
import { bytesOf, zipWrite } from "../tools/viewer-fixtures";

function counter(log: EditLog) {
  const st = { v: "" };
  const typ = (ch: string): Op & { s: string } => {
    const op: Op & { s: string } = { label: "Tippen", s: ch, do() { st.v += ch; }, undo() { st.v = st.v.slice(0, -op.s.length); },
      merge(n) { const m = n as typeof op; op.s += m.s; return true; } };
    return op;
  };
  return { st, typ };
}

describe("EditLog", () => {
  test("undo, redo, dirty, saved point", () => {
    const log = new EditLog(), { st, typ } = counter(log);
    expect(log.dirty).toBe(false);
    log.push(typ("a")); log.seal(); log.push(typ("b"));
    expect(st.v).toBe("ab"); expect(log.dirty).toBe(true);
    log.markSaved(); expect(log.dirty).toBe(false);
    log.undo(); expect(st.v).toBe("a"); expect(log.dirty).toBe(true);
    log.redo(); expect(st.v).toBe("ab"); expect(log.dirty).toBe(false);
  });
  test("typing coalesces until sealed, and never across the saved point", () => {
    const log = new EditLog(), { st, typ } = counter(log);
    log.push(typ("a")); log.push(typ("b")); log.push(typ("c"));
    expect(log.size).toBe(1);
    log.markSaved(); log.push(typ("d"));
    expect(log.size).toBe(2);
    log.undo(); expect(st.v).toBe("abc"); expect(log.dirty).toBe(false);
  });
  test("a new change after undo cuts off the redo, and a cut saved point is dirty for ever", () => {
    const log = new EditLog(), { st, typ } = counter(log);
    log.push(typ("a")); log.seal(); log.push(typ("b")); log.markSaved();
    log.undo(); log.push(typ("x"));
    expect(st.v).toBe("ax"); expect(log.canRedo).toBe(false); expect(log.dirty).toBe(true);
    log.undo(); expect(log.dirty).toBe(true);
  });
  test("onChange fires on push, undo, redo, save", () => {
    const log = new EditLog(), { typ } = counter(log);
    let n = 0; log.onChange(() => n++);
    log.push(typ("a")); log.undo(); log.redo(); log.markSaved();
    expect(n).toBe(4);
  });
});

describe("patchZip", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  test("changes one entry, copies the others byte for byte, adds and deletes", async () => {
    const big = "x".repeat(50000);
    const src = zipWrite([{ name: "[Content_Types].xml", data: "<Types/>" }, { name: "a.xml", data: "<a>alt</a>" }, { name: "b.bin", data: big }, { name: "c.txt", data: "weg" }]);
    const zip = (await openZip(bytesOf(src)))!;
    const out = await patchZip(bytesOf(src), zip, new Map<string, Uint8Array | null>([["a.xml", enc("<a>neu</a>")], ["c.txt", null], ["d.txt", enc("dazu")]]));
    const z2 = (await openZip(bytesOf(out)))!;
    expect([...z2.entries.keys()]).toEqual(["[Content_Types].xml", "a.xml", "b.bin", "d.txt"]);
    expect(await z2.text("a.xml")).toBe("<a>neu</a>");
    expect(await z2.text("b.bin")).toBe(big);
    expect(await z2.text("d.txt")).toBe("dazu");
    // b.bin's stored bytes are the same bytes
    const raw = (z: Uint8Array, e: { off: number; csize: number }) => { const v = new DataView(z.buffer, z.byteOffset); const hl = 30 + v.getUint16(e.off + 26, true) + v.getUint16(e.off + 28, true); return z.subarray(e.off + hl, e.off + hl + e.csize); };
    expect(raw(out, z2.entries.get("b.bin")!)).toEqual(raw(src, zip.entries.get("b.bin")!));
  });
  test("crc32 of a known string", () => { expect(crc32(enc("The quick brown fox jumps over the lazy dog"))).toBe(0x414fa339); });
  test("python's zipfile reads the result, when python3 is there", async () => {
    const src = zipWrite([{ name: "a.xml", data: "<a/>" }, { name: "b.xml", data: "<b>" + "y".repeat(3000) + "</b>" }]);
    const zip = (await openZip(bytesOf(src)))!;
    const out = await patchZip(bytesOf(src), zip, new Map([["a.xml", enc("<a>neu</a>")]]));
    const f = `/tmp/monet-zip-${process.pid}.zip`;
    await Bun.write(f, out);
    const r = Bun.spawnSync(["python3", "-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(z.read('a.xml').decode())", f]);
    if (r.exitCode === null || r.stderr.toString().includes("No such file")) return;
    expect(r.stdout.toString().trim()).toBe("<a>neu</a>");
  });
});

describe("text encoder", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  test("keeps CRLF, BOM and the final line ending", () => {
    const orig = new Uint8Array([0xef, 0xbb, 0xbf, ...enc("a\r\nb\r\n")]);
    const f = textFormat(orig, orig[orig.length - 1]);
    expect(f).toEqual({ encoding: "utf-8", bom: true, eol: "\r\n", finalEol: true });
    expect(encodeText(["a", "b"], f)).toEqual(orig);
  });
  test("windows-1252 stays windows-1252, and becomes UTF-8 when a character does not fit", () => {
    const orig = new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80, 0x0a]); // "Grüße €\n"
    const f = textFormat(orig, 0x0a);
    expect(f.encoding).toBe("windows-1252");
    expect(encodeText(["Grüße €"], f)).toEqual(orig);
    const out = encodeText(["Grüße ✓"], f);
    expect([...out.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(out.subarray(3))).toBe("Grüße ✓\n");
  });
  test("diff finds the changed span", () => {
    expect(diff("Hallo Welt", "Hallo schöne Welt")).toEqual({ from: 6, removed: "", added: "schöne " });
    expect(diff("aaa", "aa")).toEqual({ from: 2, removed: "a", added: "" });
  });
});

describe("keys and names", () => {
  test("editing commands", () => {
    expect(mapKey({ key: "z", meta: true })?.cmd).toBe("undo");
    expect(mapKey({ key: "z", meta: true, shift: true })?.cmd).toBe("redo");
    expect(mapKey({ key: "s", meta: true, shift: true })?.cmd).toBe("savecopy");
    expect(mapKey({ key: "s", ctrl: true, inField: true })?.cmd).toBe("save");
    expect(mapKey({ key: "b", meta: true, inField: true })?.cmd).toBe("bold");
    expect(mapKey({ key: "Backspace" })?.cmd).toBe("delete");
    expect(mapKey({ key: "Backspace", inField: true })).toBeNull();
    expect(mapKey({ key: "undo" })?.cmd).toBe("undo");
    expect(mapKey({ key: "g" })?.cmd).toBe("lichttisch");
  });
  test("copy names", () => {
    expect(copyName("Bericht.xlsx")).toBe("Bericht Kopie.xlsx");
    expect(copyName("README")).toBe("README Kopie");
  });
});
