<script lang="ts">
  // The earlier contents of a file or a note, to download or to bring back (docs/files.md, "Versions").
  import { untrack } from "svelte";
  import type { DocVersion, DocVersions } from "../../shared/types";
  import { api, post } from "../lib/api";
  import { toast } from "../lib/state.svelte";
  import { bytes, clock, shortDate } from "../lib/format";
  import Icon from "./Icon.svelte";
  let { id, count, mine, onrestored }: { id: number; /** how many there are: a new one loads the list again */ count: number; mine: boolean; onrestored: () => unknown } = $props();
  let vers = $state<DocVersion[] | null>(null), restoring = $state(0);
  $effect(() => {
    if (!count) { vers = null; return; }
    const my = id, n = count;
    untrack(() => { api<DocVersions>(`/api/docs/${my}/versions`).then(r => { if (my === id && n === count) vers = r.versions; }).catch(() => {}); });
  });
  async function restore(v: DocVersion) {
    if (!mine || restoring) return;
    restoring = v.id;
    try { await post(`/api/docs/${id}/versions/${v.id}/restore`); toast("Diese Version ist wieder die aktuelle."); await onrestored(); }
    catch (e: any) { toast(e.message); }
    finally { restoring = 0; }
  }
</script>
{#if vers}
  <h2 class="vh">Versionen</h2>
  <ol class="vers tnum">
    {#each vers as v (v.id)}
      <li>
        <span class="vd">{shortDate(v.savedAt)}, {clock(v.savedAt)}<span class="vs">{` · ${bytes(v.bytes)}${v.current ? " · aktuell" : ""}`}</span></span>
        {#if !v.current}
          <a class="vb" href="/media/doc/{id}/v/{v.id}" download aria-label="Diese Version herunterladen" title="Herunterladen"><Icon name="herunterladen" size={17} /></a>
          {#if mine}<button type="button" class="vb" aria-label="Diese Version wiederherstellen" title="Wiederherstellen" disabled={!!restoring} onclick={() => restore(v)}>{#if restoring === v.id}…{:else}<Icon name="rueckgaengig" size={17} />{/if}</button>{/if}
        {/if}
      </li>
    {/each}
  </ol>
{/if}
<style>
  .vh { margin: 14px 0 6px; font-size: 13.5px; font-weight: 650; }
  .vers { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 13.5px; max-height: 40vh; overflow: auto; }
  .vers li { display: flex; align-items: center; gap: 6px; min-height: 36px; }
  .vd { flex: 1; min-width: 0; } .vs { color: var(--muted); }
  .vb { flex: none; width: 36px; height: 32px; padding: 0; border: 0; border-radius: 16px; background: var(--surface-2); color: var(--ink); display: inline-grid; place-items: center; }
  .vb:hover { background: var(--surface-3); } .vb:disabled { opacity: .5; }
</style>
