<script lang="ts">
  // The line of a recording: its loudness over time, painted in strokes (lib/wave.ts). Fills its parent. The part that was
  // played (`at`, 0 to 1) stands in full colour, the rest is a wash. With `onseek` it is a slider: click, drag, arrow keys.
  // `live`: the last moments of a recording that runs, the newest on the right.
  import { theme } from "../lib/state.svelte";
  import { fit, strokes } from "../lib/wave";
  import { duration } from "../lib/format";
  let { peaks, at = 1, step = 5, live = false, ms = 0, onseek }: { peaks: number[]; at?: number; /** px from stroke to stroke */ step?: number; live?: boolean; ms?: number; onseek?: (at: number) => void } = $props();
  let width = $state(0);
  const n = $derived(Math.max(1, Math.floor(width / step)));
  const line = $derived(!width ? [] : live ? [...Array(Math.max(0, n - peaks.length)).fill(0), ...peaks.slice(-n)] : peaks.length ? fit(peaks, Math.min(n, peaks.length)) : Array(n).fill(0));
  // Monet's hand leans; Ernst and Magritte draw it upright
  const lean = $derived(theme() === "monet" ? .34 : 0);
  // every third stroke in a second colour, the way water is painted
  const one = $derived(strokes(line, lean)), two = $derived(strokes(line.map((p, k) => k % 3 === 1 ? p : -1), lean));
</script>
<span class="wave" class:live bind:clientWidth={width}>
  {#if line.length}
    {#snippet drawing()}<path d={one} /><path class="two" d={two} />{/snippet}
    <svg viewBox="0 0 {line.length} 100" preserveAspectRatio="none" aria-hidden="true" class:wash={at < 1}>{@render drawing()}</svg>
    {#if at > 0 && at < 1}<svg viewBox="0 0 {line.length} 100" preserveAspectRatio="none" aria-hidden="true" style="clip-path:inset(0 {(1 - at) * 100}% 0 0)">{@render drawing()}</svg>{/if}
  {/if}
  {#if onseek}<input type="range" min="0" max={Math.max(1, Math.round(ms / 1000))} step="1" value={at * ms / 1000} aria-label="Position" aria-valuetext="{duration(at * ms)} von {duration(ms)}" oninput={e => onseek(Number(e.currentTarget.value) * 1000 / Math.max(1, ms))} />{/if}
</span>
<style>
  .wave { position: relative; display: block; width: 100%; height: 100%; min-width: 0; overflow: hidden; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  path { fill: none; stroke: color-mix(in srgb, var(--room, var(--teich)) 82%, var(--ink)); stroke-width: 3; stroke-linecap: round; vector-effect: non-scaling-stroke; }
  .two { stroke: color-mix(in srgb, var(--room, var(--teich)) 60%, var(--seerosen)); }
  .wash { opacity: .34; }
  .live { mask-image: linear-gradient(90deg, transparent, #000 34%); }
  /* Ernst: cut in wood. Magritte: ruled with a fine pen, in one colour. */
  :global(:root[data-theme=ernst]) path { stroke-linecap: butt; stroke-width: 2.6; }
  :global(:root[data-theme=ernst]) .two { stroke: color-mix(in srgb, var(--room, var(--teich)) 55%, var(--sun)); }
  :global(:root[data-theme=magritte]) path { stroke-width: 1.8; }
  :global(:root[data-theme=magritte]) .two { stroke: transparent; }
  input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
  .wave:has(input:focus-visible) { outline: 2px solid var(--water); outline-offset: 3px; border-radius: 4px; }
</style>
