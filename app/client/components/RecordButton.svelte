<script lang="ts">
  // Starts a recording (lib/recorder.svelte.ts), the same everywhere on the audio page. On the desktop a button of the header; on the phone the
  // sun, floating over the list within reach of the thumb. It is gone while something is recorded: then the bar has the sun.
  import { app, inMacApp, viewing } from "../lib/state.svelte";
  import { canRecord, recorder, startRecording } from "../lib/recorder.svelte";
  import { RECORDINGS } from "../lib/nav";
  import Icon from "./Icon.svelte";
  import Sun from "./Sun.svelte";
  let { quiet = false }: { /** in an empty page, beside the import */ quiet?: boolean } = $props();
  // what you say goes into your own library, so there is no button in another one
  const shown = $derived(canRecord() && viewing() == null);
  // A window of the Mac app from before it knew the microphone. It opens any other origin in the browser, and plain http is
  // one; the server leads it back to https.
  const outside = $derived(!canRecord() && inMacApp && viewing() == null);
</script>
{#if shown && (app.wide || quiet)}
  <button type="button" class="primary" disabled={recorder.on || recorder.starting} onclick={startRecording}><Icon name="mikro" size={19} sw={1.9} />Aufnehmen</button>
{:else if shown && !recorder.on}
  <button type="button" class="round" aria-label="Aufnehmen" title="Aufnehmen" disabled={recorder.starting} onclick={startRecording}><Sun icon={28} /></button>
{:else if outside && (app.wide || quiet)}
  <a class="secondary" href="http://{location.host}{RECORDINGS}"><Icon name="extern" size={18} />Im Browser aufnehmen</a>
{/if}
<style>
  .round { position: fixed; z-index: 19; left: 50%; bottom: calc(var(--tabs-h) + 14px + var(--player-h, 0px) + var(--progress-h, 0px)); width: 72px; height: 72px; margin-left: -36px; padding: 7px; border: 0; border-radius: 50%; background: var(--surface); box-shadow: 0 0 0 1px var(--soft-edge), var(--shadow); touch-action: manipulation; transition: scale .18s var(--ease); }
  .round:active { scale: .94; }
  .round:disabled { opacity: .6; }
</style>
