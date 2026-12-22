// The compound file (OLE) Outlook writes a .msg into: a small file system of storages and streams. Pure; the whole
// file is in memory (a mail is small), streams are cut out when they are asked for.
import { unreadable } from "./util";

export interface CfbNode { name: string; dir: boolean; start: number; size: number; kids: Map<string, CfbNode> }
export interface Cfb { root: CfbNode; bytes(n: CfbNode): Uint8Array }

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
export const isCfb = (b: Uint8Array) => b.length >= 512 && MAGIC.every((x, i) => b[i] === x);

const NONE = 0xfffffffa; // sector numbers from here on are markers (end of chain, free, FAT)

export function openCfb(b: Uint8Array): Cfb {
  if (!isCfb(b)) throw unreadable();
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const shift = dv.getUint16(30, true), mshift = dv.getUint16(32, true);
  if (shift < 7 || shift > 16 || mshift < 3 || mshift > shift) throw unreadable();
  const SS = 1 << shift, MS = 1 << mshift, per = SS >> 2, cutoff = dv.getUint32(56, true), total = Math.ceil(b.length / SS);
  const u32 = (sector: number, i: number) => { const p = (sector + 1) * SS + i * 4; return p + 4 <= b.length ? dv.getUint32(p, true) : 0xffffffff; };

  // the sectors that hold the FAT: 109 in the header, the rest in a chain of its own
  const fatSec: number[] = [];
  for (let i = 0; i < 109; i++) { const s = dv.getUint32(76 + i * 4, true); if (s < NONE) fatSec.push(s); }
  for (let s = dv.getUint32(68, true), k = 0; s < NONE && k < total; k++) {
    for (let i = 0; i < per - 1; i++) { const x = u32(s, i); if (x < NONE) fatSec.push(x); }
    s = u32(s, per - 1);
  }
  const nextOf = (s: number) => { const f = fatSec[Math.floor(s / per)]; return f === undefined ? 0xffffffff : u32(f, s % per); };
  /** A chain never has more sectors than the file: a broken one that runs in a circle ends there. */
  function chain(start: number, next: (s: number) => number, max: number): number[] {
    const out: number[] = [];
    for (let s = start; s < NONE && out.length < max; s = next(s)) out.push(s);
    return out;
  }
  function read(start: number, size = Infinity): Uint8Array {
    const secs = chain(start, nextOf, Math.min(total, Math.ceil(size / SS)));
    const out = new Uint8Array(Math.min(size, secs.length * SS));
    secs.forEach((s, i) => { const p = (s + 1) * SS; if (p < b.length) out.set(b.subarray(p, Math.min(b.length, p + Math.min(SS, out.length - i * SS))), i * SS); });
    return out;
  }

  const dir = read(dv.getUint32(48, true)), dd = new DataView(dir.buffer), count = dir.length >> 7, u16 = new TextDecoder("utf-16le");
  const entry = (i: number) => {
    const p = i << 7, len = Math.max(0, Math.min(64, dd.getUint16(p + 64, true)) - 2);
    return { name: u16.decode(dir.subarray(p, p + len)), type: dir[p + 66], left: dd.getUint32(p + 68, true), right: dd.getUint32(p + 72, true), child: dd.getUint32(p + 76, true), start: dd.getUint32(p + 116, true), size: dd.getUint32(p + 120, true) };
  };
  if (!count) throw unreadable();
  const seen = new Set<number>();
  function fill(node: CfbNode, first: number) {
    const todo = [first];
    while (todo.length) {
      const i = todo.pop()!;
      if (i >= count || seen.has(i)) continue;
      seen.add(i);
      const e = entry(i), n: CfbNode = { name: e.name, dir: e.type === 1, start: e.start, size: e.size, kids: new Map() };
      if (e.type === 1 || e.type === 2) node.kids.set(e.name, n);
      if (n.dir) fill(n, e.child);
      todo.push(e.left, e.right);
    }
  }
  const r = entry(0), root: CfbNode = { name: r.name, dir: true, start: r.start, size: r.size, kids: new Map() };
  seen.add(0);
  fill(root, r.child);

  // streams below the cutoff live in 64 byte pieces inside the root's own stream
  let mini: Uint8Array | null = null, mfat: DataView | null = null;
  function readMini(n: CfbNode): Uint8Array {
    mini ??= read(root.start, root.size);
    if (!mfat) { const m = read(dv.getUint32(60, true)); mfat = new DataView(m.buffer); }
    const f = mfat, secs = chain(n.start, s => (s * 4 + 4 <= f.byteLength ? f.getUint32(s * 4, true) : 0xffffffff), Math.ceil(n.size / MS));
    const out = new Uint8Array(Math.min(n.size, secs.length * MS));
    secs.forEach((s, i) => out.set(mini!.subarray(s * MS, s * MS + Math.min(MS, out.length - i * MS)), i * MS));
    return out;
  }
  return { root, bytes: n => (n.size < cutoff ? readMini(n) : read(n.start, Math.min(n.size, b.length))) };
}
