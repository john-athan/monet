<script lang="ts">
  // What a recording looks like from outside, on a card or among the photos of a day: its line, and what is said in it.
  import type { DocSummary } from "../../shared/types";
  import Wave from "./Wave.svelte";
  let { doc }: { doc: Pick<DocSummary, "rec"> } = $props();
  const r = $derived(doc.rec!);
</script>
<span class="rf">
  <span class="ln" class:alone={r.heard !== "wait" && !r.words}><Wave peaks={r.peaks} step={4.5} /></span>
  {#if r.words}<span class="tx">{r.words}</span>{:else if r.heard === "wait"}<span class="tx soon">Text folgt</span>{/if}
</span>
<style>
  .rf { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 6cqw; padding: 10cqw 9cqw 0; overflow: hidden; text-align: left; color: var(--ink); background: color-mix(in oklab, var(--room) 13%, var(--surface)); }
  .ln { flex: none; height: 34%; } .alone { height: 74%; }
  .tx { min-height: 0; font-family: var(--font-display); font-style: var(--slant); font-size: clamp(9px, 9cqw, 17px); line-height: 1.3; overflow: hidden; overflow-wrap: anywhere; -webkit-mask: linear-gradient(#000 62%, transparent); mask: linear-gradient(#000 62%, transparent); }
  .soon { color: var(--muted); -webkit-mask: none; mask: none; }
</style>
