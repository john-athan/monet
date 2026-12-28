<script lang="ts">
  // On the phone Personen and Dinge share one tab of the bar: this strip leads from one to the other.
  import { SECTIONS } from "../lib/nav";
  import { app, local } from "../lib/state.svelte";
  import Tabs from "./Tabs.svelte";
</script>
{#if !app.wide}<Tabs label="Personen und Dinge" tabs={[SECTIONS[1], SECTIONS[2]].map(s => ({ path: s.path, label: s.label, room: s.room, on: local() === s.path }))} />{/if}
