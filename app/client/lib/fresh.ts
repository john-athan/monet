// Has the library changed behind this page's back? The phone's backup, the Mac and other browsers all add to it.
// /api/pulse answers with a mark that differs after every change; this turns the marks into two calls.

/** `changed` on every new mark, `settled` once the mark then stays the same: a backup of a hundred photos paints them in
 *  as they arrive, but the costly lists are asked for only once, at its end. */
export function freshness(on: { changed: () => void; settled: () => void }) {
  let last: string | null = null, moving = false;
  return {
    see(mark: string) {
      if (last === null) { last = mark; return; }
      if (mark !== last) { last = mark; moving = true; on.changed(); }
      else if (moving) { moving = false; on.settled(); }
    },
    /** another library, another person: the next mark is a first one */
    forget() { last = null; moving = false; },
  };
}
