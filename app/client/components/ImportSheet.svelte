<script lang="ts">
  import { addFiles, dest, up, uploadSignal } from "../lib/upload.svelte";
  import { app, viewing, member, genitive } from "../lib/state.svelte";
  import Sheet from "./Sheet.svelte";
  import Icon from "./Icon.svelte";
  let { open = $bindable(false) }: { open: boolean } = $props();
  let files: HTMLInputElement | undefined = $state(), dir: HTMLInputElement | undefined = $state();
  const supportsFolder = "webkitdirectory" in document.createElement("input");
  const guest = $derived(viewing() == null ? null : member(viewing()));
  let picker: AbortSignal | undefined, waiting = false, owner: number | null, folder: number | null;
  function take(e: Event) {
    waiting = false;
    const i = e.currentTarget as HTMLInputElement;
    if (!picker?.aborted) addFiles([...(i.files ?? [])], owner, folder);
    i.value = "";
  }
  function pick(input?: HTMLInputElement) {
    if (!input) return;
    picker = uploadSignal();
    owner = viewing(); folder = dest.into; waiting = true;
    // The browser can take time to enumerate a large folder before firing change.
    addEventListener("focus", () => { if (waiting) up.reading = true; }, { once: true, signal: picker });
    input.click(); open = false;
  }
  function drop() { waiting = false; up.reading = false; }
</script>
<input bind:this={files} type="file" multiple hidden onchange={take} oncancel={drop} />
<input bind:this={dir} type="file" multiple hidden onchange={take} oncancel={drop} {...{ webkitdirectory: "" } as any} />
<Sheet bind:open label="Importieren">
  <h2>Importieren</h2>
  {#if guest || dest.name}
    <p class="target">{guest ? genitive(guest.name) + " Mediathek" : "Meine Mediathek"}{dest.name ? " · " + dest.name : ""}</p>
  {/if}
  <p>Wähle Fotos, Videos und Dateien von diesem Gerät. Was schon da ist, wird übersprungen.</p>
  <button type="button" class="primary" onclick={() => pick(files)}><Icon name="cloud" size={21} />Dateien auswählen</button>
  {#if supportsFolder}
    <button type="button" class="secondary" onclick={() => pick(dir)}><Icon name="ordner" size={19} />Ganzen Ordner wählen</button>
  {/if}
  {#if app.wide}<p class="hint">Du kannst Dateien und Ordner auch direkt ins Fenster ziehen.</p>{/if}
</Sheet>
<style>
  h2 { font-size: 30px; }
  p { color: var(--muted); font-size: 15px; margin: 0 0 5px; text-wrap: pretty; }
  .target { font-size: 14px; color: var(--water); font-weight: 580; overflow-wrap: anywhere; }
  .hint { margin: 4px 0 0; font-size: 13px; }
  button { min-height: 48px; font-size: 15px; }
  .secondary { margin-top: -5px; }
</style>
