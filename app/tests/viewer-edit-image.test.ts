import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeOrientation, imageSize, readOrientation, turnJpeg } from "../viewer/edit/exif";
import {
  aspectRatio, fitCrop, fractionRatio, initialState, isPlain, isTurnOnly, layout, moveCrop, outputSize, resizeCrop,
  saveArgs, stateOp, straightScale, turnCrop, turnState, type Crop, type Model,
} from "../viewer/edit/image";
import { EditLog } from "../viewer/edit/log";

// an 8 by 8 JPEG made by sips; its APP segments are dropped and rebuilt below
const BASE = Uint8Array.from(atob("/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8Ah1S2vpLltB0/Vbd4tLtYGtrW5in+13zSRi2laQqirayefcRrcSSSK7PMBG0RklZ+d/4Qn4h/9CjZf+DC5/8AllXUXX/JV9b/AOveb/0/6BX0BXjcQZzPD4ydCEVaKh/N1hFvZpbvZJJLRJJJH03DeMjVoOVWjCUr6uUVJvRattPV9bWV+h//2Q=="), c => c.charCodeAt(0));
function pieces(): Uint8Array {
  let o = 2;
  while (BASE[o] === 0xff && BASE[o + 1] >= 0xe0 && BASE[o + 1] <= 0xef) o += 2 + ((BASE[o + 2] << 8) | BASE[o + 3]);
  return BASE.subarray(o);
}
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, a) => n + a.length, 0)); let k = 0; for (const a of p) { o.set(a, k); k += a.length; } return o; };
const SOI = Uint8Array.of(0xff, 0xd8);
const JFIF = Uint8Array.of(0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0);
/** APP1 Exif with IFD0 = [Make-like filler tag, Orientation] and some bytes after; returns the segment and where the value is. */
function exif(orientation: number, le: boolean): { seg: Uint8Array; at: number } {
  const w16 = (v: number) => (le ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const w32 = (v: number) => (le ? [v & 255, (v >> 8) & 255, 0, 0] : [0, 0, v >> 8, v & 255]);
  const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...w16(42), ...w32(8),
    ...w16(2),
    ...w16(0x010f), ...w16(2), ...w32(4), 0x41, 0x42, 0x43, 0,            // Make "ABC", inline
    ...w16(0x0112), ...w16(3), ...w32(1), ...w16(orientation), 0, 0,
    ...w32(0)];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = body.length + 2;
  return { seg: Uint8Array.from([0xff, 0xe1, len >> 8, len & 255, ...body]), at: 4 + 6 + 8 + 2 + 12 + 8 };
}
const noExif = () => cat(SOI, JFIF, pieces());
const withExif = (o: number, le: boolean) => { const e = exif(o, le); return { bytes: cat(SOI, JFIF, e.seg, pieces()), at: 2 + JFIF.length + e.at }; };

describe("composeOrientation", () => {
  // the table: clockwise turns of each of the 8 orientations (value after +90, +180, +270)
  const TABLE: Record<number, [number, number, number]> = {
    1: [6, 3, 8], 2: [7, 4, 5], 3: [8, 1, 6], 4: [5, 2, 7], 5: [2, 7, 4], 6: [3, 8, 1], 7: [4, 5, 2], 8: [1, 6, 3],
  };
  for (const [from, to] of Object.entries(TABLE)) {
    test("from " + from, () => {
      expect(composeOrientation(Number(from), 0)).toBe(Number(from));
      expect([90, 180, 270].map(r => composeOrientation(Number(from), r))).toEqual(to);
    });
  }
  test("four right turns are none", () => { for (let o = 1; o <= 8; o++) { let v = o; for (let k = 0; k < 4; k++) v = composeOrientation(v, 90); expect(v).toBe(o); } });
});

describe("turnJpeg", () => {
  for (const le of [false, true]) for (let o = 1; o <= 8; o++) for (const rot of [90, 180, 270]) {
    test(`${le ? "little" : "big"} endian, orientation ${o}, turn ${rot}`, () => {
      const { bytes, at } = withExif(o, le);
      expect(readOrientation(bytes)).toBe(o);
      const out = turnJpeg(bytes, rot)!;
      expect(out.length).toBe(bytes.length);
      expect(readOrientation(out)).toBe(composeOrientation(o, rot));
      for (let k = 0; k < bytes.length; k++) if (k !== at && k !== at + 1) expect(out[k]).toBe(bytes[k]);
      expect(bytes === out).toBe(false);
    });
  }
  test("a JPEG without Exif gets one segment after JFIF, the rest untouched", () => {
    const src = noExif();
    for (const rot of [90, 180, 270]) {
      const out = turnJpeg(src, rot)!;
      expect(out.length).toBe(src.length + 36);
      expect(readOrientation(out)).toBe(composeOrientation(1, rot));
      const at = 2 + JFIF.length;
      expect(Array.from(out.subarray(0, at))).toEqual(Array.from(src.subarray(0, at)));
      expect(Array.from(out.subarray(at + 36))).toEqual(Array.from(src.subarray(at)));
    }
  });
  test("without JFIF the segment follows SOI", () => {
    const src = cat(SOI, pieces()), out = turnJpeg(src, 90)!;
    expect(readOrientation(out)).toBe(6);
    expect(Array.from(out.subarray(38))).toEqual(Array.from(src.subarray(2)));
  });
  test("turning twice by 90 equals 180", () => {
    const a = turnJpeg(turnJpeg(noExif(), 90)!, 90)!, b = turnJpeg(noExif(), 180)!;
    expect(Array.from(a)).toEqual(Array.from(b));
  });
  test("Exif without an Orientation entry, and non-JPEG, go native", () => {
    const e = exif(1, false).seg.slice();
    // rename the Orientation tag to something else
    const k = e.findIndex((v, i) => v === 0x01 && e[i + 1] === 0x12);
    e[k + 1] = 0x13;
    expect(turnJpeg(cat(SOI, e, pieces()), 90)).toBeNull();
    expect(turnJpeg(Uint8Array.of(1, 2, 3, 4, 5, 6), 90)).toBeNull();
  });
  test("rot 0 keeps the value", () => { expect(readOrientation(turnJpeg(withExif(6, false).bytes, 0)!)).toBe(6); });
  test("imageSize reads the SOF and applies the orientation", () => {
    expect(imageSize(noExif())).toEqual([8, 8]);
    expect(imageSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 200, 8, 6]))).toEqual([256, 200]);
  });
  // ImageIO is what Preview, Quick Look and the viewer's /image route use; `sips -g orientation` has no such key
  const IIO = "ObjC['import']('ImageIO');function run(a){const s=$.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(a[0]),$());return String(ObjC.deepUnwrap(ObjC.castRefToObject($.CGImageSourceCopyPropertiesAtIndex(s,0,$()))).Orientation)}";
  const mac = process.platform === "darwin" && Bun.spawnSync(["which", "osascript"]).exitCode === 0;
  test.skipIf(!mac)("macOS (ImageIO) reads the orientation", () => {
    const dir = mkdtempSync(join(tmpdir(), "monet-exif-"));
    try {
      const read = (b: Uint8Array) => { const f = join(dir, "t.jpg"); writeFileSync(f, b); return Bun.spawnSync(["osascript", "-l", "JavaScript", "-e", IIO, f]).stdout.toString().trim(); };
      expect(read(turnJpeg(noExif(), 90)!)).toBe("6");
      expect(read(turnJpeg(noExif(), 270)!)).toBe("8");
      expect(read(turnJpeg(withExif(6, true).bytes, 90)!)).toBe("3");
      expect(read(turnJpeg(withExif(2, false).bytes, 90)!)).toBe("7");
      expect(read(noExif())).toBe("undefined");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("image state", () => {
  const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));
  test("straighten scale", () => {
    expect(straightScale(0, 400, 300)).toBe(1);
    const s = straightScale(10, 400, 300), a = 10 * Math.PI / 180;
    expect(s).toBeCloseTo(1 / (Math.cos(a) + (4 / 3) * Math.sin(a)), 12);
    expect(straightScale(-10, 400, 300)).toBeCloseTo(s, 12);
    expect(straightScale(10, 300, 400)).toBeCloseTo(s, 12);
    // the scaled rectangle's corners lie on the turned picture's edge
    const w = 400, h = 300, rw = s * w / 2, rh = s * h / 2;
    expect(rw * Math.cos(a) + rh * Math.sin(a)).toBeLessThanOrEqual(w / 2 + 1e-9);
    expect(rw * Math.sin(a) + rh * Math.cos(a)).toBeCloseTo(h / 2, 9);
    expect(straightScale(45, 1, 1)).toBeCloseTo(Math.SQRT1_2 / 1, 9);
  });
  test("crop follows the turns", () => {
    const c: Crop = [0.1, 0.2, 0.3, 0.4];
    near(turnCrop(c, 90), [0.4, 0.1, 0.4, 0.3]);
    near(turnCrop(c, 180), [0.6, 0.4, 0.3, 0.4]);
    near(turnCrop(c, 270), [0.2, 0.6, 0.4, 0.3]);
    let x = c; for (let k = 0; k < 4; k++) x = turnCrop(x, 90);
    near(x, c);
    near(turnCrop(turnCrop(c, 90), 270), c);
    near(turnCrop(turnCrop(c, 90), 90), turnCrop(c, 180));
    const s = turnState({ ...initialState(), crop: c, angle: 5 }, 90);
    expect(s.rot).toBe(90); expect(s.angle).toBe(5);
    expect(turnState(turnState(s, 270), 270).rot).toBe(270);
  });
  test("plain and turn only", () => {
    expect(isPlain(initialState())).toBe(true);
    const t = turnState(initialState(), 90);
    expect(isTurnOnly(t)).toBe(true);
    expect(isTurnOnly({ ...t, max: 800 })).toBe(false);
    expect(isTurnOnly({ ...t, angle: 1 })).toBe(false);
    expect(isTurnOnly({ ...t, crop: [0, 0, 0.5, 1] })).toBe(false);
    expect(isPlain({ ...initialState(), max: 800 })).toBe(false);
  });
  test("ops undo and redo exactly, the slider merges", () => {
    const m: Model = { state: initialState() }, log = new EditLog();
    let draws = 0; const redraw = () => draws++;
    log.push(stateOp(m, "Rechts drehen", turnState(m.state, 90), redraw));
    log.push(stateOp(m, "Zuschneiden", { ...m.state, crop: [0.1, 0.1, 0.5, 0.5] }, redraw));
    log.seal();
    log.push(stateOp(m, "Begradigen", { ...m.state, angle: 3 }, redraw, "angle"));
    log.push(stateOp(m, "Begradigen", { ...m.state, angle: 4 }, redraw, "angle"));
    expect(log.size).toBe(3);
    expect(m.state).toEqual({ rot: 90, angle: 4, crop: [0.1, 0.1, 0.5, 0.5], max: 0 });
    log.undo(); expect(m.state.angle).toBe(0);
    log.undo(); expect(m.state.crop).toEqual([0, 0, 1, 1]); expect(m.state.rot).toBe(90);
    log.undo(); expect(m.state).toEqual(initialState());
    log.redo(); log.redo(); log.redo();
    expect(m.state.angle).toBe(4);
    expect(draws).toBeGreaterThan(5);
  });
  test("layout: plain fits the box; a turned crop shows the right part", () => {
    const L = layout(initialState(), 400, 300, 200, 200);
    expect([L.winW, L.winH, L.left, L.top, L.deg]).toEqual([200, 150, 0, 0, 0]);
    // a right half crop: the window is half as wide and the picture sits shifted left by half its width
    const R = layout({ ...initialState(), crop: [0.5, 0, 0.5, 1] }, 400, 300, 200, 300);
    expect(R.winW).toBeCloseTo(200); expect(R.winH).toBeCloseTo(300);
    expect(R.left).toBeCloseTo(-200); expect(R.top).toBeCloseTo(0); expect(R.imgW).toBeCloseTo(400);
    // turned right: the picture is 300 wide and 400 tall as shown
    const T = layout({ ...initialState(), rot: 90 }, 400, 300, 300, 400);
    expect([T.w, T.h]).toEqual([300, 400]);
    expect(T.winW).toBeCloseTo(300); expect(T.deg).toBe(90);
    // straightened: the window is the scaled rectangle
    const S = layout({ ...initialState(), angle: 10 }, 400, 300, 1000, 1000), sc = straightScale(10, 400, 300);
    expect(S.sc).toBeCloseTo(sc); expect(S.winW / S.winH).toBeCloseTo(4 / 3);
    expect(S.imgW * sc).toBeCloseTo(S.winW);
    expect(S.left + S.imgW / 2).toBeCloseTo(S.winW / 2);
    // the crop tool shows everything
    expect(layout({ ...initialState(), crop: [0.5, 0, 0.5, 1] }, 400, 300, 200, 200, true).winW).toBe(200);
  });
  test("output size", () => {
    expect(outputSize(initialState(), 4000, 3000)).toEqual([4000, 3000]);
    expect(outputSize({ ...initialState(), rot: 90 }, 4000, 3000)).toEqual([3000, 4000]);
    expect(outputSize({ ...initialState(), crop: [0, 0, 0.5, 0.5] }, 4000, 3000)).toEqual([2000, 1500]);
    expect(outputSize({ ...initialState(), max: 1000 }, 4000, 3000)).toEqual([1000, 750]);
    expect(outputSize({ ...initialState(), max: 5000 }, 4000, 3000)).toEqual([4000, 3000]);
  });
  test("crop frame: ratios, move, resize", () => {
    expect(aspectRatio("4:3", 300, 400)).toBeCloseTo(3 / 4);
    expect(aspectRatio("16:9", 400, 300)).toBeCloseTo(16 / 9);
    expect(aspectRatio("Frei", 4, 3)).toBeNull();
    expect(aspectRatio("Original", 400, 300)).toBeCloseTo(4 / 3);
    expect(fractionRatio(1, 400, 300)).toBeCloseTo(0.75);
    const f = fitCrop([0, 0, 1, 1], 0.75);
    expect(f[2] / f[3] * 400 / 300 * 1).toBeCloseTo(1); // pixel ratio 1:1
    expect(moveCrop([0.5, 0.5, 0.4, 0.4], 0.5, -1)).toEqual([0.6, 0, 0.4, 0.4]);
    // free: the south east corner follows the pointer, the north west stays
    near(resizeCrop([0.2, 0.2, 0.3, 0.3], "se", 0.9, 0.7, null), [0.2, 0.2, 0.7, 0.5]);
    near(resizeCrop([0.2, 0.2, 0.3, 0.3], "w", 0.1, 0.9, null), [0.1, 0.2, 0.4, 0.3]);
    // never inverted or outside
    const inv = resizeCrop([0.2, 0.2, 0.3, 0.3], "e", 0, 0, null);
    expect(inv[2]).toBeGreaterThan(0);
    near(resizeCrop([0.2, 0.2, 0.3, 0.3], "se", 5, 5, null), [0.2, 0.2, 0.8, 0.8]);
    // locked 1:1 on a 4:3 picture: fractional ratio 0.75
    const r = resizeCrop([0.1, 0.1, 0.3, 0.4], "se", 0.7, 0.6, 0.75);
    expect(r[0]).toBeCloseTo(0.1); expect(r[1]).toBeCloseTo(0.1); expect(r[2] / r[3]).toBeCloseTo(0.75);
    const e = resizeCrop([0.1, 0.1, 0.3, 0.4], "e", 0.9, 0, 0.75);
    expect(e[2] / e[3]).toBeCloseTo(0.75); expect(e[1] + e[3]).toBeLessThanOrEqual(1 + 1e-9); expect(e[1]).toBeGreaterThanOrEqual(-1e-9);
    const n = resizeCrop([0.3, 0.5, 0.3, 0.3], "n", 0, 0, 1);
    expect(n[2] / n[3]).toBeCloseTo(1); expect(n[1] + n[3]).toBeCloseTo(0.8);
  });
  test("save arguments", () => {
    expect(saveArgs({ rot: 270, angle: -3.25, crop: [0.1, 0.2, 0.5, 0.25], max: 1920 }, 4, true))
      .toEqual({ i: 4, rot: 270, crop: "0.1,0.2,0.5,0.25", angle: "-3.25", max: 1920, copy: 1 });
  });
});
