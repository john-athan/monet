<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import Link from "./Link.svelte";
  let { title, sub = "", room, back, parent, children }: {
    title: string; sub?: string; room: string; back?: string; parent?: string; children?: Snippet;
  } = $props();
</script>
<header>
  {#if back}<Link href={back} class="back"><Icon name="back" size={17} sw={2} />{parent}</Link>{/if}
  <div class="in">
    <div class="name">
      <h1>{title}<span aria-hidden="true" class="dab stroke" style="background:var({room})"></span></h1>
      {#if sub}<p class="tnum">{sub}</p>{/if}
    </div>
    {@render children?.()}
  </div>
</header>

<style>
  header { padding: 18px 16px 14px; }
  header:has(:global(.back)) { padding-top: 6px; }
  header :global(.back) { display: inline-flex; gap: 4px; align-items: center; margin: 0 0 6px -4px; min-height: 40px; font-size: 14px; font-weight: 560; color: var(--muted); }
  header :global(.back:hover) { color: var(--water); }
  .in { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .name { max-width: 100%; }
  h1 { width: fit-content; position: relative; font-size: clamp(32px, 8.8vw, 42px); max-width: 100%; text-wrap: balance; min-height: 42px; display: flex; align-items: center; }
  .stroke { width: min(80%, 94px); height: .16em; bottom: -.06em; left: 0; transform: rotate(-2.2deg); opacity: .84; }
  p { margin-top: 10px; font-size: 14px; color: var(--muted); text-wrap: pretty; overflow-wrap: anywhere; }
  @media (max-width: 360px) { h1 { font-size: 28px; } .in { column-gap: 6px; } }
  @media (min-width: 900px) { header { padding: 29px 0 25px; } header:has(:global(.back)) { padding-top: 15px; } h1 { font-size: clamp(40px, 3.6vw, 54px); } p { font-size: 15px; margin-top: 13px; } }
</style>
