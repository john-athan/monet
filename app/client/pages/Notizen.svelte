<script lang="ts">
  // Notizen: every note a paper on the wall, the last changed first. Boxes are ticked right here.
  import { onMount, untrack } from "svelte";
  import type { DocSummary } from "../../shared/types";
  import { app, setQuery, viewing, within } from "../lib/state.svelte";
  import { KINDS, dayLabel, onUploaded } from "../lib/files.svelte";
  import { invalidateTimelines } from "../lib/stores.svelte";
  import { loadWall, moreWall, newNote, tickNote, wall } from "../lib/notes.svelte";
  import { ago, count, num } from "../lib/format";
  import FileHead from "../components/FileHead.svelte";
  import Empty from "../components/Empty.svelte";
  import NoteFace from "../components/NoteFace.svelte";
  import Link from "../components/Link.svelte";
  import Icon from "../components/Icon.svelte";
  import Loading from "../components/Loading.svelte";
  const mine = $derived(viewing() == null);
  let q = $state(wall.q), width = $state(0), busy = $state(false);
  // ?neu=1 (the phone's long press on the icon): a new note at once; the word goes first, so a reload makes no second one
  onMount(() => { if (mine && new URLSearchParams(app.query).has("neu")) { setQuery(""); void make(); } loadWall(); });
  onUploaded(() => loadWall()); // a deleted note that came back
  $effect(() => { const v = q.trim(); if (v === untrack(() => wall.q)) return; const t = setTimeout(() => loadWall(v), 220); return () => clearTimeout(t); });

  // papers of different height: each goes under the shortest column, so the newest stay on top from left to right
  const cols = $derived(width ? Math.max(width < 315 ? 1 : 2, Math.floor((width + 18) / 255)) : 0);
  function tall(d: DocSummary): number {
    const p = d.note; if (!p) return 80;
    const w = width / cols, per = Math.max(12, w / 7.4);
    const pics = p.photos.slice(0, 3).reduce((s, x) => s + Math.min(2.4, Math.max(0.6, (x.w || 4) / (x.h || 3))), 0);
    return 58 + (pics ? w / Math.min(3.2, Math.max(0.8, pics)) : 0) + p.lines.reduce((s, l) => s + 6 + 20 * Math.min(4, Math.ceil((l.t.length + (l.d ?? 0) * 3) / per)), p.titled ? 32 : 0);
  }
  const columns = $derived.by(() => {
    if (!cols) return [];
    const out = Array.from({ length: cols }, () => ({ h: 0, docs: [] as DocSummary[] }));
    for (const d of wall.docs) { const c = out.reduce((a, b) => b.h < a.h - 24 ? b : a); c.docs.push(d); c.h += tall(d) + 16; }
    return out;
  });
  type Change = { n: number; text: string; done: boolean };
  const queues = new Map<number, Change[]>();
  function apply(d: DocSummary, change: Change) {
    const note = d.note;
    const line = note?.lines.find(l => l.k === "todo" && l.n === change.n && l.t === change.text);
    if (!note || !line || line.done === change.done) return d;
    return { ...d, note: { ...note, done: note.done + (change.done ? 1 : -1), lines: note.lines.map(l => l === line ? { ...l, done: change.done } : l) } };
  }
  async function tick(d: DocSummary, n: number, text: string, done: boolean) {
    const i = wall.docs.findIndex(x => x.id === d.id);
    if (i < 0) return;
    // Show each tick immediately. Send ticks on one note in order and keep later ticks visible on each reply.
    const queue = queues.get(d.id) ?? [];
    const change = { n, text, done };
    wall.docs[i] = apply(wall.docs[i], change);
    queue.push(change);
    if (queue.length > 1) return;
    queues.set(d.id, queue);
    let confirmed = d;
    while (queue.length) {
      const x = queue[0];
      confirmed = await tickNote(confirmed, x.n, x.text, x.done) ?? confirmed;
      queue.shift();
      const at = wall.docs.findIndex(x => x.id === d.id);
      if (at >= 0) wall.docs[at] = queue.reduce(apply, confirmed);
    }
    invalidateTimelines();
    queues.delete(d.id);
  }
  let end: HTMLElement | undefined = $state();
  $effect(() => { if (!end || !wall.next || wall.error) return; const o = new IntersectionObserver(x => { if (x[0].isIntersecting) moreWall(); }, { rootMargin: "800px" }); o.observe(end); return () => o.disconnect(); });
  async function make() { busy = true; await newNote(); busy = false; }
  const when = (ms: number) => Date.now() - ms < 86400_000 ? ago(ms) : dayLabel(ms);
</script>
<FileHead bind:q filter={!wall.loaded || !!wall.docs.length || !!wall.q} title="Notizen" room={KINDS.note.room} sub={wall.loaded && wall.docs.length && !wall.q ? (wall.next ? `Mehr als ${num(wall.docs.length)} Notizen` : count(wall.docs.length, "Notiz", "Notizen")) : ""}>
  {#if mine}<button type="button" class="primary" disabled={busy} onclick={make}><Icon name="plus" size={18} sw={2.1} />Neue Notiz</button>{/if}
</FileHead>
{#if wall.error}<p class="m" role="alert">{wall.error} <button type="button" class="secondary" onclick={() => loadWall(q.trim())}>Erneut versuchen</button></p>
{:else if !wall.loaded}<Loading text="Die Notizen kommen" />
{:else if !wall.docs.length}
  {#if wall.q}<Empty icon="suche" title="Keine Treffer" text={`Zu „${wall.q}“ gibt es keine Notiz.`}><button type="button" class="secondary" onclick={() => (q = "")}>Suche löschen</button></Empty>
  {:else}
    <Empty icon="notiz" title="Noch keine Notizen" text={mine ? "Halte Gedanken fest, erstelle Checklisten und verbinde sie mit deinen Fotos, Orten und Alben." : undefined} />
  {/if}
{/if}
<div class="wall" bind:clientWidth={width}>
  {#each columns as c, k (k)}
    <div class="col">
      {#each c.docs as d (d.id)}
        <article class="nw" style="--c1:{d.note?.colors[0] ?? `var(${KINDS.note.room})`};--c2:{d.note?.colors[1] ?? d.note?.colors[0] ?? `var(${KINDS.note.room})`}">
          <Link href={within(`/notiz/${d.id}`, d.owner)} raw class="cover" aria-label="{d.title}, {when(d.modifiedAt)}" />
          {#if !d.note?.photos.length}<span class="edge" aria-hidden="true"><span class="dab stroke"></span><span class="dab stroke"></span></span>{/if}
          <NoteFace doc={d} big ontick={mine ? (n, t, done) => tick(d, n, t, done) : undefined} />
          <p class="ft tnum">{when(d.modifiedAt)}{#if d.note?.more}<span>{` · +${app.wide ? count(d.note.more, "Zeile", "Zeilen") : d.note.more}`}</span>{/if}{#if d.note?.total}<span class="n">{d.note.done}/{d.note.total}</span>{/if}</p>
        </article>
      {/each}
    </div>
  {/each}
</div>
<div bind:this={end} aria-hidden="true"></div>
<style>
  .m { padding: 18px 14px; color: var(--muted); }
  .wall { display: flex; gap: 10px; padding: 8px 14px 40px; align-items: flex-start; }
  .col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .nw { position: relative; min-width: 0; overflow: hidden; border-radius: var(--radius); background: var(--surface); box-shadow: 0 0 0 1px var(--hairline), var(--lift); transition: transform .24s var(--ease), box-shadow .22s; }
  .nw:has(:global(.cover:focus-visible)) { outline: 2px solid var(--water); outline-offset: 3px; }
  .nw :global(button:focus-visible) { outline-offset: 0; }
  .nw :global(.cover) { position: absolute; inset: 0; z-index: 0; border-radius: inherit; }
  .nw :global(.nf) { pointer-events: none; } .nw :global(.nf button) { pointer-events: auto; cursor: pointer; }
  @media (hover: hover) { .nw:hover { transform: translateY(-2px); box-shadow: 0 0 0 1px var(--hairline), var(--shadow); } }
  .nw :global(.nf), .ft { position: relative; z-index: 1; }
  .ft { pointer-events: none; display: flex; gap: 0; padding: 12px 18px 15px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; }
  .ft span { white-space: pre; overflow: hidden; text-overflow: ellipsis; } .n { flex: none; margin-left: auto; padding-left: 8px; font-weight: 650; }
  /* a paper without a photo is held to the wall with two strokes of its colour */
  .edge { position: relative; display: block; height: 16px; margin-bottom: -4px; pointer-events: none; }
  .edge .dab { height: 6px; background: var(--c1); opacity: .8; left: 16px; width: 48px; top: 14px; transform: rotate(-1.6deg); }
  .edge .dab + .dab { left: 48px; width: 24px; top: 16px; height: 4px; background: var(--c2); opacity: .4; transform: rotate(1.4deg); }
  @media (max-width: 899px) { .ft { padding: 8px 12px 12px; } }
  @media (min-width: 900px) { .m { padding-left: 0; padding-right: 0; } .wall { gap: 18px; padding-inline: 0; } .col { gap: 18px; } }
</style>
