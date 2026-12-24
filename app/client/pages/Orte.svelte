<script lang="ts">
  import type { PlaceOut } from "../../shared/types";
  import { api } from "../lib/api";
  import { count } from "../lib/format";
  import PageHead from "../components/PageHead.svelte";
  import Cover from "../components/Cover.svelte";
  import Loading from "../components/Loading.svelte";
  import Karte from "../components/Karte.svelte";
  let places = $state<PlaceOut[] | null>(null), error = $state("");
  $effect(() => { api<PlaceOut[]>("/api/places").then(r => (places = r)).catch(e => (error = e.message)); });
</script>
<PageHead title="Orte" room="--garten" sub={places ? count(places.length, "Ort", "Orte") : ""} />
<div class="map"><Karte {places} /></div>
{#if error}<p class="m" role="alert">{error}</p>{:else if !places}<Loading />{:else if !places.length}<p class="m">Sobald Fotos einen Ort haben, erscheinen sie hier.</p>
{:else}<div class="covers">{#each places as p (p.id)}<Cover href="/orte/{p.id}" name={p.name} n={p.count} cover={p.item} sub={p.country} />{/each}</div>{/if}
<style>
  .map { height: clamp(264px, 42vh, 590px); margin: 4px 16px 20px; }
  .m { padding: 14px; color: var(--muted); }
  @media (min-width: 900px) { .map { height: clamp(310px, 46vh, 660px); margin: 0 0 29px; } }
</style>
