// The files of Pages, Numbers and Keynote: a zip of .iwa files, each a run of Snappy blocks that hold protobuf messages.
// Only what Monet reads is decoded; every size is bounded, broken input throws.
import type { Zip } from "../../viewer/types";

const MAX_TOTAL = 256 << 20, MAX_OBJECTS = 400_000;
const bad = () => new Error("iwa: not readable");

/* ---------- snappy (raw blocks) ---------- */
export function unsnappy(b: Uint8Array, max = 16 << 20): Uint8Array {
  let p = 0, len = 0;
  for (let shift = 0; ; shift += 7) {
    if (p >= b.length || shift > 28) throw bad();
    const c = b[p++]; len += (c & 127) * 2 ** shift;
    if (c < 128) break;
  }
  if (len > max) throw bad();
  const out = new Uint8Array(len);
  let o = 0;
  while (p < b.length) {
    const tag = b[p++], kind = tag & 3;
    let n: number, off = 0;
    if (kind === 0) {
      n = tag >> 2;
      if (n >= 60) { const k = n - 59; n = 0; for (let i = 0; i < k; i++) n += b[p + i] * 2 ** (8 * i); p += k; }
      n++;
      if (p + n > b.length || o + n > len) throw bad();
      out.set(b.subarray(p, p + n), o); p += n; o += n;
      continue;
    }
    if (kind === 1) { n = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | b[p++]; }
    else if (kind === 2) { n = (tag >> 2) + 1; off = b[p] | (b[p + 1] << 8); p += 2; }
    else { n = (tag >> 2) + 1; off = b[p] + b[p + 1] * 256 + b[p + 2] * 65536 + b[p + 3] * 16777216; p += 4; }
    if (!(off > 0) || off > o || o + n > len || p > b.length) throw bad();
    for (let i = 0; i < n; i++, o++) out[o] = out[o - off]; // byte by byte: a copy may overlap itself
  }
  if (o !== len) throw bad();
  return out;
}

/* ---------- protobuf ---------- */
export type Msg = Map<number, (number | Uint8Array)[]>;
/** The fields of one message, not nested ones: those are parsed when asked. */
export function fields(b: Uint8Array): Msg {
  const m: Msg = new Map();
  let p = 0;
  const varint = () => {
    let v = 0, f = 1;
    for (let k = 0; k < 10; k++, f *= 128) {
      if (p >= b.length) throw bad();
      const c = b[p++]; v += (c & 127) * f;
      if (c < 128) return v;
    }
    throw bad();
  };
  while (p < b.length) {
    const key = varint(), wire = key % 8, no = Math.floor(key / 8);
    let v: number | Uint8Array;
    if (wire === 0) v = varint();
    else {
      const n = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? varint() : -1;
      if (n < 0 || p + n > b.length) throw bad();
      v = b.subarray(p, p + n); p += n;
    }
    const a = m.get(no);
    if (a) a.push(v); else m.set(no, [v]);
  }
  return m;
}
export const num = (m: Msg, no: number, d = 0): number => { const v = m.get(no)?.[0]; return typeof v === "number" ? v : d; };
export const raws = (m: Msg, no: number): Uint8Array[] => (m.get(no) ?? []).filter((v): v is Uint8Array => typeof v !== "number");
export const sub = (m: Msg, no: number): Msg | null => { const v = raws(m, no)[0]; return v ? fields(v) : null; };
export const str = (m: Msg, no: number): string => { const v = raws(m, no)[0]; return v ? new TextDecoder().decode(v) : ""; };
/** A TSP.Reference is a message whose field 1 is the identifier of another object. */
export const refs = (m: Msg, no: number): number[] => raws(m, no).map(r => num(fields(r), 1));

/* ---------- the objects ---------- */
export type Obj = { type: number; data: Uint8Array };
export async function iwaObjects(zip: Zip): Promise<Map<number, Obj>> {
  const out = new Map<number, Obj>();
  let total = 0;
  for (const name of zip.entries.keys()) {
    if (!name.endsWith(".iwa")) continue;
    const file = await zip.bytes(name);
    if (!file) throw bad();
    const parts: Uint8Array[] = [];
    let len = 0;
    for (let p = 0; p + 4 <= file.length;) {
      const n = file[p + 1] | (file[p + 2] << 8) | (file[p + 3] << 16);
      if (file[p] !== 0 || p + 4 + n > file.length) throw bad();
      const u = unsnappy(file.subarray(p + 4, p + 4 + n));
      parts.push(u); len += u.length; total += u.length; p += 4 + n;
      if (total > MAX_TOTAL) throw bad();
    }
    const all = new Uint8Array(len);
    for (let i = 0, at = 0; i < parts.length; at += parts[i++].length) all.set(parts[i], at);
    for (let p = 0; p < all.length;) {
      let n = 0, f = 1, c = 128;
      for (let k = 0; c >= 128; k++, f *= 128) { if (p >= all.length || k > 4) throw bad(); c = all[p++]; n += (c & 127) * f; }
      if (p + n > all.length) throw bad();
      const info = fields(all.subarray(p, p + n)); p += n;
      const id = num(info, 1);
      let first = true;
      for (const mi of raws(info, 2)) {
        const m = fields(mi), size = num(m, 3);
        if (p + size > all.length) throw bad();
        if (first) out.set(id, { type: num(m, 1), data: all.subarray(p, p + size) });
        first = false; p += size;
      }
      if (out.size > MAX_OBJECTS) throw bad();
    }
  }
  return out;
}

/** Every text of a Pages or Keynote file (TSWP.StorageArchive), in the order of the objects; placeholders for objects are cut. */
export function iwaText(objects: Map<number, Obj>, cap = 512 * 1024): string {
  const out: string[] = [];
  let n = 0;
  for (const o of objects.values()) {
    if ((o.type !== 2001 && o.type !== 2005) || n >= cap) continue;
    const t = raws(fields(o.data), 3).map(r => new TextDecoder().decode(r)).join("").replace(/[\ufffc\u0000-\u0008\u000b-\u001f]+/g, " ").trim();
    if (t) { out.push(t); n += t.length + 1; }
  }
  return out.join("\n").slice(0, cap);
}
