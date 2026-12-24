<script lang="ts">
  // Momente (docs/together.md): the trips and the big days, newest first, each with four of its photos and its count.
  import type { MomentSummary } from "../../shared/types";
  import { lists, loadLists } from "../lib/stores.svelte";
  import { count } from "../lib/format";
  import PageHead from "../components/PageHead.svelte";
  import Pic from "../components/Pic.svelte";
  import Link from "../components/Link.svelte";
  import Empty from "../components/Empty.svelte";
  import Loading from "../components/Loading.svelte";
  const list = $derived(lists.loaded ? lists.moments : null);
  const years = $derived.by(() => {
    const out: { y: string; ms: MomentSummary[] }[] = [];
    for (const m of list ?? []) { const y = m.start.slice(0, 4), last = out.at(-1); if (last?.y === y) last.ms.push(m); else out.push({ y, ms: [m] }); }
    return out;
  });
  const what = (m: MomentSummary) => [count(m.count, "Foto", "Fotos"), m.docs ? count(m.docs, "Datei", "Dateien") : ""].filter(Boolean).join(", ");
</script>
<PageHead title="Momente" back="/" parent="Fotos" room="--teich" sub={list ? count(list.length, "Moment", "Momente") : ""} />
{#if lists.momentError}<p class="m" role="alert">{lists.momentError} <button type="button" class="secondary" onclick={loadLists}>Erneut versuchen</button></p>
{:else if !list}<Loading />
{:else if !list.length}<Empty title="Noch keine Momente" text="Sobald du genug Fotos von einer Reise oder einem besonderen Tag hast, gruppiert Monet sie hier." icon="kalender" />
{:else}
  {#each years as g (g.y)}
    <section aria-label={g.y}>
      <h2 class="tnum">{g.y}</h2>
      <div class="grid">
        {#each g.ms as m (m.key)}
          <Link href="/moment/{m.key}" class="mo" aria-label="{m.title}, {m.subtitle}, {what(m)}">
            <span class="pics" data-n={m.cover.length}>
              {#each m.cover.slice(0, 4) as id, k (id)}
                <span class="p"><Pic {id} w={4} h={3} sizes={k ? "(min-width: 900px) 160px, 38vw" : "(min-width: 900px) 365px, 65vw"} /></span>
              {/each}
            </span>
            <span class="t">{m.title}</span>
            <span class="s tnum">{m.subtitle} · {what(m)}</span>
          </Link>
        {/each}
      </div>
    </section>
  {/each}
{/if}
<style>
  .m { padding: 18px 14px; color: var(--muted); max-width: 560px; }
  h2 { display: flex; gap: 18px; align-items: center; font-size: 26px; padding: 18px 16px 12px; }
  h2::after { content: ""; height: 1px; background: var(--hairline); flex: 1; }
  section + section { margin-top: 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 26px 20px; padding: 0 16px; }
  .grid :global(.mo) { display: flex; flex-direction: column; gap: 4px; min-width: 0; border-radius: var(--photo); }
  .pics { display: grid; grid-template-columns: 3fr 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 3px; aspect-ratio: 16 / 10; margin-bottom: 8px; border-radius: var(--control); overflow: hidden; background: var(--surface-2); box-shadow: var(--lift); }
  .p { display: block; min-height: 0; min-width: 0; overflow: hidden; }
  .p:first-child { grid-row: span 2; }
  .p:nth-child(2), [data-n="3"] .p:last-child { grid-column: span 2; }
  [data-n="2"] .p:last-child { grid-row: span 2; }
  [data-n="1"] .p { grid-column: span 3; }
  .p :global(img) { transition: transform .48s var(--ease); }
  @media (hover: hover) { .grid :global(.mo:hover img) { transform: scale(1.045); } }
  .t { font-family: var(--font-display); font-style: var(--slant); letter-spacing: var(--tracking); font-size: 25px; line-height: 1.15; overflow-wrap: anywhere; }
  .s { font-size: 13px; color: var(--muted); }
  @media (min-width: 900px) { h2, .grid, .m { padding-inline: 0; } }
</style>
