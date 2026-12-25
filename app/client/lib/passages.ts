// A transcript as text to read: its segments put together into paragraphs. Pure, so tests run it (tests/client-passages.test.ts).
import type { Transcript } from "../../shared/types";
export type Segment = Transcript["segments"][number];

/** A paragraph ends where the speaker pauses, or at the end of a sentence once it is long enough to rest the eye. */
export function passages(segs: Segment[], pause = 1800, long = 420): Segment[][] {
  const out: Segment[][] = [];
  let len = 0;
  for (const s of segs) {
    const p = out.at(-1), last = p?.at(-1);
    if (!p || !last || s.s - last.e >= pause || (len >= long && /[.!?…]["“”»]?$/.test(last.t.trim()))) { out.push([s]); len = s.t.length; }
    else { p.push(s); len += s.t.length + 1; }
  }
  return out;
}
/** The segment spoken at `ms`: the last one that has begun, -1 before the first. */
export function spokenAt(segs: Segment[], ms: number): number {
  let lo = 0, hi = segs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (segs[m].s <= ms) lo = m + 1; else hi = m; }
  return lo - 1;
}
