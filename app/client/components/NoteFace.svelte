<script lang="ts">
  // What a note looks like from outside: its first photos, its first lines, its boxes. On the wall of notes it is the paper
  // itself (`big`, boxes can be ticked), on a card or a tile it fills the box it is given.
  import type { DocSummary } from "../../shared/types";
  import NoteLook from "./NoteLook.svelte";
  import Pic from "./Pic.svelte";
  let { doc, big = false, ontick }: { doc: Pick<DocSummary, "id" | "title" | "note">; big?: boolean; ontick?: (n: number, text: string, done: boolean) => void } = $props();
  const p = $derived(doc.note);
  // a title nobody gave is the first line itself, set larger, unless that line is a box or an item
  // (a long one stays a text: as a title it would be cut)
  const first = $derived(p && !p.titled && (p.lines[0]?.k === "p" || p.lines[0]?.k === "h") && p.lines[0].t.length <= doc.title.length ? p.lines[0] : null);
  const lines = $derived(p ? (first ? p.lines.slice(1) : p.lines) : []);
  const head = $derived(first ? doc.title : p?.titled ? doc.title : "");
  const photos = $derived((p?.photos ?? []).slice(0, big ? 3 : 1));
  const ratio = (x: { w: number; h: number }) => Math.min(2.4, Math.max(0.6, (x.w || 4) / (x.h || 3)));
</script>
<NoteLook />
<span class="nf" class:big>
  {#if photos.length}
    <span class="phs" class:alone={!lines.length && !head} style={big ? `aspect-ratio:${Math.min(3.2, Math.max(0.8, photos.reduce((s, x) => s + ratio(x), 0)))}` : ""}>
      {#each photos as x (x.id)}<span style="flex:{ratio(x) * 10} 1 0"><Pic id={x.id} w={x.w} h={x.h} color={x.color} sizes={big ? "(min-width: 900px) 280px, 46vw" : "160px"} /></span>{/each}
    </span>
  {/if}
  <span class="tx">
    {#if head}<span class="hd">{head}</span>{/if}
    {#each lines as l, i (i)}
      {#if l.k === "todo"}
        {#if ontick}
          <button type="button" class="ln todo" class:done={l.done} role="checkbox" aria-checked={!!l.done} style="--d:{l.d ?? 0}" onclick={e => { e.preventDefault(); e.stopPropagation(); ontick(l.n!, l.t, !l.done); }}><span class="tick" aria-hidden="true"></span><span class="w">{l.t}</span></button>
        {:else}<span class="ln todo" class:done={l.done} style="--d:{l.d ?? 0}"><span class="tick" aria-hidden="true"></span><span class="w">{l.t}</span></span>{/if}
      {:else}<span class="ln {l.k}" style="--d:{l.d ?? 0}" data-n={l.k === "ol" ? `${l.n}.` : undefined}>{l.t}</span>{/if}
    {/each}
    {#if !head && !lines.length && !photos.length}<span class="ln leer">{big ? "Leere Notiz" : ""}</span>{/if}
  </span>
</span>
<style>
  .nf { position: absolute; inset: 0; display: flex; flex-direction: column; overflow: hidden; container-type: inline-size; background: var(--surface); color: var(--ink); text-align: left; }
  .phs { flex: none; display: flex; gap: 2px; height: 42%; overflow: hidden; } .phs > span { display: block; min-width: 0; height: 100%; }
  .phs.alone { height: 100%; }
  .tx { display: flex; flex-direction: column; min-height: 0; padding: 8cqw 9cqw; gap: 1.5cqw; font-size: clamp(8px, 7.2cqw, 13px); line-height: 1.35; overflow: hidden; -webkit-mask: linear-gradient(#000 78%, transparent); mask: linear-gradient(#000 78%, transparent); }
  .hd { font-family: var(--font-display); font-size: 1.55em; letter-spacing: var(--tracking); font-style: var(--slant); line-height: 1.12; margin-bottom: .18em; overflow-wrap: anywhere; }
  .ln { display: block; padding-left: calc(var(--d, 0) * 1.2em); overflow-wrap: anywhere; }
  .h { font-family: var(--font-display); font-size: 1.2em; line-height: 1.2; }
  .ul, .ol { position: relative; padding-left: calc(1.15em + var(--d, 0) * 1.2em); }
  .ul::before { content: ""; position: absolute; left: calc(.3em + var(--d, 0) * 1.2em); top: .55em; width: .32em; height: .32em; border-radius: 50%; background: var(--sun); }
  .ol::before { content: attr(data-n); position: absolute; left: calc(var(--d, 0) * 1.2em); color: var(--muted); font-size: .92em; }
  .quote { padding-left: .7em; box-shadow: inset 2px 0 0 var(--atelier); color: var(--muted); }
  .card { color: var(--water); } .hd + .h { margin-top: 0; }
  .leer { color: var(--muted); }
  .todo { display: flex; align-items: flex-start; gap: .5em; width: 100%; text-align: left; }
  .tick { flex: none; width: 1.02em; height: 1.02em; margin-top: .16em; }
  .w { min-width: 0; }
  /* on the wall the paper is as tall as what is on it */
  .big { position: static; container-type: normal; background: none; }
  .big .phs { height: auto; }
  .big .tx { padding: 17px 18px 6px; gap: 4px; font-size: 15px; line-height: 1.5; -webkit-mask: none; mask: none; }
  .big .hd { font-size: 25px; line-height: 1.12; margin-bottom: 4px; }
  .big .ln { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; overflow: hidden; }
  .big .h { margin-top: 7px; } .big .hd + .h { margin-top: 0; }
  .big .ul::before { left: calc(5px + var(--d, 0) * 1.2em); top: 8px; width: 5px; height: 5px; }
  .big .todo { display: flex; overflow: visible; }
  .big button.todo { position: relative; border: 0; background: transparent; padding-top: 3px; padding-bottom: 3px; padding-right: 0; margin: -1px 0; font: inherit; color: inherit; }
  .big .tick { width: 17px; height: 17px; margin-top: 1.5px; }
  @media (max-width: 899px) { .big .tx { padding: 12px 12px 4px; font-size: 14px; } .big .hd { font-size: 20px; } .big button.todo { padding-top: 5px; padding-bottom: 5px; } }
</style>
