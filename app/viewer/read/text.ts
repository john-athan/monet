// Plain text into lines, 1 MiB at a time. UTF-8, or windows-1252 when the start is not valid UTF-8.
import type { Bytes, TextDoc } from "../types";
import { Reporter, Slicer, chunksOf, pickEncoding, throwIfAborted } from "./util";

const MAX_LINES = 2_000_000, MAX_BYTES = 200 * 1024 * 1024;
const EOL = /\r\n|\n|\r/;

export async function openText(src: Bytes, onProgress?: (t: TextDoc) => void, signal?: AbortSignal): Promise<TextDoc> {
  const doc: TextDoc = { lines: [], done: false };
  const rep = new Reporter<TextDoc>(onProgress ? [onProgress] : [], 60), slicer = new Slicer(10);
  let dec: TextDecoder | null = null, carry = "", read = 0, first = true;
  const push = (parts: string[]): boolean => {
    for (const p of parts) {
      if (doc.lines.length >= MAX_LINES) { doc.truncated = true; return false; }
      doc.lines.push(p);
    }
    return true;
  };
  for await (const chunk of chunksOf(src, 1 << 20)) {
    throwIfAborted(signal);
    let bytes = chunk;
    if (first) {
      first = false;
      dec = new TextDecoder(pickEncoding(bytes.subarray(0, 65536)));
      if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
    }
    read += chunk.length;
    let s = carry + dec!.decode(bytes, { stream: true }), hold = "";
    if (s.endsWith("\r")) { s = s.slice(0, -1); hold = "\r"; } // the \n of a \r\n may open the next piece
    const parts = s.split(EOL);
    carry = parts.pop()! + hold;
    if (!push(parts)) { carry = ""; break; }
    if (read >= MAX_BYTES) { doc.truncated = true; carry = ""; break; }
    rep.tick(doc, doc.lines.length);
    await slicer.maybe(signal);
  }
  if (carry || dec) {
    const parts = (carry + (dec ? dec.decode() : "")).split(EOL);
    if (parts[parts.length - 1] === "") parts.pop();
    push(parts);
  }
  doc.done = true;
  rep.done(doc);
  return doc;
}
