// A zip with some entries changed: changed entries are deflated again, every other entry is copied as the stored
// bytes it is (never inflated), so saving one cell of a 40 MB workbook costs that sheet, not the workbook.
import type { Bytes, Zip } from "../types";
import { localBytes } from "../../shared/bytes";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export async function deflateRaw(b: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([localBytes(b)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

interface Out { name: Uint8Array; method: number; crc: number; csize: number; size: number; time: number; date: number; flags: number; data: Uint8Array | null; srcOff: number; srcHead: number }

/**
 * `changes`: entry name -> new content (null deletes the entry). Names not in the zip are added at the end.
 * The entry order of the original is kept, so `[Content_Types].xml` stays first.
 */
export async function patchZip(src: Bytes, zip: Zip, changes: Map<string, Uint8Array | null>): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const outs: Out[] = [];
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const fresh = async (name: string, data: Uint8Array): Promise<Out> => {
    const d = await deflateRaw(data);
    const stored = d.length >= data.length;
    return { name: enc.encode(name), method: stored ? 0 : 8, crc: crc32(data), csize: stored ? data.length : d.length, size: data.length,
      time: dosTime, date: dosDate, flags: 0x0800, data: stored ? data : d, srcOff: -1, srcHead: 0 };
  };
  // entries in the order of their local headers, which is the order the file has them
  const entries = [...zip.entries.values()].sort((a, b) => a.off - b.off);
  for (const en of entries) {
    if (changes.has(en.name)) {
      const c = changes.get(en.name)!;
      if (c) outs.push(await fresh(en.name, c));
      continue;
    }
    const h = await src.read(en.off, 30);
    const hv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (hv.getUint32(0, true) !== 0x04034b50) throw new Error("zip: broken entry " + en.name);
    const flags = hv.getUint16(6, true), time = hv.getUint16(10, true), date = hv.getUint16(12, true);
    let crc = hv.getUint32(14, true);
    const head = 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    if (flags & 0x08 || crc === 0) crc = await centralCrc(src, en.name, zip, crc); // a data descriptor holds it instead
    if (en.size >= 0xffffffff || en.csize >= 0xffffffff) throw new Error("zip: entries over 4 GB are not written");
    outs.push({ name: enc.encode(en.name), method: en.method, crc, csize: en.csize, size: en.size, time, date, flags: flags & 0x0806, data: null, srcOff: en.off, srcHead: head });
  }
  for (const [name, c] of changes) if (c && !zip.entries.has(name)) outs.push(await fresh(name, c));

  // write
  const parts: Uint8Array[] = [];
  const offs: number[] = [];
  let pos = 0;
  for (const o of outs) {
    const lh = new Uint8Array(30 + o.name.length), v = new DataView(lh.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, o.flags, true); v.setUint16(8, o.method, true);
    v.setUint16(10, o.time, true); v.setUint16(12, o.date, true); v.setUint32(14, o.crc, true);
    v.setUint32(18, o.csize, true); v.setUint32(22, o.size, true); v.setUint16(26, o.name.length, true); v.setUint16(28, 0, true);
    lh.set(o.name, 30);
    offs.push(pos); parts.push(lh); pos += lh.length;
    const data = o.data ?? (o.csize ? await readAll(src, o.srcOff + o.srcHead, o.csize) : new Uint8Array(0));
    parts.push(data); pos += data.length;
    if (pos > 0xffffffff) throw new Error("zip: the result is over 4 GB");
  }
  const cdStart = pos;
  for (let k = 0; k < outs.length; k++) {
    const o = outs[k];
    const ch = new Uint8Array(46 + o.name.length), v = new DataView(ch.buffer);
    v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true); v.setUint16(8, o.flags, true);
    v.setUint16(10, o.method, true); v.setUint16(12, o.time, true); v.setUint16(14, o.date, true); v.setUint32(16, o.crc, true);
    v.setUint32(20, o.csize, true); v.setUint32(24, o.size, true); v.setUint16(28, o.name.length, true);
    v.setUint32(42, offs[k], true);
    ch.set(o.name, 46);
    parts.push(ch); pos += ch.length;
  }
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, outs.length, true); ev.setUint16(10, outs.length, true);
  ev.setUint32(12, pos - cdStart, true); ev.setUint32(16, cdStart, true);
  parts.push(end); pos += 22;
  const out = new Uint8Array(pos);
  for (let i = 0, p = 0; i < parts.length; p += parts[i++].length) out.set(parts[i], p);
  return out;
}

async function readAll(src: Bytes, off: number, len: number): Promise<Uint8Array> {
  const out = new Uint8Array(len);
  for (let p = 0; p < len;) {
    const b = await src.read(off + p, Math.min(16 << 20, len - p));
    if (!b.length) throw new Error("zip: short read");
    out.set(b, p); p += b.length;
  }
  return out;
}

/** The CRC of an entry whose local header left it to a data descriptor: inflate it once and compute it. */
async function centralCrc(_src: Bytes, name: string, zip: Zip, fallback: number): Promise<number> {
  const b = await zip.bytes(name);
  return b ? crc32(b) : fallback;
}

/** A new zip from scratch, every entry stored as it is (no compression): for the small blank files of "Neu". */
export function storeZip(files: [string, Uint8Array][], when = new Date()): Uint8Array {
  const enc = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let pos = 0;
  for (const [n, data] of files) {
    const name = enc.encode(n), crc = crc32(data);
    const lh = new Uint8Array(30 + name.length), v = new DataView(lh.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); v.setUint16(8, 0, true);
    v.setUint16(10, time, true); v.setUint16(12, date, true); v.setUint32(14, crc, true);
    v.setUint32(18, data.length, true); v.setUint32(22, data.length, true); v.setUint16(26, name.length, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length), c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
    c.setUint32(42, pos, true);
    ch.set(name, 46);
    parts.push(lh, data); central.push(ch); pos += lh.length + data.length;
  }
  const cdStart = pos, cdLen = central.reduce((s, b) => s + b.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdLen, true); ev.setUint32(16, cdStart, true);
  const out = new Uint8Array(cdStart + cdLen + 22);
  let p = 0;
  for (const b of [...parts, ...central, end]) { out.set(b, p); p += b.length; }
  return out;
}
