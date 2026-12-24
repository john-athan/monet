<script lang="ts">
  // The floating ink bar while photos are picked.
  import { sel, selectEnd, viewing, foreign } from "../lib/state.svelte";
  import { deleteItems, download, share } from "../lib/actions.svelte";
  import { num } from "../lib/format";
  import { noteOf } from "../lib/notes.svelte";
  import Icon from "./Icon.svelte";
  import AlbumSheet from "./AlbumSheet.svelte";
  import { stroke } from "../lib/motion";
  let album = $state(false);
  const ids = $derived([...sel.ids]);
  const canEdit = $derived(viewing() == null && !ids.some(id => foreign.has(id)));
  $effect(() => { if (!sel.on) album = false; });
</script>
{#if sel.on}
  <div data-photo-selection role="toolbar" aria-label="Auswahl" inert={album} in:stroke out:stroke={{ duration: 200 }}>
    <span class="n tnum" aria-live="polite">{num(ids.length)} ausgewählt</span>
    <button type="button" aria-label="Teilen" title="Teilen" disabled={!ids.length} onclick={() => share(ids)}><Icon name="teilen" size={20} sw={1.9} /></button>
    <!-- in another person's library only what does not change it -->
    {#if canEdit}<button type="button" aria-label="Zum Album" title="Zum Album" disabled={!ids.length} onclick={() => (album = true)}><Icon name="album" size={20} sw={1.9} /></button>
      <button type="button" aria-label="Neue Notiz mit diesen Fotos" title="Neue Notiz mit diesen Fotos" disabled={!ids.length} onclick={() => { const p = ids; selectEnd(); noteOf(p); }}><Icon name="notiz" size={20} sw={1.9} /></button>{/if}
    <button type="button" aria-label="Herunterladen" title="Herunterladen" disabled={!ids.length} onclick={() => download(ids)}><Icon name="laden" size={20} sw={1.9} /></button>
    {#if canEdit}<button type="button" aria-label="Löschen" title="Löschen" disabled={!ids.length} onclick={() => deleteItems(ids)}><Icon name="papierkorb" size={20} sw={1.9} /></button>{/if}
    <button type="button" class="x" aria-label="Auswahl beenden" title="Auswahl beenden" onclick={selectEnd}><Icon name="x" size={16} sw={2.2} /></button>
  </div>
{/if}
{#if canEdit && sel.on}<AlbumSheet bind:open={album} {ids} />{/if}
<style>
  [role=toolbar] { position: fixed; z-index: 25; left: 50%; bottom: calc(28px + var(--player-h, 0px)); transform: translateX(-50%); display: flex; align-items: center; gap: 4px; padding: 6px 6px 6px 20px; border-radius: 28px; background: var(--ink); color: var(--on-ink); box-shadow: var(--shadow); white-space: nowrap; max-width: calc(100vw - 16px); overflow-x: auto; }
  .n { font-weight: 700; padding-right: 10px; }
  button { flex: none; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 22px; background: transparent; color: var(--on-ink); display: grid; place-items: center; }
  button:hover:not(:disabled) { background: rgb(255 255 255 / .12); }
  button:disabled { opacity: .45; }
  @media (min-width: 900px) { [role=toolbar] { left: calc(50% + var(--rail) / 2); } }
  @media (max-width: 899px) {
    [role=toolbar] { bottom: max(8px, env(safe-area-inset-bottom)); padding-left: 14px; }
  }
  @media (max-width: 475px) {
    [role=toolbar] { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); grid-template-rows: 36px 44px; gap: 0; width: min(94vw, 350px); padding: 5px 10px 8px; border-radius: var(--radius); }
    .n { grid-column: 1 / 5; padding-left: 8px; font-size: 14px; }
    button { justify-self: center; }
    button.x { grid-row: 1; grid-column: 5; height: 36px; }
  }
</style>
