<script lang="ts">
  // Put something of Monet into a note: photos (several at once, in the order they were picked), files, people, places,
  // albums, moments, series, folders, other notes, or an address. One field searches all of it.
  import type { ItemSummary, NoteRef, Timeline } from "../../shared/types";
  import { cleanHref, ownPath, webParts } from "../../shared/note";
  import { api } from "../lib/api";
  import { parseText, searchChips } from "../lib/search.svelte";
  import { refSub } from "../lib/notes.svelte";
  import { count } from "../lib/format";
  import Sheet from "./Sheet.svelte";
  import Pic from "./Pic.svelte";
  import Icon from "./Icon.svelte";
  import RefThumb from "./RefThumb.svelte";
  let { open = $bindable(false), except = 0, onlyPhotos = false, selected = "", onphotos, onref, onlink, onfiles }: { open: boolean; /** the note itself is not offered */ except?: number; onlyPhotos?: boolean; /** words that are selected: an address goes under them */ selected?: string;
    onphotos: (items: ItemSummary[]) => void; onref: (r: NoteRef) => void; onlink: (href: string) => void; onfiles: (f: File[]) => void } = $props();
  let q = $state(""), items = $state<ItemSummary[]>([]), refs = $state<NoteRef[]>([]), picked = $state<ItemSummary[]>([]), busy = $state(true), file: HTMLInputElement | undefined = $state();
  const flat = (t: Timeline) => t.days.flatMap(d => d.items);
  let seq = 0;
  async function look(text: string) {
    const my = ++seq; busy = true;
    const names = onlyPhotos ? Promise.resolve({ refs: [] as NoteRef[] }) : api<{ refs: NoteRef[] }>(`/api/refs?q=${encodeURIComponent(text)}&except=${except}`);
    const photos = text ? parseText(text).then(p => searchChips(p.chips, "date", 60)).then(r => r.items) : api<Timeline>("/api/timeline?limit=12&files=0").then(flat);
    const [n, p] = await Promise.allSettled([names, photos]);
    if (my !== seq) return;
    refs = n.status === "fulfilled" ? n.value.refs : []; items = p.status === "fulfilled" ? p.value.slice(0, onlyPhotos ? 90 : 24) : []; busy = false;
  }
  $effect(() => { if (!open) { q = ""; picked = []; items = []; refs = []; return; } const t = q.trim(), w = setTimeout(() => look(t), t ? 220 : 0); return () => clearTimeout(w); });
  const href = $derived.by(() => { const t = q.trim(); if (!t || /\s/.test(t)) return null; return ownPath(t, location.origin) ?? (/^https?:\/\/[^/]+/i.test(t) ? cleanHref(t) : /^(www\.)?[\w-]+(\.[\w-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(t) && !/\.(jpe?g|png|pdf|docx?|xlsx?|heic|md|txt)$/i.test(t) ? cleanHref("https://" + t) : null); });
  const at = (i: ItemSummary) => picked.findIndex(x => x.id === i.id);
  const flip = (i: ItemSummary) => { const k = at(i); picked = k < 0 ? [...picked, i] : picked.filter(x => x.id !== i.id); };
  // the sheet goes first: it gives the focus back to the note, and the caret with it
  const done = (f: () => void) => { open = false; setTimeout(f, 30); };
  const shown = $derived([...picked.filter(p => !items.some(i => i.id === p.id)), ...items]);
</script>
<Sheet bind:open label={onlyPhotos ? "Fotos einfügen" : "Aus Monet einfügen"}>
  <h2>{selected ? `Link für „${selected.length > 24 ? selected.slice(0, 24) + "…" : selected}“` : onlyPhotos ? "Fotos einfügen" : "Einfügen"}</h2>
  <input type="search" bind:value={q} placeholder={selected ? "Adresse einfügen" : onlyPhotos ? "Fotos durchsuchen" : "Name, Bildinhalt oder Adresse"} aria-label="Suchen" onkeydown={e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); if (href) { const h = href; done(() => onlink(h)); } else if (refs.length && !picked.length) { const r = $state.snapshot(refs[0]) as NoteRef; done(() => onref(r)); } } }} />
  <div class="list">
    {#if href}
      <button type="button" class="row" onclick={() => { const h = href; done(() => onlink(h)); }}><span class="ic"><Icon name={href.startsWith("/") ? "verbinden" : "extern"} size={20} /></span><span class="n"><b>{href.startsWith("/") ? "Seite aus Monet" : webParts(href).host}</b><span>{href.startsWith("/") ? href : "Link einfügen"}</span></span></button>
    {/if}
    {#if !selected}
      {#if shown.length}
        <div class="grid" role="group" aria-label="Fotos">
          {#each shown as i (i.id)}{@const k = at(i)}
            <button type="button" class="p" class:on={k >= 0} aria-pressed={k >= 0} aria-label="{i.kind === 'video' ? 'Video' : 'Foto'} auswählen" onclick={() => flip(i)}><Pic id={i.id} w={i.w} h={i.h} color={i.color} square sizes="110px" />{#if k >= 0}<span class="no tnum">{k + 1}</span>{/if}</button>
          {/each}
        </div>
      {/if}
      {#each refs as r (r.href)}
        <button type="button" class="row" onclick={() => { const x = $state.snapshot(r) as NoteRef; done(() => onref(x)); }}><RefThumb ref={r} /><span class="n"><b>{r.title}</b><span>{refSub(r)}</span></span></button>
      {/each}
      {#if !busy && !shown.length && !refs.length && !href}<p class="m">{q.trim() ? `Zu „${q.trim()}“ hat Monet nichts gefunden.` : "Es gibt noch nichts zum Einfügen."}</p>{/if}
    {/if}
  </div>
  {#if !selected}
    <div class="acts">
      <button type="button" class="sec" onclick={() => file?.click()}><Icon name="cloud" size={18} sw={1.9} />Vom Gerät</button>
      {#if picked.length}<button type="button" class="pri" onclick={() => { const p = $state.snapshot(picked) as ItemSummary[]; done(() => onphotos(p)); }}>{count(picked.length, "Foto", "Fotos")} einfügen</button>{/if}
    </div>
    <input bind:this={file} type="file" multiple hidden accept={onlyPhotos ? "image/*,video/*" : undefined} onchange={e => { const f = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; if (f.length) done(() => onfiles(f)); }} />
  {/if}
</Sheet>
<style>
  h2 { font-size: 28px; line-height: 1.05; }
  input[type=search] { flex: none; height: 46px; padding: 0 14px; border: 0; border-radius: 12px; background: var(--surface-2); font-size: 16px; min-width: 0; }
  .list { display: flex; flex-direction: column; min-height: 120px; height: 46vh; overflow-y: auto; margin: 0 -8px; padding: 0 8px; overscroll-behavior: contain; }
  .grid { flex: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 3px; margin-bottom: 8px; }
  .p { position: relative; aspect-ratio: 1; padding: 0; border: 0; border-radius: 6px; overflow: hidden; background: var(--surface-2); }
  .p.on :global(img) { transform: scale(.88); border-radius: 6px; } .p :global(img) { transition: transform .18s; }
  .p.on { background: var(--water-soft); }
  .no { position: absolute; top: 5px; right: 5px; min-width: 22px; height: 22px; padding: 0 6px; display: grid; place-items: center; border-radius: 11px; background: var(--ink); color: var(--on-ink); font-size: 12px; font-weight: 700; }
  .row { flex: none; width: 100%; display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 6px 8px; border: 0; border-radius: 14px; background: transparent; text-align: left; }
  .row:hover, .row:focus-visible { background: var(--surface-2); }
  .ic { flex: none; width: 44px; height: 44px; display: grid; place-items: center; border-radius: 8px; background: var(--surface-2); color: var(--muted); }
  .n { min-width: 0; display: flex; flex-direction: column; line-height: 1.25; } .n b { font-weight: 650; } .n span { font-size: 13px; color: var(--muted); } .n > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .m { padding: 18px 8px; color: var(--muted); }
  .acts { flex: none; display: flex; gap: 8px; } .acts button { flex: 1; min-height: 48px; padding: 0 18px; border: 0; border-radius: 24px; display: inline-flex; align-items: center; justify-content: center; gap: 9px; font-weight: 650; }
  .pri { background: var(--ink); color: var(--on-ink); } .pri:hover { background: var(--water); }
  .sec { background: transparent; box-shadow: inset 0 0 0 1.5px var(--rule); } .sec:hover { background: var(--surface-2); }
</style>
