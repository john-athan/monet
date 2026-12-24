<script lang="ts">
  import type { ItemSummary, PlaceOut } from "../../shared/types";
  import { api } from "../lib/api";
  import { byChip } from "../lib/results.svelte";
  import { count } from "../lib/format";
  import PageHead from "../components/PageHead.svelte";
  import Grid from "../components/Grid.svelte";
  import Loading from "../components/Loading.svelte";
  let { id }: { id: number } = $props();
  let items = $state<ItemSummary[] | null>(null), place = $state<PlaceOut | null>(null), error = $state("");
  $effect(() => {
    const my = id; items = null; place = null; error = "";
    api<PlaceOut[]>("/api/places").then(r => { if (my === id) place = r.find(p => p.id === my) ?? null; }).catch(() => {});
    byChip({ kind: "place", label: "Ort", value: String(my) }).then(r => { if (my === id) items = r; }).catch(e => { if (my === id) error = e.message; });
  });
  import Mentioned from "../components/Mentioned.svelte";
</script>
<PageHead back="/orte" parent="Alle Orte" title={place?.name ?? "Ort"} room="--garten" sub={items ? count(items.length, "Foto", "Fotos") : ""} />
<Mentioned kind="place" {id} name={place?.name ?? ""} />
<div class="p">
  {#if error}<p class="m" role="alert">{error}</p>{:else if !items}<Loading />{:else if !items.length}<p class="m">Hier ist noch kein Foto.</p>{:else}<Grid {items} />{/if}
</div>
<style>
  .p { display: flex; flex-direction: column; gap: 12px; } .m { padding: 14px; color: var(--muted); }
</style>
