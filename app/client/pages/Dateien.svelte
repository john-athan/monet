<script lang="ts">
  // Dokumente, Tabellen, Präsentationen, Bücher, Audio: the files of one kind on the timeline of the photos, on their
  // own days (docs/together.md), with the band to jump through the years. A search keeps the timeline, of its hits.
  import { onMount, untrack } from "svelte";
  import type { DocKind } from "../../shared/types";
  import { app, toast, viewing } from "../lib/state.svelte";
  import { KINDS, audioTabs, keepAudioTab, newFile, onUploaded } from "../lib/files.svelte";
  import Icon from "../components/Icon.svelte";
  import type { NewDocIn } from "../../shared/types";
  import { band, loadBand, kindTimeline, makeTimeline, jumper } from "../lib/stores.svelte";
  import { count } from "../lib/format";
  import FileHead from "../components/FileHead.svelte";
  import Tabs from "../components/Tabs.svelte";
  import RecordButton from "../components/RecordButton.svelte";
  import Timeline from "../components/Timeline.svelte";
  import Band from "../components/Band.svelte";
  import Empty from "../components/Empty.svelte";
  import ImportSheet from "../components/ImportSheet.svelte";
  import Loading from "../components/Loading.svelte";
  import { stacks, openStack, closeStack, followStacks, withStack } from "../lib/stacks.svelte";
  let { kind }: { kind: DocKind } = $props();
  const k = $derived(KINDS[kind]);
  const NONE: Partial<Record<DocKind, string>> = { doc: "keine Dokumente", sheet: "keine Tabellen", slides: "keine Präsentationen", book: "keine Bücher", audio: "kein Audio" };

  // the timeline of the kind is kept between visits; a search is a timeline of its own
  let q = $state(""), shownQ = $state(""), importing = $state(false);
  const base = untrack(() => kindTimeline(kind));
  let cur = $state(base);
  const s = $derived(cur.tl);
  const key = $derived(`kind=${kind}${shownQ ? `&q=${encodeURIComponent(shownQ)}` : ""}`);
  const unit = $derived<[string, string]>(kind === "audio" ? ["Titel", "Titel"] : kind === "book" ? ["Buch", "Bücher"] : ["Datei", "Dateien"]);
  // typing waits a moment, so a word is not searched letter by letter
  $effect(() => {
    const v = q.trim();
    if (v === untrack(() => shownQ)) return;
    const t = setTimeout(() => {
      shownQ = v; cur = v ? makeTimeline(`kind=${kind}&q=${encodeURIComponent(v)}`) : base;
      if (!cur.tl.loaded) cur.loadMore(16);
      else if (cur.tl.stale) cur.refresh();
      loadBand(key, unit, `var(${k.room})`); scrollTo({ top: 0, behavior: "auto" });
    }, 250);
    return () => clearTimeout(t);
  });

  const days = $derived(s.days.map(d => ({ ...d, docs: withStack(d.docs ?? []) })).filter(d => d.docs.length));
  $effect(followStacks);
  let t: Timeline | undefined = $state();
  const jumpTo = jumper({ days: () => days, more: () => cur.loadMore(60), loading: () => cur.tl.loading, next: () => !!cur.tl.next && !cur.tl.error, scroll: i => t?.scrollToDay(i) });
  const onpos = (date: string) => { band.current = date.slice(0, 7); };
  onMount(() => {
    if (kind === "audio") keepAudioTab(false);
    if (!base.tl.loaded) base.loadMore(16).then(ok => { if (ok && band.jump === jumpTo) base.loadMore(24); });
    else if (base.tl.stale) base.refresh();
    if (!band.loaded || band.key !== key) loadBand(key, unit, `var(${k.room})`);
    band.jump = jumpTo;
    return () => { if (band.jump === jumpTo) band.jump = null; };
  });
  onUploaded(() => { cur.refresh(); loadBand(key, unit, `var(${k.room})`); });
  const total = $derived(band.key === key ? band.months.reduce((n, m) => n + m.n, 0) : 0);
  // "Neu" on the lists of the kinds Monet can make: an empty file at the top of the Ablage, opened at once
  const NEW: Partial<Record<DocKind, NewDocIn["format"]>> = { doc: "docx", sheet: "xlsx", slides: "pptx" };
  let making = $state(false);
  async function make(format: NewDocIn["format"]) {
    making = true;
    try { await newFile(format, null); } catch (e: any) { toast(e.message); making = false; }
  }
  const makeLabel = $derived(kind === "doc" ? "Neues Dokument" : "Neue " + k.one);
  const showBand = $derived(!app.wide && band.loaded && band.key === key && band.months.length > 1);
  const mine = $derived(viewing() == null);
  const hint = $derived(kind === "book" ? "EPUB-Dateien" : kind === "audio" ? "Audiodateien" : k.title);
</script>
{#snippet tabs()}<Tabs label="Audio" tabs={audioTabs(false)} wide />{/snippet}
<FileHead title={k.title} room={k.room} filter={base.tl.days.length > 0 || !!shownQ} bind:q sub={band.loaded && band.key === key && total ? (shownQ ? count(total, "Treffer", "Treffer") : count(total, k.one, kind === "audio" ? "Titel" : k.title)) : ""} tabs={kind === "audio" ? tabs : undefined}>
  {#if mine}
    {#if !app.wide}<button type="button" class="secondary upload" aria-label="Importieren" title="Importieren" onclick={() => (importing = true)}><Icon name="cloud" size={20} /></button>{/if}
    {#if kind === "audio" && (days.length || shownQ)}<RecordButton />{/if}
    {#if NEW[kind]}
      <button type="button" class="primary new" aria-label={app.wide ? undefined : makeLabel} title={makeLabel} disabled={making} onclick={() => make(NEW[kind]!)}>
        <Icon name="plus" size={19} sw={2} />{#if app.wide}{makeLabel}{/if}
      </button>
    {/if}
  {/if}
</FileHead>
{#if s.loaded && !s.error && !days.length}
  {#if shownQ}<Empty title="Keine Treffer" icon="suche" text={`Zu „${shownQ}“ gibt es ${NONE[kind]}.`}><button type="button" class="secondary" onclick={() => (q = "")}>Suche löschen</button></Empty>
  {:else}
    <Empty title="Noch {NONE[kind]}" icon={k.icon} text={mine ? `Hier findest du deine ${hint}, nach Datum sortiert.` : undefined}>
      {#if mine}{#if kind === "audio"}<RecordButton quiet />{/if}<button type="button" class="secondary" onclick={() => (importing = true)}><Icon name="cloud" size={18} />{hint} importieren</button>{/if}
    </Empty>
  {/if}
{/if}
<div class="tlwrap" class:space={showBand} class:clear={kind === "audio" && mine}>
  <Timeline bind:this={t} {days} wide={app.wide} {onpos} onend={() => { if (!s.error) cur.loadMore(); }} open={stacks.open} onstack={openStack} onfold={closeStack} />
</div>
{#if s.error}
  <p class="m" role="alert">{s.error} <button type="button" class="secondary" onclick={() => cur.loadMore()}>Erneut versuchen</button></p>
{:else if !s.loaded}<Loading text="Die Dateien kommen" />{/if}
{#if showBand}<Band vertical />{/if}
<ImportSheet bind:open={importing} />
<style>
  .m { padding-block: 18px; color: var(--muted); }
  @media (max-width: 899px) {
    .upload, .new { padding: 0; width: 44px; }
    .m { padding-inline: 16px; }
    .tlwrap { padding-inline: 10px; }
    .space { padding-right: 25px; }
    .clear { padding-bottom: 96px; } /* of the round record button */
  }
</style>
