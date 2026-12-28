<script lang="ts">
  import type { AlbumDetail } from "../../shared/types";
  import { album } from "../lib/results.svelte";
  import { deleteAlbum } from "../lib/actions.svelte";
  import { loadLists } from "../lib/stores.svelte";
  import { toast, go, viewing } from "../lib/state.svelte";
  import { count } from "../lib/format";
  import Icon from "../components/Icon.svelte";
  import PageHead from "../components/PageHead.svelte";
  import Grid from "../components/Grid.svelte";
  import Empty from "../components/Empty.svelte";
  import Loading from "../components/Loading.svelte";
  import NoteStrip from "../components/NoteStrip.svelte";
  import Link from "../components/Link.svelte";
  let { id }: { id: number } = $props();
  let a = $state<AlbumDetail | null>(null), error = $state("");
  // deleting asks once more; the photos stay in the library, only the album goes
  let asking = $state(false), busy = $state(false);
  $effect(() => { const my = id; a = null; error = ""; asking = false; album(my).then(r => { if (my === id) a = r; }).catch(e => { if (my === id) error = e.message; }); });
  async function remove() {
    if (!a || busy || viewing() != null) return; busy = true;
    try { await deleteAlbum(a.id); await loadLists(); toast(`Album „${a.name}“ gelöscht. Die Fotos bleiben.`); go("/alben", true); }
    catch (e: any) { toast(e.message); } finally { busy = false; asking = false; }
  }
</script>
<PageHead back="/alben" parent="Alle Alben" title={a?.name ?? "Album"} room="--atelier" sub={a ? count(a.items.length, "Foto", "Fotos") : ""}>
  {#if a && viewing() == null}
    <div class="acts">
      <Link href="/geraete?sichern=album:{id}" class="secondary" title="Album zusätzlich auf einem Gerät behalten" aria-label="Album zusätzlich auf einem Gerät behalten"><Icon name="laptop" size={20} /></Link>
      {#if asking}<button type="button" class="secondary" onclick={() => (asking = false)}>Behalten</button><button type="button" class="primary danger" disabled={busy} onclick={remove}>Wirklich löschen</button>
      {:else}<button type="button" class="secondary ic" aria-label="Album löschen" title="Album löschen" onclick={() => (asking = true)}><Icon name="papierkorb" size={20} sw={1.9} /></button>{/if}
    </div>
  {/if}
</PageHead>
<div class="p">
  {#if a?.notes.length}<div class="nts"><NoteStrip notes={a.notes} /></div>{/if}
  {#if error}<p class="m" role="alert">{error}</p>{:else if !a}<Loading />{:else if !a.items.length}<Empty title="Das Album ist noch leer" icon="alben" text={viewing() == null ? "Wähle Fotos in der Übersicht und tippe auf „Zum Album“." : ""}>
    <Link href="/" class="secondary"><Icon name="fotos" size={18} />Zur Mediathek</Link>
  </Empty>{:else}<Grid items={a.items} />{/if}
</div>
<style>
  .p { display: flex; flex-direction: column; gap: 12px; } .m { padding: 14px; color: var(--muted); }
  .nts { padding: 0 14px; }
  @media (min-width: 900px) { .nts { padding: 0; } }
  .acts { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
  .ic { width: 44px; padding: 0; display: grid; place-items: center; } .ic:hover { background: var(--surface-3); }
  .danger { background: var(--ink); }
</style>
