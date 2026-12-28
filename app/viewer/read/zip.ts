// A zip read from its directory at the end; an entry is inflated only when asked, in ranged reads of 1 MiB.
import type { Bytes, Zip, ZipEntry } from "../types";
import { readRange } from "./util";
import { localBytes } from "../../shared/bytes";

const STEP = 1 << 20;
/** Directories bigger than this are not read into memory. */
const CD_MAX = 256 << 20;
// Names are UTF-8 today, flagged or not; an old Windows or DOS packer wrote code page 437, where "ü" is 0x81.
const CP437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";
const utf8 = new TextDecoder("utf-8", { fatal: true });
function nameOf(b: Uint8Array): string {
  try { return utf8.decode(b); } catch { let s = ""; for (const c of b) s += c < 128 ? String.fromCharCode(c) : CP437[c - 128]; return s; }
}
const u64 = (dv: DataView, o: number) => Number(dv.getBigUint64(o, true));

/** null for anything that is not a zip (also for a zip whose directory is damaged). */
export async function openZip(src: Bytes): Promise<Zip | null> {
  try { return await open(src); } catch { return null; }
}

async function open(src: Bytes): Promise<Zip | null> {
  if (src.size < 22) return null;
  // end record: 22 bytes plus a comment of at most 65535, and the zip64 locator (20) just before it
  const tailLen = Math.min(src.size, 22 + 65535 + 20);
  const tailOff = src.size - tailLen;
  const tail = await src.read(tailOff, tailLen);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let e = -1, any = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) !== 0x06054b50) continue;
    if (any < 0) any = i;
    if (i + 22 + tv.getUint16(i + 20, true) === tail.length) { e = i; break; } // the comment ends with the file
  }
  if (e < 0) e = any;
  if (e < 0) return null;
  let count = tv.getUint16(e + 10, true), cdSize = tv.getUint32(e + 12, true), cdOff = tv.getUint32(e + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    if (e >= 20 && tv.getUint32(e - 20, true) === 0x07064b50) {
      const z = u64(tv, e - 20 + 8);
      const r = await src.read(z, 56);
      const rv = new DataView(r.buffer, r.byteOffset, r.byteLength);
      if (r.length >= 56 && rv.getUint32(0, true) === 0x06064b50) { count = u64(rv, 32); cdSize = u64(rv, 40); cdOff = u64(rv, 48); }
    }
  }
  if (cdSize > CD_MAX || cdOff + cdSize > src.size) return null;
  const cd = await readRange(src, cdOff, cdSize);
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries = new Map<string, ZipEntry>();
  for (let p = 0, k = 0; k < count && p + 46 <= cd.length; k++) {
    if (cv.getUint32(p, true) !== 0x02014b50) return null;
    const method = cv.getUint16(p + 10, true);
    let csize = cv.getUint32(p + 20, true), size = cv.getUint32(p + 24, true), off = cv.getUint32(p + 42, true);
    const nl = cv.getUint16(p + 28, true), xl = cv.getUint16(p + 30, true), cl = cv.getUint16(p + 32, true);
    if (p + 46 + nl + xl > cd.length) return null;
    const name = nameOf(cd.subarray(p + 46, p + 46 + nl));
    if (size === 0xffffffff || csize === 0xffffffff || off === 0xffffffff) { // zip64 extra field: only the maxed fields, in this order
      for (let x = p + 46 + nl, xe = x + xl; x + 4 <= xe;) {
        const id = cv.getUint16(x, true), len = cv.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (size === 0xffffffff && q + 8 <= xe) { size = u64(cv, q); q += 8; }
          if (csize === 0xffffffff && q + 8 <= xe) { csize = u64(cv, q); q += 8; }
          if (off === 0xffffffff && q + 8 <= xe) { off = u64(cv, q); q += 8; }
          break;
        }
        x += 4 + len;
      }
    }
    const locked = (cv.getUint16(p + 8, true) & 1) === 1;
    entries.set(name, { name, method, csize, size, off, dos: cv.getUint32(p + 12, true), ...(locked ? { locked } : {}) });
    p += 46 + nl + xl + cl;
  }

  const stream = (name: string): ReadableStream<Uint8Array> | null => {
    const en = entries.get(name);
    if (!en || en.locked || (en.method !== 0 && en.method !== 8)) return null;
    if (en.size === 0 && en.csize <= 2) return new ReadableStream({ start(c) { c.close(); } });
    let pos = -1, end = 0;
    const raw = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(c) {
        if (pos < 0) { // the local header says how long its own name and extra field are
          const h = await src.read(en.off, 30);
          const hv = new DataView(h.buffer, h.byteOffset, h.byteLength);
          if (h.length < 30 || hv.getUint32(0, true) !== 0x04034b50) throw new Error("zip: broken entry " + name);
          pos = en.off + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
          end = pos + en.csize;
        }
        if (pos >= end) { c.close(); return; }
        const b = await src.read(pos, Math.min(STEP, end - pos));
        if (!b.length) throw new Error("zip: short read in " + name);
        pos += b.length;
        c.enqueue(localBytes(b));
      },
    }, { highWaterMark: 0 });
    return en.method === 0 ? raw : raw.pipeThrough(new DecompressionStream("deflate-raw"));
  };
  const bytes = async (name: string): Promise<Uint8Array | null> => {
    const s = stream(name);
    if (!s) return null;
    const parts: Uint8Array[] = [], rd = s.getReader();
    let total = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); total += value.length; }
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(total);
    for (let i = 0, p = 0; i < parts.length; p += parts[i++].length) out.set(parts[i], p);
    return out;
  };
  const text = async (name: string): Promise<string | null> => {
    const b = await bytes(name);
    return b ? new TextDecoder().decode(b) : null;
  };
  return { entries, stream, bytes, text };
}
