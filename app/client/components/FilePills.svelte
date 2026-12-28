<script lang="ts">
  import { app, local } from "../lib/state.svelte";
  import { FILES, fileOf } from "../lib/nav";
  import { homeOf } from "../lib/files.svelte";
  import Tabs from "./Tabs.svelte";
  const cur = $derived(fileOf(local()));
  // the notes have a tab of their own in the phone's bar
  const TABS = FILES.filter(f => f.key !== "notizen");
  const NAMES: Record<string, string> = { ablage: "Ordner", praesentationen: "Folien" };
</script>
{#if !app.wide && cur !== "notizen"}
  <Tabs label="Dateien" tabs={TABS.map(f => ({ path: homeOf(f), label: NAMES[f.key] ?? f.label, room: f.room, on: f.key === cur }))} />
{/if}
