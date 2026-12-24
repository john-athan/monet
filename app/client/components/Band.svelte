<script lang="ts">
  // The Pinselband, a working scrubber. Phone: thin and vertical at the right edge, newest at the top.
  // Desktop: a horizontal panorama under the header with year labels and a window at the current position.
  import { band } from "../lib/stores.svelte";
  import { fillMonths, dabs, forest, clouds, ticks, stepMonth } from "../lib/band";
  import { theme } from "../lib/state.svelte";
  import { technique } from "../lib/theme";
  import { monthShort, count } from "../lib/format";
  let { vertical }: { vertical: boolean } = $props();
  // a month of files only has no photo colours: it is painted in the colour of the page
  const filled = $derived(fillMonths(band.months.map(m => m.colors.length ? m : { ...m, colors: [band.paint] }), vertical));
  // the months in the style's band technique (shared/styles.ts): dabs, a forest wall of trunks, clouds in a day sky
  const kind = $derived(technique(theme()).band);
  const paint = $derived(kind === "dabs" ? dabs(filled, vertical) : []);
  const trunks = $derived(kind === "forest" ? forest(filled, vertical) : []);
  let width = $state(0);
  const sky = $derived(kind === "clouds" ? clouds(filled, vertical, width) : []);
  const labels = $derived(ticks(filled, width));
  const N = $derived(filled.length);
  const current = $derived(filled.findIndex(m => m.ym === band.current));
  const at = $derived(current >= 0 ? current : vertical ? 0 : Math.max(N - 1, 0));
  let drag = $state<number | null>(null);
  let hover = $state<number | null>(null);
  const idx = $derived(Math.min(drag ?? at, Math.max(0, N - 1)));
  const pos = $derived(N ? ((idx + 0.5) / N) * 100 : 0);
  const month = $derived(filled[idx]);
  const preview = $derived(drag === null && hover !== null && filled[hover] || month);
  const unit = $derived<[string, string]>(band.key ? band.unit : ["Eintrag", "Einträge"]);
  let el: HTMLElement | undefined = $state();
  let lastJump = 0, lastMonth = -1;

  function indexAt(e: PointerEvent) {
    const r = el!.getBoundingClientRect(), f = vertical ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    return Math.min(N - 1, Math.max(0, Math.floor(f * N)));
  }
  function down(e: PointerEvent) { if (!N || !e.isPrimary || e.button !== 0) return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); hover = null; lastMonth = -1; drag = indexAt(e); jump(true); }
  function move(e: PointerEvent) {
    if (!N || !e.isPrimary) return;
    if (drag === null) { if (e.pointerType === "mouse" && !vertical) hover = indexAt(e); return; }
    drag = indexAt(e); jump(false);
  }
  function up() { if (drag === null) return; jump(true); drag = null; }
  function jump(force: boolean) {
    const now = performance.now();
    if (drag === null || drag === lastMonth || !filled[drag] || (!force && now - lastJump < 90)) return;
    lastJump = now; lastMonth = drag;
    band.jump?.(filled[drag].ym);
  }
  function key(e: KeyboardEvent) {
    const d = e.key === (vertical ? "ArrowDown" : "ArrowRight") ? 1 : e.key === (vertical ? "ArrowUp" : "ArrowLeft") ? -1 : 0;
    if (!N || (!d && e.key !== "Home" && e.key !== "End")) return;
    e.preventDefault();
    hover = null;
    const next = e.key === "Home" ? 0 : e.key === "End" ? N - 1 : stepMonth(filled, idx, d < 0 ? -1 : 1);
    band.jump?.(filled[next].ym); band.current = filled[next].ym;
  }
</script>

{#snippet painting()}
  {#if kind === "forest"}
    <svg class="forest" viewBox={vertical ? `0 0 40 ${N * 10}` : `0 0 ${N * 10} 40`} preserveAspectRatio="none" aria-hidden="true">
      {#each trunks as t (t.key)}<path d={t.d} fill={t.fill} /><path d={t.scratch} class="scratch" />{/each}
    </svg>
  {:else if kind === "clouds"}
    {#each sky as c (c.key)}<span class="cloud" style={c.style}></span>{/each}
  {:else}
    {#each paint as d (d.key)}<span class="dab" style={d.style}></span>{/each}
  {/if}
{/snippet}

{#if vertical}
  <div class="v" class:dragging={drag !== null} style="--pos:{pos}%">
    <div class="paint" bind:this={el} role="slider" tabindex="0" aria-orientation="vertical" aria-label="Pinselband: die ganze Bibliothek, oben {filled[0] ? monthShort(filled[0].ym) : ''}, unten {filled.at(-1) ? monthShort(filled.at(-1)!.ym) : ''}" aria-valuemin={0} aria-valuemax={Math.max(0, N - 1)} aria-valuenow={idx} aria-valuetext={month ? monthShort(month.ym) : ""} onkeydown={key}
      onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}>
      <div class="picture">{@render painting()}</div>
    </div>
    {#if month}
      <div class="mark" aria-hidden="true">
        <span class="bubble tnum">{monthShort(month.ym)}</span><span class="sun" data-sun></span>
      </div>
    {/if}
  </div>
{:else}
  <section class="h" aria-label="Pinselband, die ganze Bibliothek">
    {#if preview}
      <div class="date tnum" aria-hidden="true">
        <b>{monthShort(preview.ym)}</b>
        <span>{count(preview.n, ...unit)}</span>
      </div>
    {/if}
    <div class="track" bind:this={el} bind:clientWidth={width} role="slider" tabindex="0" aria-label="Pinselband von {filled[0] ? monthShort(filled[0].ym) : ''} bis {filled.at(-1) ? monthShort(filled.at(-1)!.ym) : ''}" aria-valuemin={0} aria-valuemax={Math.max(0, N - 1)} aria-valuenow={idx} aria-valuetext={month ? monthShort(month.ym) + ', ' + count(month.n, ...unit) : ""} onkeydown={key}
      onpointerdown={down} onpointermove={move} onpointerleave={() => hover = null} onpointerup={up} onpointercancel={up}>
      <div class="strip">
        <div class="picture">{@render painting()}</div>
        {#if hover !== null}<span class="aim" style="left:{(hover + .5) / N * 100}%"></span>{/if}
      {#if N}
        <span class="win" aria-hidden="true" style="left:clamp(3px, {pos}%, calc(100% - 3px))"><span class="dot" data-sun></span></span>
      {/if}
      </div>
      <div class="years tnum" aria-hidden="true">
        {#each labels as tick}
          <span class:active={month?.ym.startsWith(tick.label)} style="left:{tick.x}px">{tick.label.length === 4 ? tick.label : monthShort(tick.label).split(" ")[0]}</span>
        {/each}
      </div>
    </div>
  </section>
{/if}

<style>
  .v { position: fixed; z-index: 8; right: max(6px, env(safe-area-inset-right)); top: clamp(124px, 34dvh, 290px); bottom: calc(var(--tabs-h) + 32px + var(--player-h, 0px)); width: 10px; pointer-events: none; }
  .paint { position: absolute; inset: 0; pointer-events: auto; touch-action: none; cursor: ns-resize; }
  .paint::before { content: ""; position: absolute; inset: -10px -6px -10px -9px; }
  .mark { position: absolute; right: -2px; top: var(--pos); transform: translateY(-50%); display: flex; align-items: center; gap: 8px; pointer-events: none; }
  .bubble { white-space: nowrap; padding: 5px 11px; border-radius: var(--pill); background: var(--ink); color: var(--on-ink); font-size: 13px; font-weight: 600; opacity: 0; transition: opacity .16s; }
  .dragging .bubble,.v:focus-within .paint:focus-visible + .mark .bubble { opacity: 1; }
  .sun { width: 14px; height: 14px; border-radius: 50%; background: var(--sun); box-shadow: 0 0 0 2.5px var(--ground); }
  .h { display: flex; gap: 20px; align-items: center; padding: 4px 0 12px; }
  .date { display: flex; flex-direction: column; flex: 0 0 106px; border-right: 1px solid var(--hairline); line-height: 1.4; }
  .date b { font-size: 14px; font-weight: 650; }
  .date span { font-size: 12px; color: var(--muted); }
  .track { flex: 1; min-width: 0; touch-action: none; cursor: ew-resize; user-select: none; }
  .strip { position: relative; height: 28px; }
  .picture { position: absolute; inset: 0; overflow: hidden; border-radius: var(--photo); pointer-events: none; }
  :global(:root[data-theme=monet]) .picture { background: linear-gradient(transparent 45%, var(--soft-edge) 45% 51%, transparent 51%); }
  :global(:root[data-theme=monet]) .v .picture { background: linear-gradient(90deg, transparent 38%, var(--soft-edge) 38% 58%, transparent 58%); }
  :global(:root[data-theme=ernst]) .picture { background: linear-gradient(transparent 93%, var(--hairline) 93%); }
  .picture .dab { border-radius: 14% 21% 33% 21%; clip-path: polygon(1% 20%,23% 6%,49% 7%,87% 1%,100% 12%,91% 18%,99% 25%,94% 60%,100% 74%,77% 76%,93% 85%,62% 89%,45% 99%,6% 91%,11% 83%,0 76%,5% 61%); box-shadow: inset 0 1px 0 #fff2, inset 0 -1.5px 0 #0001; }
  .strip .dab { translate: -50% -10%; }
  .v .dab { translate: -2px -50%; }
  .win,.aim { position: absolute; top: -3px; bottom: -3px; width: 2px; transform: translateX(-50%); background: var(--ink); box-shadow: 0 0 0 1.5px var(--ground); pointer-events: none; }
  .aim { width: 1px; opacity: .7; }
  .dot { position: absolute; left: 50%; transform: translateX(-50%); top: -3px; width: 11px; height: 11px; border-radius: 50%; background: var(--sun); box-shadow: 0 0 0 2px var(--ground), 0 1px 5px var(--hairline); }
  .forest { position: absolute; inset: 0; width: 100%; height: 100%; }
  .scratch { fill: none; stroke: var(--scratch); stroke-width: 1; stroke-opacity: .55; vector-effect: non-scaling-stroke; }
  .cloud { position: absolute; border-radius: 50% 50% 40% 40% / 70% 70% 30% 30%; background: linear-gradient(var(--cloud) 62%, var(--tint)); transform: translate(-50%, -38%); }
  .cloud::before, .cloud::after { content: ""; position: absolute; border-radius: 50%; background: var(--cloud); }
  .cloud::before { width: 55%; height: 120%; left: 14%; top: -55%; }
  .cloud::after { width: 42%; height: 95%; left: 46%; top: -35%; }
  .v .cloud { transform: translateY(-50%); }
  :global(:root[data-theme=magritte]) .strip { background: var(--sky-band); }
  :global(:root[data-theme=magritte]) .paint { background: var(--sky-band-v); }
  :global(:root[data-theme=ernst]) .dot { background: var(--ground) !important; }
  .years { position: relative; height: 20px; color: var(--muted); font-size: 11px; }
  .years span { position: absolute; transform: translateX(-50%); bottom: 0; }
  .years span.active { font-weight: 700; color: var(--ink); }
  @media (max-height: 600px) {
    .strip { height: 18px; }
    .h { padding-bottom: 5px; }
  }
  @media (max-height: 420px) { .v { top: 38px; bottom: calc(var(--tabs-h) + 15px + var(--player-h, 0px)); } }
</style>
