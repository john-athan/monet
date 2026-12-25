<script lang="ts">
  // Audio, tab "Aufnahmen" (docs/recordings.md): what was spoken into Monet, the newest first. On top what is still on its way.
  import { onMount, untrack } from "svelte";
  import { inMacApp, viewing } from "../lib/state.svelte";
  import { KINDS, audioTabs, dayLabel, keepAudioTab, onUploaded } from "../lib/files.svelte";
  import { canRecord, dropWaiting, flush, loadRecordings, moreRecordings, recorder, recordings } from "../lib/recorder.svelte";
  import { clock, count, num } from "../lib/format";
  import FileHead from "../components/FileHead.svelte";
  import Tabs from "../components/Tabs.svelte";
  import RecordButton from "../components/RecordButton.svelte";
  import RecRow from "../components/RecRow.svelte";
  import Empty from "../components/Empty.svelte";
  import Loading from "../components/Loading.svelte";
  import Icon from "../components/Icon.svelte";
  let q = $state(recordings.q);
  const mine = $derived(viewing() == null);
  const waiting = $derived(mine && !recordings.q ? recorder.waiting : []);
  onMount(() => { keepAudioTab(true); loadRecordings(); });
  onUploaded(() => loadRecordings());
  $effect(() => { const v = q.trim(); if (v === untrack(() => recordings.q)) return; const t = setTimeout(() => loadRecordings(v), 220); return () => clearTimeout(t); });
  // what is being prepared is there in seconds; the Mac listens every few minutes
  const pace = $derived(recordings.docs.some(d => d.state === "pending" || (d.state === "ok" && !d.rec?.peaks.length)) ? 2000 : recordings.docs.some(d => d.rec?.heard === "wait" && d.state === "ok") ? 20_000 : 0);
  $effect(() => { if (!pace) return; const t = setInterval(() => { if (!document.hidden) loadRecordings(); }, pace); return () => clearInterval(t); });
  let end: HTMLElement | undefined = $state();
  $effect(() => { if (!end || !recordings.next || recordings.error) return; const o = new IntersectionObserver(x => { if (x[0].isIntersecting) moreRecordings(); }, { rootMargin: "800px" }); o.observe(end); return () => o.disconnect(); });
  const today = (ms: number) => new Date(ms).toDateString() === new Date().toDateString();
  const when = (ms: number) => today(ms) ? `Heute, ${clock(ms)}` : dayLabel(ms);
  const invite = canRecord() ? "Sprich einen Gedanken ein oder nimm ein Gespräch auf. Dein Mac schreibt mit, und du findest jedes Wort wieder."
    : inMacApp ? "Dieses Fenster kann noch nicht aufnehmen. Nimm im Browser auf, oder aktualisiere Monet auf diesem Mac."
    : "Dieser Browser gibt Monet kein Mikrofon. In Chrome, Safari oder Firefox kannst du hier aufnehmen.";
  const sub = $derived(!recordings.loaded || !recordings.docs.length ? "" : recordings.q ? (recordings.next ? `Mehr als ${num(recordings.docs.length)} Treffer` : count(recordings.docs.length, "Treffer", "Treffer")) : recordings.next ? `Mehr als ${num(recordings.docs.length)} Aufnahmen` : count(recordings.docs.length, "Aufnahme", "Aufnahmen"));
</script>
<FileHead title={KINDS.audio.title} what="Aufnahmen" room={KINDS.audio.room} bind:q filter={!!recordings.docs.length || !!recordings.q} {sub}>
  {#snippet tabs()}<Tabs label="Audio" tabs={audioTabs(true)} wide />{/snippet}
  {#if recordings.docs.length || recordings.q || waiting.length}<RecordButton />{/if}
</FileHead>
{#if recordings.error}<p class="m" role="alert">{recordings.error} <button type="button" class="secondary" onclick={() => loadRecordings(q.trim())}>Erneut versuchen</button></p>
{:else if !recordings.loaded}<Loading text="Die Aufnahmen kommen" />
{:else if !recordings.docs.length && !waiting.length}
  {#if recordings.q}<Empty title="Keine Treffer" icon="suche" text={`Zu „${recordings.q}“ gibt es keine Aufnahme.`}><button type="button" class="secondary" onclick={() => (q = "")}>Suche löschen</button></Empty>
  {:else}<Empty title="Noch keine Aufnahmen" icon="mikro" text={mine ? invite : undefined}><RecordButton quiet /></Empty>{/if}
{/if}
<ul class="list">
  {#each waiting as r (r.id)}
    {@const sending = recorder.sending === r.id}
    <RecRow title="Aufnahme, {clock(r.start)} Uhr" peaks={r.peaks} ms={r.ms} when={when(r.start)} note={sending || !recorder.error ? "Wird gesichert" : `${recorder.error} Die Aufnahme liegt sicher auf diesem Gerät.`}>
      {#snippet acts()}{#if sending || !recorder.error}<span class="dot" aria-hidden="true"></span>{:else}<button type="button" class="tool" aria-label="Verwerfen" title="Verwerfen" onclick={() => dropWaiting(r)}><Icon name="papierkorb" size={19} /></button>{/if}{/snippet}
    </RecRow>
  {/each}
  {#each recordings.docs as d (d.id)}<RecRow doc={d} when={when(d.takenAt)} find={recordings.q} />{/each}
</ul>
{#if waiting.length && recorder.error}<p class="m"><button type="button" class="secondary" onclick={() => flush()}>Jetzt sichern</button></p>{/if}
<div class="end" bind:this={end}></div>
<style>
  .list { list-style: none; margin: 0; padding: 0; }
  .m { padding-block: 18px; color: var(--muted); }
  .dot { width: 14px; height: 14px; border-radius: 50%; background: var(--teich); animation: breathe 1.4s ease-in-out infinite alternate; }
  @keyframes breathe { from { opacity: .35; scale: .8; } to { opacity: 1; scale: 1; } }
  .end { height: 1px; }
  /* the last row stays clear of the round button */
  @media (max-width: 899px) { .list, .m { padding-inline: 16px; } .end { height: 96px; } }
</style>
