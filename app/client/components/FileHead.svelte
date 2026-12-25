<script lang="ts">
  import type { Snippet } from "svelte";
  import { app } from "../lib/state.svelte";
  import FilePills from "./FilePills.svelte";
  import PageHead from "./PageHead.svelte";
  import Icon from "./Icon.svelte";
  let { title, room, sub, q = $bindable(""), filter = false, what = title, tabs, children }: {
    title: string; room: string; sub: string; q?: string; filter?: boolean; /** what the search field searches */ what?: string; tabs?: Snippet; children?: Snippet;
  } = $props();
</script>
{#snippet search()}
  <label>
    <Icon name="suche" size={18} />
    <input type="search" bind:value={q} placeholder="{what} durchsuchen" aria-label="{what} durchsuchen" />
  </label>
{/snippet}
<FilePills />
<PageHead {title} {room} {sub}>
  <div class="actions">
    {#if app.wide && (filter || q)}{@render search()}{/if}
    {@render children?.()}
  </div>
</PageHead>
{#if tabs}<div class="tabs">{@render tabs()}</div>{/if}
{#if !app.wide && (filter || q)}<div class="filter">{@render search()}</div>{/if}
<style>
  .actions { margin-left: auto; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .filter { padding: 2px 16px 10px; }
  .tabs { margin: -6px 0 12px; } .tabs + .filter { padding-top: 0; }
  @media (min-width: 900px) { .tabs { margin: -12px 0 22px; } }
  label { display: flex; align-items: center; gap: 8px; padding: 0 14px; min-height: 44px; background: var(--surface); color: var(--muted); border-radius: var(--control); box-shadow: inset 0 0 0 1px var(--hairline); }
  input { flex: 1; min-width: 0; height: 42px; background: none; border: 0; outline: none; padding: 0; font-size: 16px; color: var(--ink); }
  label:focus-within { box-shadow: inset 0 0 0 1.5px var(--water), 0 0 0 3px var(--tint); }
  @media (min-width: 900px) { label { min-height: 42px; width: clamp(226px, 22vw, 320px); border-radius: var(--pill); } input { font-size: 14px; } }
  @media (max-width: 380px) { .actions { gap: 4px; } }
</style>
