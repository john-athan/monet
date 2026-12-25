// Recordings (docs/recordings.md): audio somebody spoke into Monet, not a file they had. What a browser's recorder writes is
// a stream (a fragmented MP4 or a WebM: no length, no index), so a copy that can be sought is made beside the original,
// and the loudness over time is measured for the line its card draws. Knows ffmpeg and files, no database.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { cutWords } from "../shared/note";
import { FORMATS, sniffAudio, type DocType } from "./docsniff";
import { berlinOffsetMin, run } from "./util";

/** Nothing longer is transcribed (server/together.ts). */
export const SPEECH_MAX_MS = 3 * 3600_000;
/** How many strokes the line of a recording has (client/components/Wave.svelte draws them). */
export const PEAKS = 96;
const RATE = 4000; // samples a second are plenty to see where somebody speaks

const ascii = (h: Uint8Array, a: number, n: number) => String.fromCharCode(...h.subarray(a, a + n));
/** The type of an upload its client calls a recording. An MP4 or a WebM is taken as sound here, which the general rules
 *  would take for a video; whatever is neither is no recording (null). */
export function recordingType(head: Uint8Array, name: string | null): DocType | null {
  const known = sniffAudio(head, name);
  if (known) return known;
  const mk = (format: string): DocType => ({ format, kind: "audio", mime: FORMATS[format].mime });
  if (ascii(head, 4, 4) === "ftyp") return mk("m4a");
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return mk("weba");
  return null;
}

/** "Aufnahme, 14:30 Uhr": what a recording is called until its words are known, and for good when nobody speaks. */
export function untitled(at: number): string {
  return `Aufnahme, ${new Date(at + berlinOffsetMin(at) * 60000).toISOString().slice(11, 16)} Uhr`;
}
/** The title its words give it: the first sentence, cut to a line. "" without words. */
export function spokenTitle(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return cutWords((/^.{12,}?[.!?](?=\s|$)/.exec(t)?.[0] ?? t).replace(/[.,;:]+$/, ""));
}
/** What follows the title when the title is the beginning of the text, so a card does not say the same thing twice. */
export function afterTitle(text: string, title: string): string {
  const head = title.replace(/…$/, "");
  return text.startsWith(head) ? text.slice(head.length).replace(/^[\s.,;:!?]+/, "") : text;
}

/** An MP4 written as a stream has `moof` boxes and no length in front. Reads only the headers of the top boxes. */
export function isFragmented(path: string): boolean {
  const fd = openSync(path, "r"), size = statSync(path).size, h = new Uint8Array(16), v = new DataView(h.buffer);
  try {
    for (let off = 0, k = 0; off + 8 <= size && k < 64; k++) {
      if (readSync(fd, h, 0, 16, off) < 8) return false;
      if (ascii(h, 4, 4) === "moof") return true;
      const n = v.getUint32(0), len = n === 1 ? Number(v.getBigUint64(8)) : n;
      if (len < 8) return false;
      off += len;
    }
    return false;
  } finally { closeSync(fd); }
}
/** Writes the copy that plays, seeks and is transcribed: an M4A with its index in front. AAC is only repacked. */
export async function writePlayable(from: string, to: string, codec: string) {
  await run(["ffmpeg", "-v", "error", "-y", "-i", from, "-map", "0:a:0", ...(codec === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "96k"]), "-movflags", "+faststart", "-f", "mp4", to], 600_000);
}

/** Loudness in PEAKS equal parts, 0 to 99, the loudest part 99. The samples are summed as they come: three hours of them
 *  would not fit into the server's memory. Silence is a row of zeros. */
export async function peaksOf(path: string, durationMs: number): Promise<number[]> {
  const p = Bun.spawn(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  const timer = setTimeout(() => p.kill("SIGKILL"), 600_000);
  const sum = new Float64Array(PEAKS), n = new Float64Array(PEAKS), per = Math.max(1, durationMs / 1000 * RATE / PEAKS);
  let at = 0, odd = -1;
  try {
    for await (const c of p.stdout as unknown as AsyncIterable<Uint8Array>) {
      let i = 0;
      const add = (lo: number, hi: number) => { const s = ((hi << 24) >> 16) | lo, k = Math.min(PEAKS - 1, Math.floor(at++ / per)); sum[k] += s * s; n[k]++; };
      if (odd >= 0 && c.length) { add(odd, c[0]); odd = -1; i = 1; } // a sample cut in two by the pipe
      for (; i + 1 < c.length; i += 2) add(c[i], c[i + 1]);
      if (i < c.length) odd = c[i];
    }
    if (await p.exited !== 0) throw new Error("ffmpeg could not read the samples");
  } finally { clearTimeout(timer); }
  const loud = Array.from(sum, (s, k) => n[k] ? Math.sqrt(s / n[k]) : 0), top = Math.max(...loud);
  // below about -60 dB there is only the noise of the microphone: drawn as silence instead of blown up
  return loud.map(x => top < 32 ? 0 : Math.round(99 * x / top));
}
