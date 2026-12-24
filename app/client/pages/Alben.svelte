<script lang="ts">
  import { onMount } from "svelte";
  import { lists, loadLists } from "../lib/stores.svelte";
  import { createAlbum } from "../lib/actions.svelte";
  import { go, toast, viewing } from "../lib/state.svelte";
  import PageHead from "../components/PageHead.svelte";
  import Cover from "../components/Cover.svelte";
  import Empty from "../components/Empty.svelte";
  import SeriesCard from "../components/SeriesCard.svelte";
  import Sheet from "../components/Sheet.svelte";
  import Loading from "../components/Loading.svelte";
  import Icon from "../components/Icon.svelte";
  import { count } from "../lib/format";
  let name = $state(""), busy = $state(false), creating = $state(false);
  const own = $derived(viewing() == null);
  const summary = $derived([count(lists.albums.length, "Album", "Alben"), count(lists.series.length, "Serie", "Serien")].join(" · "));
  // A direct visit already has a request in flight for the sidebar.
  onMount(() => { if (lists.loaded) loadLists(); });
  async function make(e: Event) {
    e.preventDefault();
    const n = name.trim();
    if (!n || busy || !own) return;
    busy = true;
    try {
      const a = await createAlbum(n);
      name = ""; creating = false;
      loadLists(); go(`/alben/${a.id}`);
    } catch (err: any) { toast(err.message); }
    finally { busy = false; }
  }
</script>

<PageHead title="Alben" room="--atelier" sub={lists.loaded && !lists.error ? summary : ""}>
  {#if own}<button type="button" class="primary" onclick={() => creating = true}><Icon name="plus" size={18} sw={2} />Neues Album</button>{/if}
</PageHead>
{#if lists.error}
  <p class="notice" role="alert">{lists.error}<button type="button" class="secondary" onclick={loadLists}>Erneut versuchen</button></p>
{:else if !lists.loaded}
  <Loading />
{:else if !lists.albums.length && !lists.series.length}
  <Empty icon="alben" title="Noch keine Alben" text={own ? "Lege ein Album an oder wähle in der Übersicht Fotos aus und tippe auf „Zum Album“." : ""} />
{/if}
{#if lists.albums.length}
  <div class="covers">
    {#each lists.albums as a (a.id)}
      <Cover href="/alben/{a.id}" name={a.name} n={a.count} cover={a.cover} album />
    {/each}
  </div>
{/if}
{#if lists.series.length}
  <section>
    <h2>Serien</h2>
    <div class="series">
      {#each lists.series as s (s.key)}<SeriesCard series={s} />{/each}
    </div>
  </section>
{/if}
<Sheet bind:open={creating} label="Neues Album">
  <h2>Neues Album</h2>
  <form onsubmit={make}>
    <label>Name des Albums<input type="text" bind:value={name} maxlength="120" placeholder="z. B. Sommer am See" required /></label>
    <button type="submit" class="primary" disabled={busy || !name.trim()}><Icon name="album" size={20} />Album anlegen</button>
  </form>
</Sheet>
<style>
  .notice { margin: 20px; color: var(--muted); display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  h2 { font-size: 30px; }
  section { padding: clamp(24px, 3.4vw, 46px) 16px 0; }
  section h2 { display: flex; align-items: center; gap: 18px; font-size: clamp(25px, 2.2vw, 32px); margin-bottom: 15px; }
  section h2::after { content: ""; height: 1px; background: var(--rule); flex: 1; }
  .series { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 20px; }
  form,label { display: flex; flex-direction: column; gap: 7px; }
  form { gap: 20px; }
  label { font-size: 14px; font-weight: 580; }
  input { width: 100%; padding: 0 14px; border: 0; border-radius: var(--control); background: var(--ground); box-shadow: inset 0 0 0 1px var(--rule); font-size: 16px; height: 48px; font-weight: 400; }
  form button { min-height: 48px; }
  @media (min-width: 900px) { section { padding-inline: 0; } }
</style>
