<script lang="ts">
  import { app, local } from "../lib/state.svelte";
  import { FILES, fileOf } from "../lib/nav";
  import { homeOf } from "../lib/files.svelte";
  import Tabs from "./Tabs.svelte";
  const cur = $derived(fileOf(local()));
  const NAMES: Record<string, string> = { ablage: "Ordner", praesentationen: "Folien" };
</script>
{#if !app.wide}
  <Tabs label="Dateien" tabs={FILES.map(f => ({ path: homeOf(f), label: NAMES[f.key] ?? f.label, room: f.room, on: f.key === cur }))} />
{/if}
