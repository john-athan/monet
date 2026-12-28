<script lang="ts">
  // Dinge: what the image model recognised across the library, most common first. A tile opens the search for it.
  import type { ThingOut } from "../../shared/types";
  import { api } from "../lib/api";
  import { num } from "../lib/format";
  import PageHead from "../components/PageHead.svelte";
  import PeopleTabs from "../components/PeopleTabs.svelte";
  import Cover from "../components/Cover.svelte";
  import Empty from "../components/Empty.svelte";
  import Loading from "../components/Loading.svelte";
  let things = $state<ThingOut[] | null>(null), error = $state("");
  $effect(() => { api<ThingOut[]>("/api/things").then(r => (things = r)).catch(e => (error = e.message)); });
</script>
<PeopleTabs />
<PageHead title="Dinge" room="--seerosen" sub={things ? things.length ? `${num(things.length)} erkannt` : "" : ""} />
{#if error}<p class="m" role="alert">{error}</p>{:else if !things}<Loading />{:else if !things.length}<Empty icon="dinge" title="Noch keine Dinge erkannt" text="Sobald die Fotos analysiert sind, findest du hier, was auf ihnen zu sehen ist." />
{:else}<div class="covers">{#each things as t (t.label)}<Cover href="/suche?q={encodeURIComponent(t.label)}" name={t.label} n={t.count} cover={t.item} files={t.docs} doc={t.doc ?? null} />{/each}</div>{/if}
<style>
  .m { padding: 14px; color: var(--muted); }
</style>
