// The body Outlook keeps as compressed RTF: unpacked (MS-OXRTFCP), and the HTML that was wrapped into it taken out
// again (MS-OXRTFEX). RTF that never was HTML gives its plain text.
import { codepage, decodeBytes } from "./charset";

const DICT = "{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx";
const MAX = 64 << 20;

export function unpackRtf(b: Uint8Array): Uint8Array | null {
  if (b.length < 16) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), raw = dv.getUint32(4, true), magic = dv.getUint32(8, true);
  if (magic === 0x414c454d) return b.subarray(16, 16 + raw); // "MELA": stored
  if (magic !== 0x75465a4c || raw > MAX) return null; // "LZFu"
  const out = new Uint8Array(raw), dict = new Uint8Array(4096);
  for (let i = 0; i < DICT.length; i++) dict[i] = DICT.charCodeAt(i);
  let w = DICT.length, o = 0, p = 16;
  const put = (c: number) => { if (o < raw) out[o++] = c; dict[w] = c; w = (w + 1) & 4095; };
  while (p < b.length && o < raw) {
    const flags = b[p++];
    for (let k = 0; k < 8 && p < b.length && o < raw; k++) {
      if (!(flags & (1 << k))) { put(b[p++]); continue; }
      const ref = (b[p] << 8) | (b[p + 1] ?? 0); p += 2;
      const off = ref >> 4;
      if (off === w) return out.subarray(0, o); // the end mark
      for (let i = 0, n = (ref & 15) + 2; i < n; i++) put(dict[(off + i) & 4095]);
    }
  }
  return out.subarray(0, o);
}

const CHARSET: Record<number, number> = { 0: 1252, 77: 10000, 128: 932, 129: 949, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250 };
const SKIP = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "pntext", "listtable", "listoverridetable", "themedata", "datastore", "generator"]);
const CHAR: Record<string, string> = { tab: "\t", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", bullet: "•", endash: String.fromCharCode(0x2013), emdash: String.fromCharCode(0x2014), zwj: "\u200d", zwnj: "\u200c" };

interface State { skip: boolean; tag: boolean; htmlrtf: boolean; uc: number; font: number; fonts: boolean }

export function readRtf(bytes: Uint8Array): { html: string | null; text: string | null } {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  if (!s.startsWith("{\\rtf")) return { html: null, text: null };
  const isHtml = /\\fromhtml1?\b/.test(s.slice(0, 4096));
  const out: string[] = [], fonts = new Map<number, number>(), stack: State[] = [];
  let st: State = { skip: false, tag: false, htmlrtf: false, uc: 1, font: -1, fonts: false }, ansi = 1252, hex: number[] = [], drop = 0, star = false, first = false;
  const live = () => !st.skip && (st.tag || !(isHtml && st.htmlrtf));
  /** Bytes written as \'hh, several of them one character in the Asian code pages, are decoded together. */
  const flush = () => { if (hex.length) { out.push(decodeBytes(Uint8Array.from(hex), codepage(fonts.get(st.font) ?? ansi))); hex = []; } };
  const emit = (t: string) => { flush(); if (live()) out.push(t); };
  const re = /\\'([0-9a-fA-F]{2})|\\([a-zA-Z]+)(-?\d+)? ?|\\([\s\S])|([{}])|([\r\n]+)|([^\\{}\r\n]+)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m[1] !== undefined) { if (drop > 0) drop--; else if (live()) hex.push(parseInt(m[1], 16)); continue; }
    if (m[2] !== undefined) {
      const w = m[2], n = m[3] === undefined ? null : Number(m[3]);
      if (w !== "u") flush();
      if (first && star && w !== "htmltag") st.skip = true;
      if (first && SKIP.has(w)) { st.skip = true; st.fonts = w === "fonttbl"; }
      first = false; star = false;
      if (w === "bin") { re.lastIndex += Math.max(0, n ?? 0); continue; }
      if (w === "htmltag") st.tag = true;
      else if (w === "htmlrtf") st.htmlrtf = n !== 0;
      else if (w === "ansicpg") ansi = n || 1252;
      else if (w === "uc") st.uc = n ?? 1;
      else if (w === "f" && n !== null) st.font = n;
      else if (w === "fcharset" && st.fonts && n !== null) { if (CHARSET[n]) fonts.set(st.font, CHARSET[n]); }
      else if (w === "u" && n !== null) { emit(String.fromCharCode(n & 0xffff)); drop = st.uc; continue; }
      else if (w === "par" || w === "line" || w === "row") emit("\n");
      else if (w === "cell") emit("\t");
      else if (CHAR[w]) emit(CHAR[w]);
      drop = 0;
      continue;
    }
    if (m[4] !== undefined) {
      if (m[4] === "*") { star = true; continue; }
      if (drop > 0) { drop--; continue; }
      if ("\\{}".includes(m[4])) emit(m[4]);
      else if (m[4] === "~") emit(isHtml ? "&nbsp;" : "\u00a0");
      else if (m[4] === "_") emit("-");
      else if (m[4] === "\n" || m[4] === "\r") emit("\n");
      continue;
    }
    if (m[5] !== undefined) {
      flush(); drop = 0;
      if (m[5] === "{") { stack.push(st); st = { ...st }; first = true; star = false; }
      else { st = stack.pop() ?? st; first = false; }
      continue;
    }
    if (m[6] !== undefined) continue; // a line break in the RTF itself means nothing
    let t = m[7];
    first = false;
    if (drop > 0) { const k = Math.min(drop, t.length); t = t.slice(k); drop -= k; }
    if (t) emit(/[\x80-\xff]/.test(t) ? decodeBytes(Uint8Array.from(t, c => c.charCodeAt(0)), codepage(ansi)) : t);
  }
  flush();
  const r = out.join("");
  return isHtml ? { html: r, text: null } : { html: null, text: r.trim() ? r : null };
}
