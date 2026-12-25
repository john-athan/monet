<script lang="ts">
  // A recording in the viewer, made to be read: its title, its line, and what was said as a text. Without words from
  // somebody its title is the first sentence; emptying the field gives it back.
  import { untrack } from "svelte";
  import type { DocDetail, DocSummary } from "../../shared/types";
  import { toast } from "../lib/state.svelte";
  import { patchDoc } from "../lib/files.svelte";
  import { invalidateTimelines } from "../lib/stores.svelte";
  import { clock, duration, fullDate } from "../lib/format";
  import { isCurrent, play, player, playFrom, toggle } from "../lib/player.svelte";
  import TranscriptView from "./TranscriptView.svelte";
  import Icon from "./Icon.svelte";
  import Wave from "./Wave.svelte";
  let { detail, mine = false, mark = "", onchange }: { detail: DocDetail; mine?: boolean; mark?: string; onchange?: () => void } = $props();
  const me = $derived(detail as DocSummary), ms = $derived(detail.durationMs ?? 0);
  const here = $derived(isCurrent(detail.id)), going = $derived(here && player.playing);
  const from = (sec: number) => void playFrom(me, sec);

  // the title follows the recording until somebody types into it
  let title = $state(untrack(() => detail.title)), typing = $state(false);
  $effect(() => { const t = detail.title; if (!untrack(() => typing)) title = t; });
  async function save() {
    typing = false;
    const t = title.replace(/\s+/g, " ").trim();
    if (t === detail.title) { title = detail.title; return; }
    try { const d = await patchDoc(detail.id, { title: t || null }); title = d.title; invalidateTimelines(); onchange?.(); }
    catch (e: any) { title = detail.title; toast(e.message); }
  }
  function key(e: KeyboardEvent) {
    const el = e.currentTarget as HTMLElement;
    if (e.key === "Enter") { e.preventDefault(); el.blur(); }
    else if (e.key === "Escape") { e.stopPropagation(); title = detail.title; el.blur(); }
  }
</script>
<div class="v"><article>
  {#if mine}<textarea class="ti" rows="1" bind:value={title} aria-label="Titel" maxlength="200" spellcheck="false" onfocus={() => (typing = true)} onblur={save} onkeydown={key}></textarea>
  {:else}<h2 class="ti">{detail.title}</h2>{/if}
  <p class="wh tnum">{fullDate(detail.takenAt)}, {clock(detail.takenAt)} Uhr</p>
  <div class="pl">
    <button type="button" class="main" aria-label={going ? "Pause" : "Abspielen"} title={going ? "Pause" : "Abspielen"} onclick={() => (here ? toggle() : play([me]))}><Icon name={going ? "pause" : "play"} size={24} /></button>
    <div class="wv"><Wave peaks={detail.rec?.peaks ?? []} at={here && player.dur ? player.pos / player.dur : 1} {ms} onseek={f => from(f * ms / 1000)} /></div>
    <span class="du tnum">{here ? `${duration(player.pos * 1000)} / ` : ""}{duration(ms)}</span>
  </div>
  {#if detail.transcript?.segments.length}<TranscriptView transcript={detail.transcript} onseek={from} {mark} flow now={here ? player.pos * 1000 : -1} />
  {:else if detail.rec?.heard === "wait"}<p class="soon" role="status"><b>Text folgt</b>Dein Mac schreibt auf, was gesagt wird, sobald er wach ist. Das dauert meist wenige Minuten.</p>
  {:else}<p class="soon"><b>Ohne Text</b>In dieser Aufnahme war nichts zu verstehen.</p>{/if}
</article></div>
<style>
  .v { flex: 1; min-height: 0; overflow: auto; padding: clamp(26px, 6vh, 64px) max(20px, env(safe-area-inset-right)) 64px max(20px, env(safe-area-inset-left)); --room: var(--teich); }
  article { max-width: 680px; margin: 0 auto; display: flex; flex-direction: column; }
  .ti { width: calc(100% + 20px); margin: 0 -10px; padding: 4px 10px; border: 0; border-radius: var(--control); background: none; resize: none; field-sizing: content; overflow: hidden; color: var(--ink); font: 400 clamp(28px, 5.4vw, 42px)/1.14 var(--font-display); font-style: var(--slant); letter-spacing: var(--tracking); text-wrap: balance; overflow-wrap: anywhere; }
  textarea.ti:hover { background: var(--tint); }
  textarea.ti:focus { outline: none; background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--water), 0 0 0 3px var(--tint); }
  .wh { margin-top: 8px; color: var(--muted); font-size: 14.5px; }
  .pl { display: flex; align-items: center; gap: 16px; margin: 26px 0 34px; }
  .wv { flex: 1; min-width: 0; height: 64px; }
  .du { flex: none; font-size: 13.5px; color: var(--muted); }
  .main { flex: none; width: 56px; height: 56px; padding: 0; border: 0; border-radius: 28px; display: grid; place-items: center; background: var(--ink); color: var(--on-ink); } .main:hover { background: var(--water); }
  .soon { color: var(--muted); font-size: 15px; max-width: 46ch; text-wrap: pretty; } .soon b { display: block; margin-bottom: 4px; font: 400 22px/1.2 var(--font-display); color: var(--ink); }
  @media (max-width: 480px) { .pl { flex-wrap: wrap; gap: 8px 12px; } .wv { height: 52px; } .du { flex-basis: 100%; padding-left: 68px; } }
</style>
