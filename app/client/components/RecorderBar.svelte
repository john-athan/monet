<script lang="ts">
  // What is being recorded, in the place of the player and on every page: the sun that breathes with the voice, the time, the
  // line as it is written, and the three things to do with it.
  import { app } from "../lib/state.svelte";
  import { duration } from "../lib/format";
  import { discardRecording, recorder, stopRecording, togglePause } from "../lib/recorder.svelte";
  import Dock from "./Dock.svelte";
  import Icon from "./Icon.svelte";
  import Sun from "./Sun.svelte";
  import Wave from "./Wave.svelte";
  let { bare = false }: { bare?: boolean } = $props();
  let ending = $state(false);
  async function end(how: () => Promise<void>) { if (ending) return; ending = true; try { await how(); } finally { ending = false; } }
  const pause = $derived(recorder.paused ? "Weiter aufnehmen" : "Pause");
</script>
{#if recorder.on}
  <Dock label="Aufnahme" {bare}><div class="rb" class:wide={app.wide}>
    <span class="s" class:rest={recorder.paused}><Sun icon={22} level={recorder.paused ? 0 : recorder.levels.at(-1) ?? 0} /></span>
    <div class="tm"><b class="tnum" role="timer" aria-label="Dauer">{duration(Math.floor(recorder.ms / 1000) * 1000)}</b><span role="status">{recorder.paused ? "Pausiert" : "Aufnahme läuft"}</span></div>
    <div class="w"><Wave peaks={recorder.levels} live /></div>
    <div class="keys">
      <button type="button" class="key quiet" aria-label="Verwerfen" title="Verwerfen" disabled={ending} onclick={() => end(discardRecording)}><Icon name="papierkorb" size={19} /></button>
      <button type="button" class="key" aria-label={pause} title={pause} disabled={ending} onclick={togglePause}><Icon name={recorder.paused ? "mikro" : "pause"} size={21} /></button>
      {#if app.wide}<button type="button" class="primary" disabled={ending} onclick={() => end(stopRecording)}><Icon name="check" size={18} sw={2.2} />Fertig</button>
      {:else}<button type="button" class="key main" aria-label="Fertig" title="Fertig" disabled={ending} onclick={() => end(stopRecording)}><Icon name="check" size={22} sw={2.2} /></button>{/if}
    </div>
  </div></Dock>
{/if}
<style>
  .rb { height: 100%; display: grid; grid-template-columns: 48px minmax(0, 1fr) auto; grid-template-areas: "s t k" "s w k"; grid-template-rows: auto minmax(0, 1fr); align-items: center; gap: 0 12px; padding-right: 4px; }
  .s { grid-area: s; width: 44px; height: 44px; margin-left: 4px; transition: opacity .2s; } .rest { opacity: .5; }
  .tm { grid-area: t; display: flex; align-items: baseline; gap: 8px; min-width: 0; white-space: nowrap; }
  .tm b { font: 400 21px/1.2 var(--font-display); letter-spacing: 0; }
  .tm span { font-size: 12.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; }
  .w { grid-area: w; height: 30px; }
  .keys { grid-area: k; display: flex; align-items: center; gap: 2px; }
  .key.main { margin-left: 4px; }
  .wide { grid-template-columns: 52px 116px minmax(0, 1fr) auto; grid-template-areas: "s t w k"; grid-template-rows: 1fr; gap: 14px; }
  .wide .tm { flex-direction: column; gap: 0; } .wide .tm b { font-size: 24px; line-height: 1.05; }
  .wide .w { height: 40px; }
  .wide .keys { gap: 6px; } .wide .primary { margin-left: 4px; }
</style>
