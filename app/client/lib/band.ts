// The Pinselband: every month as a few dabs in the colours of its photos. The dabs are placed by the same
// deterministic pseudo random function as in the design canvas, so a given library always paints the same picture.
export interface BandMonth { ym: string; n: number; colors: string[] }
export interface Dab { style: string; key: number }

const rnd = (i: number) => { const x = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return x - Math.floor(x); };
const index = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5)) - 1;
const yearMonth = (i: number) => String(Math.floor(i / 12)).padStart(4, "0") + "-" + String((i % 12) + 1).padStart(2, "0");

/** The months from the oldest to the newest with no gap: an empty month is a gap in the picture. Newest first when `desc`. */
export function fillMonths(months: BandMonth[], desc = false): BandMonth[] {
  const by = new Map<number, BandMonth>();
  let lo = Infinity, hi = -1;
  for (const month of months) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month.ym)) continue;
    const i = index(month.ym);
    by.set(i, month);
    lo = Math.min(lo, i); hi = Math.max(hi, i);
  }
  const out: BandMonth[] = [];
  for (let i = lo; i <= hi; i++) out.push(by.get(i) ?? { ym: yearMonth(i), n: 0, colors: [] });
  return desc ? out.reverse() : out;
}

/** vertical: the phone's thin band, newest at the top. horizontal: the desktop panorama, oldest at the left. */
export function dabs(filled: BandMonth[], vertical: boolean): Dab[] {
  const N = filled.length, out: Dab[] = [];
  filled.forEach((mo, t) => {
    if (!mo.n || !mo.colors.length) return;
    const [y, m] = mo.ym.split("-").map(Number), i = y * 12 + m;
    // a month drawn wide (a young library, few months) gets as many dabs as its width holds, so the band always
    // reads as painted; a long library keeps 3 to 4 per month as in the design
    const base = vertical ? 3 : 3 + Math.floor(rnd(i + 3) * 2), fill = Math.round((vertical ? 145 : 352) / N);
    const sparse = mo.n < 8, count = sparse ? Math.max(1, Math.round(fill / 2.4)) : Math.max(base, fill);
    for (let k = 0; k < count; k++) {
      const a = rnd(i * 7 + k), b = rnd(i * 13 + k), c = rnd(i * 17 + k);
      // spread the dabs over the month's own stretch, with a little overlap into the neighbours
      const bleed = Math.min(.09, N / 250);
      const along = (t + (k + a) / count * (1 + bleed * 2) - bleed) / N * 100;
      const col = mo.colors[k % mo.colors.length], op = sparse ? 0.46 : vertical ? 0.92 : 0.82;
      const style = vertical
        ? `top:${along.toFixed(2)}%;left:${(b * 5).toFixed(1)}px;width:${(7 + c * 4).toFixed(1)}px;height:${(2 + a * 1.4).toFixed(1)}px;background:${col};opacity:${op};transform:rotate(${((c - 0.5) * 12).toFixed(1)}deg)`
        : `left:${along.toFixed(2)}%;top:${(4 + b * 78).toFixed(1)}%;width:${(13 + c * 19).toFixed(1)}px;height:${(4.5 + a * 4.5).toFixed(1)}px;background:${col};opacity:${op};transform:rotate(${((c - 0.5) * 10).toFixed(1)}deg)`;
      out.push({ style, key: t * 1000 + k });
    }
  });
  return out;
}

/** Year labels along the horizontal band: how many months each year spans. */
export function years(filled: BandMonth[]): { y: string; n: number }[] {
  const out: { y: string; n: number }[] = [];
  for (const m of filled) { const y = m.ym.slice(0, 4); if (out.at(-1)?.y === y) out.at(-1)!.n++; else out.push({ y, n: 1 }); }
  return out;
}

/* ---------- the band in the other styles ---------- */
const ratio = (filled: BandMonth[]) => { const max = filled.reduce((best, m) => Math.max(best, m.n), 1); return (n: number) => Math.log(n + 1) / Math.log(max + 1); };

export interface Trunk { d: string; fill: string; scratch: string; key: number }
/** Ernst: every month a trunk of his forest wall, as tall as the month is full; an empty month is a clearing.
 *  Drawn in a viewBox of 10 units per month along the band and 40 across it (the base at 40): horizontal
 *  `0 0 N*10 40`, vertical `0 0 40 N*10` with the base at the right edge. Trunk colour: the month's colour pressed
 *  into the dark of the wood (`--wood`), so the photos still tint the forest. */
export function forest(filled: BandMonth[], vertical: boolean): Trunk[] {
  const N = filled.length, of = ratio(filled), out: Trunk[] = [];
  const P = (a: number, c: number) => vertical ? `${c.toFixed(1)},${a.toFixed(1)}` : `${a.toFixed(1)},${c.toFixed(1)}`;
  filled.forEach((mo, t) => {
    if (!mo.n || !mo.colors.length) return;
    const [y, m] = mo.ym.split("-").map(Number), i = y * 12 + m;
    const h = 9 + 29 * of(mo.n), a0 = t * 10 - 0.15 - rnd(i + 1) * 0.3, w = 10.5 + rnd(i + 2) * .5, top = 40 - h;
    // the crown torn, not cut: teeth along the top
    const teeth = Math.max(4, Math.ceil(168 / N)), pts = [P(a0, 41)];
    for (let k = 0; k <= teeth; k++) pts.push(P(a0 + (w * k) / teeth, top + (k % 2 ? -1.2 - rnd(i * 5 + k) * 2.2 : 0.6 + rnd(i * 7 + k) * 1.6) + Math.max(0, 1 - N / 54) * rnd(i * 3 + Math.floor(k / 3)) * 6));
    pts.push(P(a0 + w, 41));
    // Wide months need more bark texture. Keep one silhouette per month and vary the scratches within it.
    let scratch = "";
    const lines = Math.max(2, Math.ceil((vertical ? 110 : 232) / N));
    for (let k = 0; k < lines; k++) {
      const a = a0 + .3 + rnd(i * 11 + k) * (w - .6);
      const c0 = top + 5 + rnd(i * 13 + k) * (h - 5) * .63;
      scratch += `M${P(a, c0)}L${P(a + (rnd(i * 17 + k) - .5) * Math.min(.9, N / 25), 40 - rnd(i + k) * 4)}`;
    }
    out.push({ d: "M" + pts.join("L") + "Z", fill: `color-mix(in oklab, ${mo.colors[0]} 38%, var(--wood))`, scratch, key: t });
  });
  return out;
}

export interface Cloud { style: string; key: number }
/** Magritte: every month a still cumulus in a day sky, as big as the month is full, its shaded underside tinted
 *  with the month's colour. Positioned like the dabs, in percent along the band. */
export function clouds(filled: BandMonth[], vertical: boolean, width = 900): Cloud[] {
  const N = filled.length, of = ratio(filled), out: Cloud[] = [];
  filled.forEach((mo, t) => {
    if (!mo.n || !mo.colors.length) return;
    const [y, m] = mo.ym.split("-").map(Number), i = y * 12 + m, r = of(mo.n);
    const along = ((t + 0.5) / N) * 100, tint = `color-mix(in oklab, ${mo.colors[0]} 45%, var(--cloud-shade))`;
    const scale = Math.min(1.7, Math.max(.39, width / N / 16));
    const level = Math.sin(i * .49) * 16 + Math.cos(i * .14) * 11;
    const spread = Math.max(0, 1 - scale);
    const style = vertical
      ? `top:${along.toFixed(2)}%;left:${(1 + rnd(i) * 2).toFixed(1)}px;width:${(5 + r * 5).toFixed(1)}px;height:${(3 + r * 2).toFixed(1)}px;--tint:${tint}`
      : `left:${along.toFixed(2)}%;top:${(48 + level * spread + rnd(i) * 31 - 8).toFixed(1)}%;width:${((11 + r * 22) * scale).toFixed(1)}px;height:${((4 + r * 7) * Math.min(1.1, Math.sqrt(scale))).toFixed(1)}px;--tint:${tint}`;
    out.push({ style, key: t });
  });
  return out;
}

/** Centers on the strip, keeping enough space for both end labels and for partial years.
 * Short histories show months, long ones skip labels without changing the scrubber scale. */
export function ticks(months: BandMonth[], width: number) {
  if (!months.length || width <= 0) return [];
  const short = months.length <= 12;
  const labels = short ? months.map(m => ({ y: m.ym, n: 1 })) : years(months);
  const step = Math.max(1, Math.ceil(labels.length * 52 / width));
  const result: { label: string; x: number }[] = [];
  let start = 0, last = -Infinity;
  labels.forEach(({ y, n }, i) => {
    const center = (start + n / 2) * width / months.length;
    const x = Math.max(18, Math.min(center, width - 18));
    start += n;
    const end = i === labels.length - 1;
    if (i && !end && (i % step || x < last + 42 || x > width - 60)) return;
    if (end && x < last + 42) result.pop();
    result.push({ label: y, x });
    last = x;
  });
  return result;
}

/** Arrow keys always make progress across months without photos or files. */
export function stepMonth(months: BandMonth[], at: number, direction: -1 | 1) {
  for (let i = at + direction; i >= 0 && i < months.length; i += direction) {
    if (months[i].n > 0) return i;
  }
  return at;
}
