// How long Monet is in front of someone, for their own day (docs/activity.md). It counts while the page is visible and
// was used in the last two minutes, or while something plays; a page left open on a second screen counts nothing.
export const IDLE = 120_000, EVERY = 60_000;

/** The counting alone, on a clock the caller names: `tick` at any time, `take` empties it. */
export function meter(start: number) {
  let at = start, used = start, sum = 0;
  return {
    touch(t: number) { used = t; },
    tick(t: number, visible: boolean, playing: boolean) {
      const till = playing ? t : Math.min(t, used + IDLE);
      // a computer that slept makes one huge step: nobody was there
      if (visible && t - at <= 2 * EVERY && till > at) sum += till - at;
      at = t;
    },
    take() { const s = Math.round(sum); sum = 0; return s; },
  };
}

export function installUsage(playing: () => boolean): () => void {
  const m = meter(Date.now()), touch = () => m.touch(Date.now());
  let shown = !document.hidden;
  const send = (last = false) => {
    m.tick(Date.now(), shown, playing());
    const ms = m.take();
    if (ms >= 1000) fetch("/api/activity/time", { method: "POST", credentials: "same-origin", keepalive: last, headers: { "content-type": "application/json" }, body: JSON.stringify({ ms }) }).catch(() => {}); // offline: this minute is lost
  };
  const flip = () => { send(document.hidden); shown = !document.hidden; if (shown) touch(); };
  const inputs = ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"] as const;
  for (const e of inputs) addEventListener(e, touch, { passive: true, capture: true });
  document.addEventListener("visibilitychange", flip);
  const timer = setInterval(() => send(), EVERY);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", flip); for (const e of inputs) removeEventListener(e, touch, { capture: true }); send(true); };
}
