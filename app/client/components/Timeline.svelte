<script lang="ts">
  // The timeline as day sections. Only the days near the viewport are in the DOM; the rest is known by its height
  // (lib/layout.ts), so the page is as tall as the whole library and the scrollbar and the band stay honest.
  import type { TimelineDay } from "../../shared/types";
  import { layoutDays, dayAt, visibleRange, PHONE, WIDE } from "../lib/layout";
  import { light, sel, selectEnd } from "../lib/state.svelte";
  import { count } from "../lib/format";
  import Icon from "./Icon.svelte";
  import Tile from "./Tile.svelte";
  import DocTile from "./DocTile.svelte";
  import WaitingTile from "./WaitingTile.svelte";
  import { isWaiting } from "../lib/waiting";
  import type { DocSummary } from "../../shared/types";
  // files stand after the photos of their day (docs/together.md); `open` is the stack fanned out, its files carry `stackOf`
  let { days, wide, onpos, onend, open = null, onstack, onfold }: { days: (TimelineDay & { docs: (DocSummary & { stackOf?: number })[] })[]; wide: boolean; onpos?: (date: string) => void; onend?: () => void;
    open?: number | null; onstack?: (id: number) => void; onfold?: () => void } = $props();
  /** the box of a file in the layout: a page stands upright, slides lie, books and records are their own shape */
  const box = (d: DocSummary) => d.kind === "book" ? { w: 2, h: 3 } : d.kind === "audio" || d.kind === "other" ? { w: 1, h: 1 } : d.kind === "note" ? { w: 3, h: 4 } : d.kind === "sheet" ? { w: 4, h: 3 } : d.w > 0 && d.h > 0 ? { w: d.w, h: d.h } : { w: 3, h: 4 };
  const boxes = $derived(days.map(d => ({ items: [...d.items, ...(d.docs ?? []).map(box)] })));

  function choose(items: TimelineDay["items"], picked: boolean) {
    for (const it of items) picked ? sel.ids.delete(it.id) : sel.ids.add(it.id);
    if (!sel.ids.size) selectEnd();
    else { sel.on = true; sel.anchor = picked ? null : items.at(-1)!.id; }
  }

  // A pair at the end can fill the row. Give a landscape more room next to a portrait.
  function span(d: TimelineDay, k: number) {
    const n = d.items.length;
    if (d.docs?.length || n % 3 !== 2 || k < n - 2) return 2;
    const a = d.items[n - 2], b = d.items[n - 1];
    if (a.w * b.h > b.w * a.h * 1.5) return k === n - 2 ? 4 : 2;
    if (b.w * a.h > a.w * b.h * 1.5) return k === n - 1 ? 4 : 2;
    return 3;
  }

  let host: HTMLElement | undefined = $state();
  let width = $state(0), y0 = $state(0), vh = $state(innerHeight), hostTop = $state(0), inset = $state(0);
  const lay = $derived(layoutDays(boxes, width, wide));
  const range = $derived(visibleRange(lay, y0 - hostTop, y0 - hostTop + vh, vh * 1.2));
  const shown = $derived(days.slice(range[0], range[1]).map((d, k) => ({ d, i: range[0] + k })));

  function measure() {
    if (!host) return;
    y0 = scrollY; vh = innerHeight; hostTop = host.getBoundingClientRect().top + scrollY;
  }
  function resize() {
    if (!host) return;
    width = host.clientWidth;
    inset = wide ? parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0 : 0;
    measure();
  }
  let raf = 0;
  const onscroll = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; measure(); }); };
  $effect(() => {
    if (!host) return;
    let measureFrame = 0;
    const ro = new ResizeObserver(() => {
      if (!measureFrame) measureFrame = requestAnimationFrame(() => { measureFrame = 0; resize(); });
    });
    ro.observe(host); ro.observe(host.closest("main") ?? host); resize();
    addEventListener("scroll", onscroll, { passive: true }); addEventListener("resize", resize); addEventListener("monet-measure", resize);
    return () => { ro.disconnect(); cancelAnimationFrame(measureFrame); cancelAnimationFrame(raf); removeEventListener("scroll", onscroll); removeEventListener("resize", resize); removeEventListener("monet-measure", resize); };
  });
  // which day is at the top of the screen, and whether the end is near
  $effect(() => {
    if (!days.length) return;
    const i = dayAt(lay, y0 - hostTop + inset + (wide ? WIDE.head : PHONE.head));
    if (i >= 0) onpos?.(days[i].date);
    if (y0 + vh * 2.5 > hostTop + lay.total) onend?.();
  });

  export function scrollToDay(i: number) {
    resize();
    scrollTo({ top: hostTop - inset + (lay.days[i]?.top ?? 0), behavior: "auto" });
    measure();
  }
  export const dayCount = () => days.length;
</script>

<div class="tl" class:wide bind:this={host} style="height:{lay.total}px;--gap:{wide ? WIDE.gap : PHONE.gap}px">
  {#each shown as { d, i } (d.date)}
    {@const L = lay.days[i]}
    <section class="day" data-flip={d.date} aria-label={d.title} style="top:{L.top}px;height:{L.height}px">
      <div class="head" style="height:{wide ? WIDE.head : PHONE.head}px">
        <div class="caption">
          <h2 title={d.title}>{d.title}</h2>
          {#if d.place}<span class="place" title={d.place} style="--sign:{light() === 'nacht' ? d.signNight : d.sign}"><Icon name="ort" size={14} /><span>{d.place}</span></span>{/if}
        </div>
        <span class="rule"></span>
        {#if d.items.length}
          {#if wide && d.docs.length}<span class="files tnum">{count(d.docs.length, "Datei", "Dateien")}</span>{/if}
          {@const own = d.items.filter(it => !isWaiting(it))}
          {@const picked = sel.on && own.length > 0 && own.every(it => sel.ids.has(it.id))}
          {@const n = count(d.items.length, "Foto", "Fotos")}
          {#if !own.length}<span class="files tnum">{n}</span>{:else}
          <button type="button" class="choose" aria-pressed={picked} title={picked ? "Auswahl für diesen Tag aufheben" : "Alle Fotos dieses Tages auswählen"}
            aria-label="{n}, {d.title}: {picked ? 'Auswahl aufheben' : 'auswählen'}" onclick={() => choose(own, picked)}>
            {#if wide}<span class="tnum">{n}</span>{/if}
            <span class="tick" class:show={sel.on}>{#if picked}<Icon name="check" size={14} sw={2.5} />{/if}</span>
          </button>{/if}
        {:else}
          <span class="files tnum">{count(d.docs.length, "Datei", "Dateien")}</span>
        {/if}
      </div>
      {#if wide}
        {#each L.rows ?? [] as r}
          <div class="row" style="height:{r.h}px">
            {#each r.tiles as t (t.i < d.items.length ? d.items[t.i].id : -d.docs[t.i - d.items.length].id)}
              <div style="width:{t.w}px;height:{r.h}px">
                {#if t.i < d.items.length}{@const it = d.items[t.i]}{#if isWaiting(it)}<WaitingTile item={it} />{:else}<Tile item={it} sizes="{Math.round(t.w)}px" first={i === 0} />{/if}
                {:else}{@const f = d.docs[t.i - d.items.length]}<DocTile doc={f} stackOf={f.stackOf ?? null} onopen={() => onstack?.(f.id)} onclose={open === f.id ? onfold : undefined} />{/if}
              </div>
            {/each}
          </div>
        {/each}
      {:else}
        <div class="grid" style="grid-auto-rows:{L.cell}px">
          {#each d.items as it, k (it.id)}
            {@const cols = span(d, k)}
            <div style="grid-column:span {cols}">{#if isWaiting(it)}<WaitingTile item={it} />{:else}<Tile item={it} square={cols === 2} sizes="{Math.ceil(cols * 100 / 6)}vw" first={i === 0 && k < 6} />{/if}</div>
          {/each}
          {#each d.docs ?? [] as f (-f.id)}<div><DocTile doc={f} square stackOf={f.stackOf ?? null} onopen={() => onstack?.(f.id)} onclose={open === f.id ? onfold : undefined} /></div>{/each}
        </div>
      {/if}
    </section>
  {/each}
</div>

<style>
  .tl { position: relative; }
  .day { position: absolute; left: 0; right: 0; }
  .head,.caption,.place,.choose { display: flex; align-items: center; }
  .head { gap: 10px; padding: 4px 0 0 6px; }
  .caption { min-width: 0; gap: 2px; flex-direction: column; align-items: flex-start; }
  h2,.place span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
  h2 { font-size: clamp(17px, 5vw, 23px); line-height: 1.22; }
  .place { min-width: 0; max-width: 100%; font-size: 12px; color: var(--muted); gap: 4px; }
  .place :global(svg) { flex-shrink: 0; color: var(--sign); }
  .rule { flex: 1; }
  .choose,.files { flex: none; font-size: 12.5px; font-weight: 500; color: var(--muted); }
  .choose { padding: 0; min-height: 44px; min-width: 40px; justify-content: center; gap: 9px; border: 0; background: transparent; }
  .tick { width: 19px; height: 19px; border-radius: 50%; display: grid; place-items: center; box-shadow: inset 0 0 0 1.5px color-mix(in srgb,var(--muted) 55%,transparent); }
  .choose:is(:hover,[aria-pressed=true]),.tick.show { color: var(--water); }
  .choose:hover .tick,.tick.show { box-shadow: inset 0 0 0 1.5px var(--water); background: var(--water-soft); }
  .choose[aria-pressed=true] .tick { background: var(--water); color: var(--on-ink); }
  .grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: var(--gap); }
  .grid > div { grid-column: span 2; min-width: 0; min-height: 0; }
  .wide .head { padding: 9px 0 0; gap: 18px; }
  .wide .caption { flex-direction: row; align-items: center; gap: 15px; }
  .wide h2 { font-size: clamp(24px, 2.15vw, 33px); flex-shrink: 0; }
  .wide .place { font-size: 13.5px; gap: 5px; padding-top: 4px; }
  .wide .rule { height: 1px; min-width: 12px; background: var(--rule); }
  .row { display: flex; gap: var(--gap); margin-bottom: var(--gap); }
  .row:last-child { margin-bottom: 0; }
  .row > div { flex: none; }
</style>
