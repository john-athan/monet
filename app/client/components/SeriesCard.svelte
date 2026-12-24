<script lang="ts">
  import type { SeriesOut } from "../../shared/types";
  import Link from "./Link.svelte";
  import Pic from "./Pic.svelte";
  import Icon from "./Icon.svelte";
  let { series }: { series: SeriesOut } = $props();
  // Keep the end years in view even for a long series.
  const strip = $derived(series.items.length <= 6 ? series.items : Array.from({ length: 6 }, (_, i) => series.items[Math.round(i * (series.items.length - 1) / 5)]));
</script>
<Link href="/serie/{series.key}" class="prints">
  <span class="sr">Serie</span>
  <span class="top">
    <span class="name">{series.title}</span><Icon name="chevron" size={16} />
  </span>
  <span class="sub">{series.subtitle}</span>
  <span class="strip" aria-hidden="true">
    {#each strip as it}
      <span class="frame"><span class="pic"><Pic id={it.id} w={4} h={5} sizes="72px" /></span><span class="tnum year">{it.year}</span></span>
    {/each}
  </span>
</Link>

<style>
  :global(a.prints) { min-width: 0; height: 100%; display: flex; flex-direction: column; padding: 14px 14px 10px; border-radius: var(--radius); background: var(--surface); box-shadow: inset 0 0 0 1px var(--hairline), var(--lift); }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
  .name,.sub { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .name { font: var(--slant) clamp(20px, 5vw, 23px)/1.16 var(--font-display); letter-spacing: var(--tracking); }
  .sub { font-size: 13px; color: var(--muted); margin: 2px 0 11px; }
  .top :global(svg) { flex: none; color: var(--muted); }
  .strip { display: flex; gap: 4px; flex: 1; }
  .frame { display: flex; flex-direction: column; gap: 5px; align-items: center; flex: 1; min-width: 0; }
  .pic { width: 100%; flex: 1; position: relative; min-height: clamp(52px, 13vw, 75px); overflow: hidden; border-radius: min(4px, var(--photo)); }
  .pic :global(img) { position: absolute; inset: 0; transition: transform .42s var(--ease); }
  .year { color: var(--muted); font-size: 11px; line-height: 1.24; }
  :global(a.prints:hover) .pic :global(img) { transform: scale(1.07); }
  @media (max-width: 899px) { :global(a.prints) { padding: 12px 12px 9px; } .pic { min-height: 49px; } .sub { margin: 1px 0 9px; font-size: 12px; } }
  @media (max-width: 359px) { .name { font-size: 16.5px; } .sub { font-size: 11px; } .year { font-size: 10px; } }
</style>
