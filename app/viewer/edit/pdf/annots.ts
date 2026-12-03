// The annotations the viewer adds, each with an appearance stream (/AP /N) so every viewer draws it the same.
// Coordinates are PDF user space of the page (y up). The model is plain data: the view draws it, `buildAnnot` writes it.
import { Name, Out, Ref, Str, Stream, dict, num, str, deflate, writeObj, type Dict, type PObj } from "./objects";
import type { Box } from "./reader";
import type { Raster } from "./png";
import type { Update } from "./update";

export type RGB = [number, number, number];
interface Base { id: number; page: number }
export type Annot = Base & (
  | { kind: "highlight"; rect: Box; color: RGB }
  | { kind: "note"; x: number; y: number; text: string }
  | { kind: "ink"; pts: [number, number][][]; color: RGB; width: number }
  | { kind: "text"; rect: Box; text: string; size: number; color: RGB }
  | { kind: "stamp"; rect: Box; img: Raster }
);
export const YELLOW: RGB = [1, 0.9, 0.2];
export const INK: RGB = [0.1, 0.2, 0.7];
export const BLACK: RGB = [0, 0, 0];
export const NOTE = 18;

/** Size of a text box for a text at a font size, from Helvetica's average width: the same numbers the view draws. */
export function textBox(text: string, size: number): { w: number; h: number; lines: string[] } {
  const lines = text.split("\n");
  const longest = Math.max(1, ...lines.map(l => l.length));
  return { lines, w: Math.max(24, longest * size * 0.53 + 6), h: lines.length * size * 1.2 + 4 };
}

/** WinAnsi bytes of a text: Latin-1 as it is, a few typographic marks, the rest "?". */
export function winAnsi(s: string): Uint8Array {
  const extra: Record<number, number> = { 0x20ac: 0x80, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2026: 0x85 };
  return Uint8Array.from(s, ch => { const c = ch.charCodeAt(0); return extra[c] ?? (c < 256 && (c < 0x80 || c > 0x9f) ? c : 63); });
}
export function pdfDate(d = new Date()): Str {
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return str(`D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`);
}
const c3 = (c: RGB) => c.map(num).join(" ");

/** A Form XObject: the appearance of an annotation or a field. */
export function formXObject(bbox: Box, content: string | Uint8Array, resources: Dict): Stream {
  const raw = typeof content === "string" ? Uint8Array.from(content, ch => ch.charCodeAt(0) & 255) : content;
  return new Stream(dict({ Type: new Name("XObject"), Subtype: new Name("Form"), BBox: bbox, Resources: resources }), raw);
}
/** `(text) Tj` with the string written as a PDF string. */
export function showText(s: string): string {
  const o = new Out(); writeObj(new Str(winAnsi(s)), o);
  return new TextDecoder("latin1").decode(o.done()) + " Tj";
}

/** Writes the annotation and its appearance; returns the annotation object. */
export async function buildAnnot(u: Update, a: Annot, pageRef: Ref): Promise<Ref> {
  const common = (sub: string, rect: Box, extra: Record<string, PObj>): Dict => dict({
    Type: new Name("Annot"), Subtype: new Name(sub), Rect: rect, F: 4, P: pageRef, M: pdfDate(), ...extra,
  });
  switch (a.kind) {
    case "highlight": {
      const [x0, y0, x1, y1] = a.rect;
      const gs = dict({ GS: dict({ Type: new Name("ExtGState"), BM: new Name("Multiply") }) });
      const ap = u.add(formXObject(a.rect, `/GS gs ${c3(a.color)} rg ${num(x0)} ${num(y0)} ${num(x1 - x0)} ${num(y1 - y0)} re f`, dict({ ExtGState: gs })));
      return u.add(common("Highlight", a.rect, { QuadPoints: [x0, y1, x1, y1, x0, y0, x1, y0], C: [...a.color], AP: dict({ N: ap }), Contents: str("") }));
    }
    case "note": {
      const rect: Box = [a.x, a.y - NOTE, a.x + NOTE, a.y];
      const ink = "0.45 0.35 0";
      const ap = u.add(formXObject([0, 0, NOTE, NOTE], `1 0.85 0.2 rg ${ink} RG 1 w 1 1 16 16 re B ${ink} RG 4 13 m 14 13 l S 4 9.5 m 14 9.5 l S 4 6 m 10 6 l S`, new Map()));
      return u.add(common("Text", rect, { Contents: str(a.text), Name: new Name("Note"), C: [1, 0.85, 0.2], Open: false, AP: dict({ N: ap }) }));
    }
    case "ink": {
      const all = a.pts.flat();
      const pad = a.width + 1;
      const rect: Box = [Math.min(...all.map(p => p[0])) - pad, Math.min(...all.map(p => p[1])) - pad, Math.max(...all.map(p => p[0])) + pad, Math.max(...all.map(p => p[1])) + pad];
      let cs = `${c3(a.color)} RG ${num(a.width)} w 1 J 1 j `;
      for (const path of a.pts) {
        const pts = path.length === 1 ? [path[0], [path[0][0] + 0.01, path[0][1]] as [number, number]] : path;
        cs += pts.map((p, i) => `${num(p[0])} ${num(p[1])} ${i ? "l" : "m"}`).join(" ") + " S ";
      }
      const ap = u.add(formXObject(rect, cs, new Map()));
      return u.add(common("Ink", rect, {
        InkList: a.pts.map(p => p.flatMap(q => [q[0], q[1]])), C: [...a.color], BS: dict({ W: a.width }), Contents: str(""), AP: dict({ N: ap }),
      }));
    }
    case "text": {
      const [x0, , , y1] = a.rect, lh = a.size * 1.2;
      const lines = a.text.split("\n");
      let cs = `q BT /Helv ${num(a.size)} Tf ${c3(a.color)} rg ${num(lh)} TL ${num(x0 + 2)} ${num(y1 - 2 - a.size)} Td `;
      cs += lines.map(l => showText(l)).join(" T* ") + " ET Q";
      const fonts = dict({ Font: dict({ Helv: u.helvetica() }) });
      const ap = u.add(formXObject(a.rect, cs, fonts));
      return u.add(common("FreeText", a.rect, {
        Contents: str(a.text), DA: str(`/Helv ${num(a.size)} Tf ${c3(a.color)} rg`), Q: 0, BS: dict({ W: 0 }), AP: dict({ N: ap }),
      }));
    }
    case "stamp": {
      const [x0, y0, x1, y1] = a.rect, w = x1 - x0, h = y1 - y0;
      const im = a.img;
      const img: Dict = dict({ Type: new Name("XObject"), Subtype: new Name("Image"), Width: im.w, Height: im.h, ColorSpace: new Name("DeviceRGB"), BitsPerComponent: 8, Filter: new Name("FlateDecode") });
      if (im.alpha && im.alpha.some(v => v !== 255)) {
        const m = u.add(new Stream(dict({ Type: new Name("XObject"), Subtype: new Name("Image"), Width: im.w, Height: im.h, ColorSpace: new Name("DeviceGray"), BitsPerComponent: 8, Filter: new Name("FlateDecode") }), await deflate(im.alpha)));
        img.set("SMask", m);
      }
      const ir = u.add(new Stream(img, await deflate(im.rgb)));
      const ap = u.add(formXObject([0, 0, w, h], `q ${num(w)} 0 0 ${num(h)} 0 0 cm /Im0 Do Q`, dict({ XObject: dict({ Im0: ir }) })));
      return u.add(common("Stamp", a.rect, { Name: new Name("Signature"), Contents: str("Unterschrift"), AP: dict({ N: ap }) }));
    }
  }
}
