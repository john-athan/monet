// Ranged reads over a fetcher, with a cache of aligned 1 MiB blocks (LRU, ~32 MiB), so a zip directory read and the
// streaming that follows do not fetch the same bytes twice. Pure: the fetcher is injected (tests use a Uint8Array).
export const BLOCK = 1 << 20;
const RUN = 16; // blocks per request, the bridge caps a slice at 16 MiB

export type Fetcher = (i: number, off: number, len: number) => Promise<Uint8Array>;

export class BlockCache {
  private map = new Map<string, Uint8Array>();
  private inflight = new Map<string, Promise<void>>();
  bytes = 0;
  constructor(private fetcher: Fetcher, private cap = 32 << 20) {}

  get blocks() { return this.map.size; }
  clear() { this.map.clear(); this.inflight.clear(); this.bytes = 0; }

  private touch(k: string): Uint8Array | undefined {
    const v = this.map.get(k);
    if (v) { this.map.delete(k); this.map.set(k, v); }
    return v;
  }
  private put(k: string, v: Uint8Array) {
    const old = this.map.get(k);
    if (old) { this.bytes -= old.length; this.map.delete(k); }
    this.map.set(k, v); this.bytes += v.length;
    while (this.bytes > this.cap && this.map.size > 1) {
      const first = this.map.keys().next().value!;
      this.bytes -= this.map.get(first)!.length; this.map.delete(first);
    }
  }

  /** Fetches the missing blocks b0..b1 of file i, one request per run of neighbours. */
  private async fill(i: number, size: number, b0: number, b1: number) {
    const waits: Promise<void>[] = [];
    let b = b0;
    while (b <= b1) {
      const k = `${i}:${b}`;
      if (this.map.has(k)) { b++; continue; }
      const pending = this.inflight.get(k);
      if (pending) { waits.push(pending); b++; continue; }
      let e = b;
      while (e + 1 <= b1 && e + 1 - b < RUN - 1 && !this.map.has(`${i}:${e + 1}`) && !this.inflight.has(`${i}:${e + 1}`)) e++;
      const from = b, to = e;
      const p = (async () => {
        const off = from * BLOCK, len = Math.min((to - from + 1) * BLOCK, size - off);
        const buf = await this.fetcher(i, off, len);
        for (let x = from; x <= to; x++) {
          const s = (x - from) * BLOCK;
          if (s < buf.length) this.put(`${i}:${x}`, buf.subarray(s, Math.min(s + BLOCK, buf.length)));
        }
      })().finally(() => { for (let x = from; x <= to; x++) this.inflight.delete(`${i}:${x}`); });
      for (let x = from; x <= to; x++) this.inflight.set(`${i}:${x}`, p);
      waits.push(p);
      b = e + 1;
    }
    await Promise.all(waits);
  }

  async read(i: number, size: number, off: number, len: number): Promise<Uint8Array> {
    len = Math.min(len, size - off);
    if (len <= 0 || off < 0) return new Uint8Array(0);
    const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK);
    await this.fill(i, size, b0, b1);
    const out = new Uint8Array(len);
    for (let b = b0; b <= b1; b++) {
      let blk = this.touch(`${i}:${b}`);
      if (!blk) { await this.fill(i, size, b, b); blk = this.touch(`${i}:${b}`); } // evicted meanwhile (tiny cache)
      if (!blk) throw new Error("short read");
      const bs = b * BLOCK, from = Math.max(off, bs), to = Math.min(off + len, bs + blk.length);
      if (to > from) out.set(blk.subarray(from - bs, to - bs), from - off);
    }
    return out;
  }
}
