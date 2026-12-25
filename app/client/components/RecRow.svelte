<script lang="ts">
  // One recording in the list: play it here, or open it to read it. Also one that is still on its way into the library.
  import type { Snippet } from "svelte";
  import type { DocSummary } from "../../shared/types";
  import { app, within } from "../lib/state.svelte";
  import { fileHref } from "../lib/files.svelte";
  import { duration } from "../lib/format";
  import { isCurrent, play, player, playFrom, toggle } from "../lib/player.svelte";
  import Link from "./Link.svelte";
  import Icon from "./Icon.svelte";
  import Wave from "./Wave.svelte";
  let { doc, title = doc?.title ?? "", peaks = doc?.rec?.peaks ?? [], ms = doc?.durationMs ?? 0, when, find = "", note, acts }: {
    doc?: DocSummary; title?: string; peaks?: number[]; ms?: number; when: string; /** opens at these words */ find?: string; /** in the place of the words */ note?: string; /** in the place of the play key */ acts?: Snippet;
  } = $props();
  const here = $derived(!!doc && isCurrent(doc.id)), going = $derived(here && player.playing);
  const at = $derived(here && player.dur ? player.pos / player.dur : 1);
  const words = $derived(note ?? (doc?.rec?.words || (doc?.state === "failed" ? "Lässt sich nicht abspielen" : doc?.rec?.heard === "wait" ? "Text folgt" : doc?.rec?.heard === "none" ? "Ohne Text" : "")));
  const dim = $derived(note != null || !doc?.rec?.words);
</script>
<li class="row" class:wide={app.wide} class:here>
  {#if acts}<span class="lead">{@render acts()}</span>
  {:else if doc}<button type="button" class="lead pp" disabled={doc.state !== "ok"} aria-label="{going ? "Pause" : "Abspielen"}: {title}" title={going ? "Pause" : "Abspielen"} onclick={() => (here ? toggle() : play([doc]))}><Icon name={going ? "pause" : "play"} size={20} /></button>{/if}
  <div class="txt">
    <b>{#if doc}<Link href={within(fileHref(doc, find), doc.owner ?? undefined)} raw class="open">{title}</Link>{:else}{title}{/if}</b>
    {#if words}<span class="wo" class:dim role={note != null ? "status" : undefined}>{words}</span>{/if}
  </div>
  <div class="wv"><Wave {peaks} {at} {ms} onseek={here && doc ? f => playFrom(doc, f * ms / 1000) : undefined} /></div>
  <span class="du tnum">{ms ? duration(ms) : ""}</span>
  <span class="wh tnum">{when}</span>
</li>
<style>
  .row { position: relative; display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; grid-template-areas: "p t d" "p v w"; align-items: center; gap: 6px 12px; padding: 13px 0; border-bottom: 1px solid var(--hairline); --room: var(--teich); }
  .lead { grid-area: p; align-self: start; display: grid; place-items: center; width: 44px; height: 44px; }
  .pp { position: relative; z-index: 1; padding: 0; border: 0; border-radius: 50%; background: color-mix(in srgb, var(--room) 16%, var(--surface)); color: var(--ink); }
  .pp:hover:not(:disabled), .here .pp { background: var(--ink); color: var(--on-ink); } .pp:disabled { opacity: .45; }
  .txt { grid-area: t; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  b { font-weight: 620; font-size: 16px; line-height: 1.3; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  /* the whole row opens the recording; what can be pressed lies above */
  .row :global(.open)::after { content: ""; position: absolute; inset: 0; border-radius: var(--control); }
  .row :global(.open:focus-visible) { outline: none; } .row :global(.open:focus-visible)::after { outline: 2px solid var(--water); outline-offset: 2px; }
  .wo { color: var(--ink); opacity: .78; font-size: 14px; line-height: 1.4; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  .dim { color: var(--muted); opacity: 1; }
  .wv { grid-area: v; height: 26px; max-width: 260px; } .here .wv { position: relative; z-index: 1; }
  .du { grid-area: d; align-self: start; padding-top: 2px; font-size: 13.5px; font-weight: 600; text-align: right; }
  .wh { grid-area: w; font-size: 12.5px; color: var(--muted); text-align: right; white-space: nowrap; }
  .wide { grid-template-columns: 44px minmax(0, 1fr) clamp(150px, 22vw, 300px) 52px 104px; grid-template-areas: "p t v d w"; gap: 0 18px; padding: 15px 10px; }
  .wide .lead { align-self: center; } .wide .wv { height: 34px; max-width: none; } .wide .du { align-self: center; padding: 0; } .wide .wh { font-size: 13px; }
  @media (hover: hover) { .wide:hover { background: linear-gradient(var(--tint), var(--tint)) no-repeat; border-radius: var(--control); } }
</style>
