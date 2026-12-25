// The line of a recording: its loudness over time as strokes of a brush. Pure, so tests run it (tests/client-wave.test.ts).

/** `peaks` as `n` values, each between the loudest and the middle of its part: a short word is not lost on a narrow card,
 *  and the pauses still show. */
export function fit(peaks: number[], n: number): number[] {
  if (!peaks.length || n < 1) return [];
  return Array.from({ length: n }, (_, k) => {
    const a = Math.floor(k * peaks.length / n), b = Math.max(a + 1, Math.floor((k + 1) * peaks.length / n));
    const p = peaks.slice(a, b);
    return Math.round((Math.max(...p) + p.reduce((s, x) => s + x, 0) / p.length) / 2);
  });
}
/** One upright stroke per value around the middle of a box of peaks.length by 100. `lean`: how far a stroke tilts, in
 *  widths of its own column (Monet's hand); 0 is a ruler. Silence is a dot, a value below 0 nothing. */
export function strokes(peaks: number[], lean = 0): string {
  return peaks.map((p, k) => {
    if (p < 0) return "";
    const h = Math.max(.5, Math.min(99, p) * .46), x = k + .5, d = lean * (.6 + .4 * Math.sin(k * 2.4)) * h / 46;
    return `M${+(x - d).toFixed(2)} ${+(50 + h).toFixed(1)}L${+(x + d).toFixed(2)} ${+(50 - h).toFixed(1)}`;
  }).join("");
}
/** Loudness of a moment (samples from -1 to 1) on the scale of the stored line, 0 to 99: from the hum of a room (-54 dB) to a loud voice (-10 dB). */
export function loudness(samples: Float32Array): number {
  let s = 0;
  for (const x of samples) s += x * x;
  const db = 10 * Math.log10(s / (samples.length || 1) + 1e-12);
  return Math.round(99 * Math.min(1, Math.max(0, (db + 54) / 44)));
}
