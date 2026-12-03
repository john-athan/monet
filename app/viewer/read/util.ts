// Shared helpers of the readers: errors, yielding, progress throttle, a streaming XML scanner, entity decoding.
// Pure: only web platform APIs that Bun, Safari 17+ and Android WebView all have.
import type { Bytes } from "../types";

export const UNREADABLE = "Diese Datei lässt sich nicht lesen.";
export const unreadable = () => new Error(UNREADABLE);
export function abortError(): Error { const e = new Error("Abgebrochen"); e.name = "AbortError"; return e; }
export function throwIfAborted(s?: AbortSignal) { if (s?.aborted) throw abortError(); }

const tick = () => new Promise<void>(r => setTimeout(r, 0));
/** Gives the event loop a turn when the last turn is older than `ms`, so a UI stays responsive while a file is parsed. */
export class Slicer {
  private last = performance.now();
  constructor(private ms = 10) {}
  async maybe(signal?: AbortSignal) {
    if (performance.now() - this.last >= this.ms) { await tick(); this.last = performance.now(); }
    throwIfAborted(signal);
  }
}

/** The progress contract: the first call once `firstAt` units exist, then at most every 50 ms; done() always calls. */
export class Reporter<T> {
  private seen = false; private last = 0;
  constructor(public fns: ((x: T) => void)[], private firstAt: number) {}
  tick(x: T, units: number) {
    if (!this.fns.length) return;
    const now = performance.now();
    if (!this.seen) { if (units < this.firstAt) return; this.seen = true; }
    else if (now - this.last < 50) return;
    this.last = now;
    for (const f of this.fns) f(x);
  }
  done(x: T) { for (const f of this.fns) f(x); }
}

/** Reads of at most 8 MiB each (the bridge caps one request at 16 MiB), joined. */
export async function readRange(src: Bytes, off: number, len: number): Promise<Uint8Array> {
  const STEP = 8 << 20;
  if (len <= STEP) return src.read(off, len);
  const out = new Uint8Array(len);
  for (let p = 0; p < len;) { const b = await src.read(off + p, Math.min(STEP, len - p)); if (!b.length) break; out.set(b, p); p += b.length; }
  return out;
}

/** The whole file in `step` byte reads. */
export async function* chunksOf(src: Bytes, step = 1 << 20): AsyncGenerator<Uint8Array> {
  for (let p = 0; p < src.size;) { const b = await src.read(p, Math.min(step, src.size - p)); if (!b.length) return; p += b.length; yield b; }
}

/** UTF-8 unless the start is not valid UTF-8, then windows-1252. A cut inside a character at the end of the probe is no error. */
export function pickEncoding(head: Uint8Array): "utf-8" | "windows-1252" {
  try { new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true }); return "utf-8"; } catch { return "windows-1252"; }
}

/* ---------- XML ---------- */
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, g: string) => {
    if (g.charCodeAt(0) === 35) {
      const cp = g.charCodeAt(1) === 120 ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return ""; }
    }
    return ENT[g];
  });
}
/** Excel writes control characters as _x000D_; "_x005F_" is an escaped underscore. */
export function decodeEsc(s: string): string {
  return s.indexOf("_x") < 0 ? s : s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}
/** One attribute of a tag's attribute string, entity-decoded. `name` is the full name (w:val) or a plain one (r). */
export function attr(a: string, name: string): string | undefined {
  const k = name.length + 1;
  for (let i = a.indexOf(name + "="); i >= 0; i = a.indexOf(name + "=", i + k)) {
    const p = i === 0 ? 32 : a.charCodeAt(i - 1);
    if (p > 32) continue;
    const q = a.charCodeAt(i + k);
    if (q !== 34 && q !== 39) continue;
    const e = a.indexOf(q === 34 ? '"' : "'", i + k + 1);
    if (e < 0) return undefined;
    return decodeEntities(a.slice(i + k + 1, e));
  }
  return undefined;
}

export interface XmlHandler {
  /** `attrs` is the raw text after the name. A self closing tag calls open and then close. */
  open(name: string, attrs: string, self: boolean): void;
  close(name: string): void;
  /** Raw text between tags (entities not decoded). Delivered whole: a text node never straddles two calls. */
  text(t: string): void;
}
/** A forgiving, allocation-light scanner fed with string pieces. `local` drops the namespace prefix of element names. */
export class XmlScanner {
  private buf = "";
  constructor(private h: XmlHandler, private local = false) {}
  feed(chunk: string) {
    const s = this.buf ? this.buf + chunk : chunk;
    this.buf = "";
    const n = s.length, h = this.h;
    let i = 0;
    while (i < n) {
      const lt = s.indexOf("<", i);
      if (lt < 0) { this.buf = s.slice(i); return; }
      if (lt > i) { h.text(s.slice(i, lt)); i = lt; } // complete: a '<' ends it, even when the tag itself is cut
      if (lt + 1 >= n) { this.buf = s.slice(lt); return; }
      const c = s.charCodeAt(lt + 1);
      if (c === 33) { // <! comment, CDATA, doctype
        let e: number;
        if (s.startsWith("<![CDATA[", lt)) {
          e = s.indexOf("]]>", lt + 9);
          if (e < 0) { this.buf = s.slice(lt); return; }
          h.text(s.slice(lt + 9, e).replace(/&/g, "&amp;"));
          i = e + 3; continue;
        }
        e = s.startsWith("<!--", lt) ? s.indexOf("-->", lt + 4) : s.indexOf(">", lt);
        if (e < 0) { this.buf = s.slice(lt); return; }
        i = e + (s.charCodeAt(e) === 45 ? 3 : 1); continue;
      }
      if (c === 63) { // <? declaration
        const e = s.indexOf("?>", lt);
        if (e < 0) { this.buf = s.slice(lt); return; }
        i = e + 2; continue;
      }
      const gt = s.indexOf(">", lt + 1);
      if (gt < 0) { this.buf = s.slice(lt); return; }
      if (c === 47) {
        let nm = s.slice(lt + 2, gt);
        if (nm.charCodeAt(nm.length - 1) <= 32) nm = nm.trimEnd();
        h.close(this.local ? localName(nm) : nm);
      } else {
        let j = lt + 1;
        for (; j < gt; j++) { const cc = s.charCodeAt(j); if (cc <= 32 || cc === 47) break; }
        let nm = s.slice(lt + 1, j);
        if (this.local) nm = localName(nm);
        const self = s.charCodeAt(gt - 1) === 47;
        h.open(nm, j < gt ? s.slice(j, self ? gt - 1 : gt) : "", self);
        if (self) h.close(nm);
      }
      i = gt + 1;
    }
  }
}
function localName(n: string): string { const k = n.indexOf(":"); return k < 0 ? n : n.slice(k + 1); }

/** Runs a handler over a small XML text at once. */
export function scanAll(text: string, h: XmlHandler, local = false) { new XmlScanner(h, local).feed(text); }

/** Decoded text pieces of a byte stream, in order. */
export async function* textPieces(s: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const rd = s.getReader(), dec = new TextDecoder();
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await rd.read();
      if (done) break;
      const t = dec.decode(value, { stream: true });
      if (t) yield t;
    }
    const t = dec.decode();
    if (t) yield t;
  } finally { try { await rd.cancel(); } catch { /* already closed */ } }
}
