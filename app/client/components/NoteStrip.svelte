<script lang="ts">
  // The notes that lead to a photo, a file, an album or another note, as small papers in a row.
  import type { DocSummary } from "../../shared/types";
  import DocCard from "./DocCard.svelte";
  let { notes, title = "In Notizen" }: { notes: DocSummary[]; title?: string } = $props();
</script>
{#if notes.length}
  <section aria-label={title}>
    <h2>{title}</h2>
    <div class="strip">{#each notes as d (d.id)}<div class="c"><DocCard doc={d} /></div>{/each}</div>
  </section>
{/if}
<style>
  h2 { font-size: 20px; padding: 6px 0 10px; }
  .strip { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 6px; }
  .c { flex: none; width: 124px; }
</style>
