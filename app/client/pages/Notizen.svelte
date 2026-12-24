<script lang="ts">
  // Notizen: every note a paper on the wall, the last changed first. Boxes are ticked right here.
  import { onMount, untrack } from "svelte";
  import type { DocSummary } from "../../shared/types";
  import { app, viewing, within } from "../lib/state.svelte";
  import { KINDS, dayLabel, onUploaded } from "../lib/files.svelte";
  import { loadWall, moreWall, newNote, tickNote, wall } from "../lib/notes.svelte";
  import { ago, count, num } from "../lib/format";
  import PageHead from "../components/PageHead.svelte";
  import FilePills from "../components/FilePills.svelte";
  import NoteFace from "../components/NoteFace.svelte";
  import Link from "../components/Link.svelte";
  import Icon from "../components/Icon.svelte";
  import Loading from "../components/Loading.svelte";
  const mine = $derived(viewing() == null);
  let q = $state(wall.q), width = $state(0), busy = $state(false);
  onMount(() => { loadWall(); });
  onUploaded(() => loadWall()); // a deleted note that came back
  $effect(() => { const v = q.trim(); if (v === untrack(() => wall.q)) return; const t = setTimeout(() => loadWall(v), 220); return () => clearTimeout(t); });

  // papers of different height: each goes under the shortest column, so the newest stay on top from left to right
  const cols = $derived(width ? Math.max(2, Math.floor((width + 16) / 268)) : 0);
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
  async function tick(d: DocSummary, n: number, text: string, done: boolean) {
    const i = wall.docs.findIndex(x => x.id === d.id), before = wall.docs[i];
    // ticked at once; the server's answer or the old state follows. The paper stays where it hangs.
    wall.docs[i] = { ...before, note: { ...before.note!, done: before.note!.done + (done ? 1 : -1), lines: before.note!.lines.map(l => l.k === "todo" && l.n === n ? { ...l, done } : l) } };
    const r = await tickNote(d, n, text, done), at = wall.docs.findIndex(x => x.id === d.id);
    if (at >= 0) wall.docs[at] = r ?? before;
  }
  let end: HTMLElement | undefined = $state();
  $effect(() => { if (!end) return; const o = new IntersectionObserver(x => { if (x[0].isIntersecting) moreWall(); }, { rootMargin: "800px" }); o.observe(end); return () => o.disconnect(); });
  async function make() { busy = true; await newNote(); busy = false; }
  const when = (ms: number) => Date.now() - ms < 86400_000 ? ago(ms) : dayLabel(ms);
</script>
<FilePills />
<PageHead title="Notizen" room={KINDS.note.room} sub={wall.loaded && wall.docs.length && !wall.q ? (wall.next ? `Mehr als ${num(wall.docs.length)} Notizen` : count(wall.docs.length, "Notiz", "Notizen")) : ""}>
  {#if mine}<button type="button" class="pill new" disabled={busy} onclick={make}><Icon name="plus" size={18} sw={2.1} />Neue Notiz</button>{/if}
</PageHead>
<div class="bar"><input type="search" bind:value={q} placeholder="Notizen durchsuchen" aria-label="Notizen durchsuchen" /></div>
{#if wall.error}<p class="m" role="alert">{wall.error}</p>{/if}
{#if !wall.loaded}<Loading text="Die Notizen kommen" />
{:else if !wall.docs.length && !wall.error}
  {#if wall.q}<p class="m">Zu „{wall.q}“ gibt es keine Notiz.</p>
  {:else}
    <div class="none">
      <p class="big">{mine ? "Noch steht hier nichts." : "Hier gibt es noch keine Notizen."}</p>
      {#if mine}<p>Platz für Texte, Checklisten und Fotos, mit Verweisen auf Personen, Orte, Alben und Dateien.</p>{/if}
    </div>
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
  .new { height: 44px; padding: 0 18px 0 14px; display: inline-flex; align-items: center; gap: 8px; border: 0; border-radius: 22px; background: var(--ink); color: var(--on-ink); font-weight: 650; }
  .new:hover { background: var(--water); } .new:disabled { opacity: .5; }
  .bar { padding: 6px 14px 0; max-width: 520px; }
  input { width: 100%; height: 46px; padding: 0 14px; border: 0; border-radius: 12px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule); font-size: 16px; }
  input:focus { box-shadow: inset 0 0 0 1.5px var(--water); }
  .m { padding: 18px 14px; color: var(--muted); }
  .none { padding: 40px 18px; max-width: 460px; color: var(--muted); } .none .big { font-family: var(--font-display); font-size: 28px; line-height: 1.15; color: var(--ink); margin-bottom: 8px; }
  .wall { display: flex; gap: 10px; padding: 16px 14px 40px; align-items: flex-start; }
  .col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .nw { position: relative; min-width: 0; overflow: hidden; border-radius: 16px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule), 0 8px 20px -16px rgb(34 48 94 / .45); transition: transform .25s cubic-bezier(.3,1.3,.5,1); }
  .nw :global(.cover) { position: absolute; inset: 0; z-index: 0; border-radius: inherit; }
  .nw :global(.nf) { pointer-events: none; } .nw :global(.nf button) { pointer-events: auto; cursor: pointer; }
  .nw:hover { transform: translateY(-2px); }
  .nw :global(.nf), .ft { position: relative; z-index: 1; }
  .ft { pointer-events: none; display: flex; gap: 0; padding: 6px 16px 12px; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; }
  .ft span { white-space: pre; overflow: hidden; text-overflow: ellipsis; } .n { flex: none; margin-left: auto; padding-left: 8px; font-weight: 650; }
  /* a paper without a photo is held to the wall with two strokes of its colour */
  .edge { position: relative; display: block; height: 16px; margin-bottom: -8px; }
  .edge .dab { height: 7px; background: var(--c1); opacity: .6; left: 14px; width: 42%; top: 9px; transform: rotate(-1.6deg); }
  .edge .dab + .dab { left: 34%; width: 30%; top: 12px; height: 5px; background: var(--c2); opacity: .4; transform: rotate(1.4deg); }
  @media (max-width: 899px) { .ft { padding: 4px 12px 10px; } }
  @media (min-width: 900px) { .bar, .m, .none { padding-left: 0; padding-right: 0; } .wall { gap: 16px; padding-left: 0; padding-right: 0; } .col { gap: 16px; } }
</style>
