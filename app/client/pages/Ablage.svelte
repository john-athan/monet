<script lang="ts">
  // Ablage: one tree of folders holding files and photos. Folders first, then files, then photos; pick things to move or delete.
  import { untrack } from "svelte";
  import { invalidateTimelines } from "../lib/stores.svelte";
  import { SvelteSet } from "svelte/reactivity";
  import type { FolderOut, NewDocIn } from "../../shared/types";
  import { app, view, viewing, toast } from "../lib/state.svelte";
  import { gone, deleteItems } from "../lib/actions.svelte";
  import { dest } from "../lib/upload.svelte";
  import { coverUrl, createFolder, deleteDoc, deleteFolder, loadFolder, newFile, onUploaded, renameFolder, restoreDoc } from "../lib/files.svelte";
  import { count } from "../lib/format";
  import { stroke } from "../lib/motion";
  import FileHead from "../components/FileHead.svelte";
  import Empty from "../components/Empty.svelte";
  import Disclosure from "../components/Disclosure.svelte";
  import DocCard from "../components/DocCard.svelte";
  import ImportSheet from "../components/ImportSheet.svelte";
  import MoveSheet from "../components/MoveSheet.svelte";
  import Pick from "../components/Pick.svelte";
  import Tile from "../components/Tile.svelte";
  import Pic from "../components/Pic.svelte";
  import Link from "../components/Link.svelte";
  import Icon from "../components/Icon.svelte";
  import Loading from "../components/Loading.svelte";
  let { id }: { id: number | null } = $props();

  let data = $state<FolderOut | null>(null), error = $state("");
  let seq = 0;
  async function load(at: number | null) {
    const my = ++seq;
    try { const f = await loadFolder(at); if (my === seq) { data = f; error = ""; } } catch (e: any) { if (my === seq) { data = null; error = e.message; } }
  }
  // a new folder starts empty; an upload that lands reloads in place
  $effect(() => { const at = id; data = null; error = ""; untrack(() => { end(); creating = false; }); load(at); });
  onUploaded(() => load(id));
  // drops and imports on this page go into this folder
  $effect(() => { dest.into = id; dest.name = id != null ? data?.name ?? "" : ""; return () => { dest.into = null; dest.name = ""; }; });

  const mine = $derived(viewing() == null);
  const items = $derived((data?.items ?? []).filter(i => !gone.has(i.id)));
  $effect(() => { view.ids = items.map(i => i.id); });
  const crumbs = $derived.by(() => {
    const p = data?.path ?? [];
    return id != null && data && p.at(-1)?.id !== id ? [...p, { id, name: data.name }] : p;
  });
  const sub = $derived(data ? [data.folders.length && count(data.folders.length, "Ordner", "Ordner"), data.docs.length && count(data.docs.length, "Datei", "Dateien"), items.length && count(items.length, "Foto", "Fotos")].filter(Boolean).join(", ") : "");

  // picking
  let picking = $state(false), importing = $state(false), moving = $state<null | { docs: number[]; items: number[]; folders: number[] }>(null), busy = $state(false);
  const pd = new SvelteSet<number>(), pf = new SvelteSet<number>(), pi = new SvelteSet<number>();
  const n = $derived(pd.size + pf.size + pi.size);
  const flip = (s: SvelteSet<number>, k: number) => { s.has(k) ? s.delete(k) : s.add(k); };
  function end() { picking = false; pd.clear(); pf.clear(); pi.clear(); renaming = null; }
  $effect(() => {
    if (!picking) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented || document.querySelector("[aria-modal='true']")) return;
      e.preventDefault(); end();
    };
    document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k);
  });

  // "Neu": an empty file in this folder, opened in the editor at once (docs/files.md, "New files")
  const NEW: [NewDocIn["format"], string, string][] = [["md", "Notiz", "notiz"], ["docx", "Dokument", "dokumente"], ["xlsx", "Tabelle", "tabellen"], ["pptx", "Präsentation", "praesentationen"]];
  async function makeNew(format: NewDocIn["format"]) {
    end(); busy = true;
    try { await newFile(format, id); } catch (e: any) { toast(e.message); busy = false; }
  }


  // new folder and rename, inline
  let creating = $state(false), name = $state(""), renaming = $state<number | null>(null), rename = $state("");
  const focus = (el: HTMLInputElement) => { el.focus(); el.select(); };
  async function make(e: Event) {
    e.preventDefault(); const v = name.trim(); if (!v || busy) return; busy = true;
    try { await createFolder(v, id); name = ""; creating = false; await load(id); } catch (err: any) { toast(err.message); } finally { busy = false; }
  }
  async function rn(e: Event, fid: number) {
    e.preventDefault(); const v = rename.trim(); if (!v || busy) return; busy = true;
    try { await renameFolder(fid, v); end(); await load(id); } catch (err: any) { toast(err.message); } finally { busy = false; }
  }
  function startRename() { const f = data?.folders.find(x => pf.has(x.id)); if (f) { renaming = f.id; rename = f.name; } }

  async function remove() {
    if (busy || !n) return; busy = true;
    const docs = [...pd], folders = [...pf], photos = [...pi];
    let bad = "";
    try {
      // a folder goes only when it is empty: the server says so otherwise
      for (const f of folders) { try { await deleteFolder(f); } catch (e: any) { bad = e.message; } }
      const r = await Promise.allSettled(docs.map(deleteDoc));
      const gonedocs = docs.filter((_, i) => r[i].status === "fulfilled");
      if (gonedocs.length) invalidateTimelines();
      if (gonedocs.length < docs.length) bad ||= "Eine Datei konnte nicht gelöscht werden.";
      end(); await load(id);
      if (bad) toast(bad);
      else if (gonedocs.length && !photos.length) toast(gonedocs.length === 1 ? "Datei gelöscht" : `${gonedocs.length} Dateien gelöscht`, { ms: 6000, action: { label: "Rückgängig", run: () => { Promise.all(gonedocs.map(restoreDoc)).then(() => dispatchEvent(new CustomEvent("monet-uploaded"))).catch(e => toast(e.message)); } } });
      if (photos.length) deleteItems(photos);
    } finally { busy = false; }
  }
</script>
<FileHead title={id == null ? "Ablage" : data?.name ?? "Ordner"} room="--water" {sub}>
  {#if data}
    {#if !app.wide}<button type="button" class="secondary" aria-label="Importieren" title="Importieren" onclick={() => (importing = true)}><Icon name="cloud" size={20} /></button>{/if}
    {#if mine}
      {#if id != null}<Link href="/geraete?sichern=folder:{id}" class="secondary" title="Ordner zusätzlich auf einem Gerät behalten" aria-label="Ordner zusätzlich auf einem Gerät behalten"><Icon name="laptop" size={20} />{#if app.wide}Kopie{/if}</Link>{/if}
      {#if data.folders.length || data.docs.length || items.length}
        <button type="button" class="secondary" aria-label={picking ? "Fertig" : "Auswählen"} aria-pressed={picking} title={picking ? "Fertig" : "Auswählen"} onclick={() => { creating = false; picking ? end() : (picking = true); }}>
          <Icon name={picking ? "check" : "auswahl"} size={19} />{#if app.wide}{picking ? "Fertig" : "Auswählen"}{/if}
        </button>
      {/if}
      <button type="button" class="secondary" aria-label="Neuer Ordner" title="Neuer Ordner" aria-expanded={creating} onclick={() => { end(); creating = !creating; }}>
        <Icon name="ordner-neu" size={20} />{#if app.wide}Neuer Ordner{/if}
      </button>
      <Disclosure label="Neu" align="right" primary disabled={busy}>
        {#snippet trigger()}<Icon name="plus" size={20} sw={2} />{#if app.wide}Neu{/if}{/snippet}
        {#each NEW as [f, label, icon] (f)}
          <button type="button" class="option" onclick={() => makeNew(f)}><Icon name={icon} size={19} />{label}</button>
        {/each}
      </Disclosure>
    {/if}
  {/if}
</FileHead>
{#if crumbs.length}
  <nav class="crumbs" aria-label="Pfad">
    <Link href="/ablage">Ablage</Link>
    {#each crumbs as c, i (c.id)}
      <Icon name="chevron" size={12} sw={2.2} />
      {#if i === crumbs.length - 1}<span aria-current="page">{c.name}</span>{:else}<Link href="/ablage/{c.id}">{c.name}</Link>{/if}
    {/each}
  </nav>
{/if}
{#if error}<p class="m" role="alert">{error} <button type="button" class="secondary retry" onclick={() => load(id)}>Erneut versuchen</button></p>
{:else if !data}<Loading text="Die Ablage kommt" />
{:else}
  {#if creating || data.folders.length}
    <section aria-label="Ordner">
      <h2>Ordner</h2>
      <div class="fgrid">
        {#if creating}
          <form class="folder new" onsubmit={make}>
            <input type="text" bind:value={name} maxlength="120" placeholder="Name des Ordners" aria-label="Name des neuen Ordners" {@attach focus} onkeydown={e => { if (e.key === "Escape") { e.stopPropagation(); creating = false; } }} />
            <span class="row"><button type="submit" class="go" disabled={busy || !name.trim()}>Anlegen</button><button type="button" class="ghost" onclick={() => (creating = false)}>Abbrechen</button></span>
          </form>
        {/if}
        {#each data.folders as f (f.id)}
          <div class="folder" class:on={pf.has(f.id)}>
            {#if renaming === f.id}
              <form class="ren" onsubmit={e => rn(e, f.id)}>
                <input type="text" bind:value={rename} maxlength="120" aria-label="Neuer Name des Ordners" {@attach focus} onkeydown={e => { if (e.key === "Escape") { e.stopPropagation(); renaming = null; } }} />
                <span class="row"><button type="submit" class="go" disabled={busy || !rename.trim()}>Speichern</button><button type="button" class="ghost" onclick={() => (renaming = null)}>Abbrechen</button></span>
              </form>
            {:else}
              <Link href="/ablage/{f.id}" class="fa" inert={picking} aria-label="Ordner {f.name}, {count(f.count, 'Eintrag', 'Einträge')}">
                <span class="peek" data-n={Math.min(f.peek.length, 4)} aria-hidden="true">
                  {#if f.count && !f.peek.length}<span class="papers"></span>{/if}
                  {#each f.peek.slice(0, 4) as p ("doc" in p ? "d" + p.doc : "i" + p.item)}
                    <span class="cell">{#if "doc" in p}<img src={coverUrl(p.doc)} alt="" loading="lazy" decoding="async" onerror={e => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")} />{:else}<Pic id={p.item} w={1} h={1} square sizes="120px" />{/if}</span>
                  {/each}
                </span>
                <span class="n" title={f.name}>{f.name}</span>
                <span class="c tnum">{count(f.count, "Eintrag", "Einträge")}</span>
              </Link>
              {#if picking}<Pick on={pf.has(f.id)} ontoggle={() => flip(pf, f.id)} label="Ordner {f.name}" />{/if}
            {/if}
          </div>
        {/each}
      </div>
    </section>
  {/if}
  {#if data.docs.length}
    <section aria-label="Dateien">
      <h2>Dateien</h2>
      <div class="grid">{#each data.docs as d (d.id)}<DocCard doc={d} selectable={picking} selected={pd.has(d.id)} ontoggle={() => flip(pd, d.id)} />{/each}</div>
    </section>
  {/if}
  {#if items.length}
    <section aria-label="Fotos">
      <h2>Fotos</h2>
      <div class="pgrid">
        {#each items as it, k (it.id)}
          <div class="ph"><Tile item={it} square mark={false} covered={picking} sizes="(min-width: 900px) 160px, 33vw" first={k < 6} />{#if picking}<Pick on={pi.has(it.id)} ontoggle={() => flip(pi, it.id)} label="Foto" />{/if}</div>
        {/each}
      </div>
    </section>
  {/if}
  {#if !creating && !data.folders.length && !data.docs.length && !items.length}
    <Empty icon="ordner" title={id == null ? "Die Ablage ist noch leer" : "Dieser Ordner ist leer"} text={mine ? "Lege Ordner und Dateien an oder importiere Fotos und Dokumente." : undefined}>
      <button type="button" class="secondary upload" onclick={() => (importing = true)}><Icon name="cloud" size={18} />Importieren</button>
    </Empty>
  {/if}
{/if}
{#if picking}
  <div role="toolbar" aria-label="Auswahl" in:stroke out:stroke={{ duration: 200 }}>
    <span class="cnt tnum" aria-live="polite">{n} ausgewählt</span>
    <button type="button" aria-label="Verschieben" title="Verschieben" disabled={!n} onclick={() => (moving = { docs: [...pd], items: [...pi], folders: [...pf] })}><Icon name="verschieben" size={20} sw={1.9} /></button>
    {#if pf.size === 1 && !pd.size && !pi.size}<button type="button" aria-label="Umbenennen" title="Umbenennen" onclick={startRename}><Icon name="stift" size={20} sw={1.9} /></button>{/if}
    <button type="button" aria-label="Löschen" title="Löschen" disabled={!n || busy} onclick={remove}><Icon name="papierkorb" size={20} sw={1.9} /></button>
    <button type="button" class="x" aria-label="Auswahl beenden" title="Auswahl beenden" onclick={end}><Icon name="x" size={16} sw={2.2} /></button>
  </div>
{/if}
{#if moving}<MoveSheet {...moving} onclose={() => (moving = null)} ondone={() => { end(); load(id); }} />{/if}
<ImportSheet bind:open={importing} />
<style>
  .secondary[aria-pressed=true], .secondary[aria-expanded=true] { color: var(--water); background: var(--tint); }
  .crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; padding: 0 16px 10px; min-height: 32px; overflow-wrap: anywhere; font-size: 14px; color: var(--muted); }
  .crumbs :global(a) { color: var(--muted); } .crumbs :global(a:hover) { color: var(--ink); text-decoration: underline; text-underline-offset: 3px; }
  .crumbs [aria-current] { color: var(--ink); font-weight: 650; }
  h2 { font-size: clamp(24px, 2vw, 29px); padding: 18px 16px 13px; }
  section + section { margin-top: 12px; }
  .m { padding: 18px 16px; color: var(--muted); }
  .fgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(224px, 100%), 1fr)); gap: 12px; padding: 0 16px; align-items: start; }
  .folder { position: relative; min-width: 0; border-radius: var(--control); background: var(--surface); box-shadow: inset 0 0 0 1px var(--hairline), var(--lift); }
  .folder :global(.fa) { display: grid; grid-template-columns: 58px minmax(0, 1fr); align-items: center; gap: 3px 14px; padding: 16px; min-width: 0; border-radius: inherit; }
  .folder :global(.fa:hover) { background: var(--tint); }
  .peek { position: relative; grid-row: span 2; display: grid; grid-template: repeat(2, 1fr) / repeat(2, 1fr); gap: 1px; border-radius: 0 var(--photo) var(--photo) var(--photo); height: 40px; margin-top: 6px; background: var(--water); isolation: isolate; transition: transform .24s var(--ease); }
  .peek::before { content: ""; position: absolute; width: 52%; top: -6px; height: 8px; background: var(--water); border-top-left-radius: var(--photo); clip-path: polygon(0 0,74% 0,100% 100%,0 100%); z-index: -1; }
  .peek::after { content: ""; position: absolute; inset: 0; border-radius: inherit; background: color-mix(in srgb, var(--water) 37%, var(--surface)); box-shadow: inset 0 0 0 1px var(--soft-edge); z-index: -1; }
  .peek[data-n="0"]::after { border-top-left-radius: var(--photo); top: 5px; box-shadow: 0 -2px 0 -1px var(--surface), 0 2px 2px var(--soft-edge); }
  .papers { position: absolute; inset: 3px 6px 6px; border-radius: 2px; background: var(--surface); transform: rotate(-5deg); box-shadow: 3px -2px color-mix(in srgb, var(--water) 18%, var(--surface)); }
  .papers::before { content: ""; position: absolute; inset: 4px 6px auto; height: 2px; background: var(--rule); box-shadow: 0 4px var(--rule); }
  .peek:has(.papers)::after { z-index: 1; top: 14px; box-shadow: 0 -1px 2px var(--soft-edge); }
  .folder:hover .peek { transform: translateY(-2px); }
  .peek[data-n="1"] > .cell { grid-column: 1 / -1; grid-row: 1 / -1; }
  .peek[data-n="2"] > .cell, .peek[data-n="3"] > .cell:first-child { grid-row: 1 / -1; }
  .cell { display: block; min-width: 0; min-height: 0; overflow: hidden; border-radius: 2px; } .cell img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .n { font-weight: 630; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; align-self: end; }
  .c { font-size: 13px; color: var(--muted); align-self: start; }
  .new, .ren { display: flex; flex-direction: column; gap: 8px; padding: 12px; }
  input { height: 44px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--surface-2); font-size: 16px; min-width: 0; }
  input:focus { box-shadow: inset 0 0 0 1.5px var(--water); }
  .row { display: flex; gap: 6px; flex-wrap: wrap; }
  .go { height: 40px; padding: 0 16px; border: 0; border-radius: 20px; background: var(--ink); color: var(--on-ink); font-weight: 650; } .go:disabled { opacity: .45; }
  .ghost { height: 40px; padding: 0 12px; border: 0; border-radius: 20px; background: transparent; color: var(--muted); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(40%, 163px), 1fr)); gap: 22px 14px; padding: 0 16px; align-items: start; }
  .pgrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; padding: 0 16px; }
  .ph { position: relative; aspect-ratio: 1; overflow: hidden; border-radius: var(--photo); }
  [role=toolbar] { position: fixed; z-index: 25; left: 50%; bottom: calc(28px + var(--player-h, 0px)); transform: translateX(-50%); display: flex; align-items: center; gap: 4px; padding: 6px 6px 6px 20px; border-radius: var(--pill); background: var(--ink); color: var(--on-ink); box-shadow: var(--shadow); white-space: nowrap; max-width: calc(100vw - 16px); overflow-x: auto; }
  .cnt { font-weight: 700; padding-right: 10px; }
  [role=toolbar] button { flex: none; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 22px; background: transparent; color: var(--on-ink); display: grid; place-items: center; }
  [role=toolbar] button:hover:not(:disabled) { background: rgb(255 255 255 / .12); } [role=toolbar] button:disabled { opacity: .45; }
  @media (max-width: 899px) {
    .secondary:not(.upload, .retry) { width: 44px; padding: 0; }
    [role=toolbar] { bottom: calc(12px + var(--tabs-h) + var(--player-h, 0px)); padding-left: 14px; }
    .cnt { font-size: 14px; padding-right: 4px; }
  }
  @media (min-width: 900px) {
    .crumbs, h2, .fgrid, .grid, .pgrid, .m { padding-left: 0; padding-right: 0; }
    [role=toolbar] { left: calc(50% + var(--rail) / 2); }
    .fgrid { grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 16px; }
    .grid { grid-template-columns: repeat(auto-fill, minmax(176px, 1fr)); gap: 28px 20px; }
    .pgrid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 4px; }
  }
</style>
