<script lang="ts">
  // What is said in a recording or a video (docs/together.md, "Transcripts"): the text in segments, each with its time.
  // A click on a segment plays from there (`onseek`, in seconds). Folded to its first lines until opened.
  // A recording (`flow`) is read as a text: the times stand in the margin, a click on a sentence plays from there.
  import type { Transcript } from "../../shared/types";
  import { duration } from "../lib/format";
  import { passages, spokenAt } from "../lib/passages";
  let { transcript, onseek, compact = false, mark = "", flow = false, now = -1 }: { transcript: Transcript; onseek?: (sec: number) => void; compact?: boolean; mark?: string; /** as a text to read, in paragraphs, all of it */ flow?: boolean; /** ms that are playing: that passage is marked */ now?: number } = $props();
  let all = $state(false);
  const segs = $derived(transcript.segments);
  // the segments that hold the marked words: all of them shown, the first one scrolled to
  const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").replace(/\s+/g, " ").trim();
  const hit = $derived(mark ? new Set(segs.filter(s => fold(s.t).includes(fold(mark))).map(s => s.s)) : new Set<number>());
  $effect(() => { if (hit.size) all = true; });
  let list: HTMLElement | undefined = $state();
  $effect(() => { if (!hit.size || !(all || flow) || !list) return; requestAnimationFrame(() => list?.querySelector(".hit")?.scrollIntoView({ block: "center" })); });
  const text = $derived(flow ? passages(segs) : []);
  const said = $derived(flow && now >= 0 ? segs[spokenAt(segs, now)] : undefined);
  // selecting words to copy them is not a wish to hear them
  const hear = (s: { s: number }) => { if (!getSelection()?.toString()) onseek?.(s.s / 1000); };
  const shown = $derived(all || segs.length <= 6 ? segs : segs.slice(0, 6));
</script>
{#if flow}
  <section class="flow" class:seek={!!onseek} aria-label="Gesprochen" bind:this={list}>
    {#each text as p (p[0].s)}
      <div class="p"><button type="button" class="at tnum" aria-label="Ab {duration(p[0].s)} abspielen" disabled={!onseek} onclick={() => onseek?.(p[0].s / 1000)}>{duration(p[0].s)}</button>
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (the time beside it is the key) -->
        <p>{#each p as s (s.s)}<span class:hit={hit.has(s.s)} class:now={s === said} onclick={() => hear(s)}>{s.t}</span>{" "}{/each}</p></div>
    {/each}
  </section>
{:else}
<section class="tr" class:compact aria-label="Gesprochen">
  <h3>Gesprochen</h3>
  {#if !segs.length}<p class="m">Darin wird nichts gesprochen.</p>
  {:else}
    <ol bind:this={list}>
      {#each shown as s (s.s)}
        <li class:hit={hit.has(s.s)}><button type="button" onclick={() => onseek?.(s.s / 1000)} disabled={!onseek}><span class="at tnum">{duration(s.s)}</span><span class="t">{s.t}</span></button></li>
      {/each}
    </ol>
    {#if segs.length > shown.length}<button type="button" class="more" onclick={() => (all = true)}>Alles zeigen</button>{/if}
  {/if}
</section>
{/if}
<style>
  .flow { display: flex; flex-direction: column; gap: 1.1em; font-size: 17px; line-height: 1.62; }
  .p { display: grid; grid-template-columns: 46px minmax(0, 1fr); gap: 0 12px; } .p p { text-wrap: pretty; overflow-wrap: anywhere; }
  .p .at { align-self: start; min-height: 28px; padding: 0; border: 0; border-radius: 6px; background: none; text-align: left; font-size: 13px; line-height: 28px; } .p .at:hover:not(:disabled) { text-decoration: underline; }
  .p span { border-radius: 4px; box-decoration-break: clone; -webkit-box-decoration-break: clone; transition: background-color .2s; }
  .seek span { cursor: pointer; } @media (hover: hover) { .seek span:hover { background: var(--surface-2); } }
  .flow span.now { background: var(--tint); box-shadow: 0 0 0 3px var(--tint); }
  .flow span.hit { background: rgb(255 214 0 / .3); }
  @media (max-width: 480px) { .p { grid-template-columns: 1fr; } .p .at { min-height: 24px; line-height: 24px; } }
  .tr { width: 100%; max-width: 620px; display: flex; flex-direction: column; gap: 6px; }
  h3 { font-size: 13px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
  ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  li button { width: 100%; display: grid; grid-template-columns: 52px minmax(0, 1fr); gap: 10px; padding: 7px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink); text-align: left; font: inherit; font-size: 15px; line-height: 1.4; cursor: pointer; }
  li button:hover:not(:disabled) { background: var(--surface-2); }
  li button:disabled { cursor: default; }
  .hit button { background: rgb(255 214 0 / .3); }
  .at { color: var(--water); font-size: 13px; font-weight: 650; padding-top: 2px; }
  .compact li button { font-size: 14px; padding: 5px 6px; }
  .m { color: var(--muted); }
  .more { align-self: flex-start; min-height: 36px; padding: 0 14px; border: 0; border-radius: 18px; background: var(--surface-2); font: inherit; font-size: 14px; font-weight: 650; cursor: pointer; }
</style>
