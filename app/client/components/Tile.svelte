<script lang="ts">
  // One photo in a grid. A link to the viewer; in selection mode (or with Shift/Cmd) it toggles the selection instead.
  import type { ItemSummary } from "../../shared/types";
  import { go, sel, selectToggle, selectRange, within, member } from "../lib/state.svelte";
  import { duration, durationWords, shortDate } from "../lib/format";
  import Pic from "./Pic.svelte";
  import Icon from "./Icon.svelte";
  import { seen } from "../lib/motion";
  import { ground } from "../lib/ground";
  import { favorites } from "../lib/actions.svelte";
  let { item, sizes = "33vw", square = false, mark = true, covered = false, first = false }: { item: ItemSummary; sizes?: string; square?: boolean; mark?: boolean; covered?: boolean; first?: boolean } = $props();
  const on = $derived(sel.ids.has(item.id));
  const favorite = $derived(favorites.get(item.id) ?? item.favorite);
  // a photo of someone else (a search over the household) opens in their library, in their style
  const href = $derived(within(`/foto/${item.id}`, item.owner ?? undefined));
  const whose = $derived(item.owner ? member(item.owner)?.name ?? null : null);
  $effect(() => { seen.set(item.id, { r: item.w > 0 && item.h > 0 ? item.w / item.h : 0, color: item.color }); });
  const label = $derived([
    item.burst ? `${item.burst.count} Aufnahmen in Folge` : null,
    item.kind === "video" ? `Video, ${durationWords(item.durationMs ?? 0)}` : !item.burst ? "Foto" : null,
    shortDate(item.takenAt), whose ? `von ${whose}` : null, favorite ? "Favorit" : null, on ? "ausgewählt" : null,
  ].filter(Boolean).join(", "));
  function click(e: MouseEvent) {
    if (e.button !== 0 || e.altKey || (!mark && (e.shiftKey || e.ctrlKey || e.metaKey))) return;
    if (e.shiftKey && (sel.on || sel.anchor !== null)) { e.preventDefault(); selectRange(item.id); return; }
    if (e.metaKey || e.ctrlKey) { e.preventDefault(); selectToggle(item.id); return; }
    e.preventDefault();
    if (sel.on) { selectToggle(item.id); return; }
    ground(item.id); // start painting the viewer's ground while the click becomes a page
    go(href, false, undefined, true);
  }
  // a video plays itself, muted, while the mouse rests on it; the file is only fetched once the mouse is there
  let hover = $state(false), live = $state(false);
  const preview = $derived(hover && item.kind === "video" && !sel.on);
  $effect(() => { if (!preview) live = false; });
  function key(e: KeyboardEvent) { if (e.key === " " && mark) { e.preventDefault(); if (!e.repeat) selectToggle(item.id); } }
</script>
<div class="frame" class:on class:sel={sel.on}>
<a class="tile" class:on {href} inert={covered} data-item={covered ? undefined : ""} data-id={item.id} aria-keyshortcuts={mark ? "Space" : undefined} onclick={click} onkeydown={key} onpointerenter={e => { if (e.pointerType === "mouse") hover = true; }} onpointerleave={() => (hover = false)} style="background:{item.color}">
  <span class="sr">{label}</span>
  <Pic id={item.id} w={item.w} h={item.h} color={item.color} {sizes} {square} eager={first} />
  {#if preview}<video class="peek" class:live src="/media/{item.id}/o" muted autoplay loop playsinline disablepictureinpicture aria-hidden="true" tabindex="-1" onplaying={() => (live = true)}></video>{/if}
  {#if item.burst}<span aria-hidden="true" class="badge l tnum"><Icon name="folge" size={12} sw={2.2} />{item.burst.count}</span>{/if}
  {#if whose}<span aria-hidden="true" class="badge who">{whose}</span>{/if}
  {#if favorite}<span class="fav" class:low={!!whose}><Icon name="herz" size={18} /></span>{/if}
  {#if item.kind === "video"}<span aria-hidden="true" class="badge r tnum"><Icon name="play" size={10} />{duration(item.durationMs ?? 0)}</span>{/if}
</a>
  {#if mark}
    <button type="button" class="check" tabindex="-1" aria-label={on ? "Auswahl aufheben" : "Auswählen"} aria-pressed={on} onclick={e => { e.preventDefault(); e.stopPropagation(); e.shiftKey ? selectRange(item.id) : selectToggle(item.id); }}>
      {#if on}<Icon name="check" size={13} sw={3} />{/if}
    </button>
  {/if}
</div>
<style>
  .frame, .tile { position: relative; display: block; width: 100%; height: 100%; border-radius: var(--photo); }
  .tile { overflow: hidden; }
  .fav { position: absolute; top: 9px; right: 9px; display: grid; color: white; filter: drop-shadow(0 1px 3px #0009); }
  .fav.low { top: 32px; }
  .fav :global(svg) { fill: currentColor; }
  @media (hover: hover) { .tile:not(.on):hover :global(img) { transform: scale(1.035); } }
  /* Tupfer: chosen, the photo steps back into a mat of its own colour (the tile's background), a sun-coloured rim
     is painted round it and a dab of paint lands on the check */
  .tile :global(img) { transition: transform .36s var(--ease), border-radius .3s ease; }
  .tile.on :global(img) { transform: scale(.89); border-radius: var(--photo); }
  .tile::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--soft-edge); pointer-events: none; transition: box-shadow .2s ease; }
  .tile.on::after { box-shadow: inset 0 0 0 3px var(--sun); }
  .frame.on .check { animation: dab .347s cubic-bezier(.3,1.5,.5,1); isolation: isolate; }
  .frame.on .check::before { content: ""; position: absolute; inset: 0; border-radius: 42% 58% 61% 39% / 55% 38% 62% 45%; background: var(--sun); animation: splash .4s cubic-bezier(.2,.7,.3,1) both; pointer-events: none; z-index: -1; }
  .frame.sel:not(.on) .check { animation: bud .213s ease-out; }
  @keyframes dab { 0% { transform: scale(.3) rotate(-30deg); border-radius: 38% 62% 54% 46% / 58% 42% 58% 42%; } 60% { transform: scale(1.18) rotate(6deg); border-radius: 55% 45% 40% 60% / 45% 58% 42% 55%; } 100% { transform: none; border-radius: 50%; } }
  @keyframes splash { from { transform: scale(.6) rotate(0); opacity: .6; } to { transform: scale(2.6) rotate(40deg); opacity: 0; } }
  @keyframes bud { from { transform: scale(.4); opacity: 0; } }
  .peek { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity .2s ease; pointer-events: none; }
  .peek.live { opacity: 1; }
  .badge { position: absolute; bottom: 8px; display: inline-flex; align-items: center; gap: 5px; padding: 3px 7px; border-radius: var(--control); background: rgb(12 18 24 / .68); backdrop-filter: blur(7px); color: white; font-size: 11px; font-weight: 650; }
  .badge.l { left: 7px; } .badge.r { right: 7px; }
  .badge.who { max-width: calc(100% - 45px); overflow: hidden; white-space: nowrap; top: 8px; right: 8px; bottom: auto; }
  .check { position: absolute; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; display: grid; place-items: center; color: white; opacity: 0; top: 11px; left: 11px; background: rgb(10 17 26 / .25); box-shadow: 0 0 0 1.5px white, 0 1px 6px #0004; transition: opacity .16s, background .2s; }
  .check::after { content: ""; position: absolute; inset: -11px; }
  .frame:hover .check, .frame:focus-within .check, .frame.sel .check { opacity: 1; }
  .frame.on .check { opacity: 1; background: var(--sun); color: var(--deep); }
  @media (hover: none) { .frame:not(.sel) .check { display: none; } }
</style>
