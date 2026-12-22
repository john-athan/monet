// Bytes into text for mails: charset names as mails write them, Windows code page numbers, and raw bytes as strings.
import { pickEncoding } from "./util";

const ALIAS: Record<string, string> = { "cp-850": "windows-1252", cp850: "windows-1252", "ansi_x3.4-1968": "windows-1252", "x-unknown": "", "unknown-8bit": "", default: "", "utf-7": "", utf8mb4: "utf-8", cp1252: "windows-1252", "iso-8859-8-i": "iso-8859-8" };
/** `charset` empty, unknown or wrong: UTF-8 when the bytes are valid UTF-8, else windows-1252. */
export function decodeBytes(b: Uint8Array, charset?: string | null): string {
  let c = (charset ?? "").trim().toLowerCase().replace(/^["']|["']$/g, "");
  c = ALIAS[c] ?? c;
  // "us-ascii" with a byte above 127 is a lie that is told often
  if (c && c !== "us-ascii" && c !== "ascii") try { return new TextDecoder(c).decode(b); } catch { /* a name nobody knows */ }
  return new TextDecoder(pickEncoding(b)).decode(b);
}

const CP: Record<number, string> = { 65001: "utf-8", 20127: "us-ascii", 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 1200: "utf-16le", 10000: "macintosh", 20866: "koi8-r", 21866: "koi8-u", 50220: "iso-2022-jp", 50221: "iso-2022-jp", 50222: "iso-2022-jp", 51932: "euc-jp", 51949: "euc-kr", 54936: "gb18030", 874: "windows-874" };
export function codepage(n: number | null | undefined): string {
  if (!n) return "";
  if (CP[n]) return CP[n];
  if (n >= 1250 && n <= 1258) return `windows-${n}`;
  if (n >= 28591 && n <= 28606) return `iso-8859-${n - 28590}`;
  return "";
}

/** One character per byte (0 to 255), so a mail can be cut with string functions without losing a byte. */
export function binary(b: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < b.length; i += 0x8000) out.push(String.fromCharCode(...b.subarray(i, i + 0x8000)));
  return out.join("");
}
export function unbinary(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}
