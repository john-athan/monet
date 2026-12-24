<script lang="ts">
  // A file as a card: the cover (or, while it is being made or failed, the sign of its format), the title, format and date.
  import type { DocSummary } from "../../shared/types";
  import { within } from "../lib/state.svelte";
  import { KINDS, coverUrl, dayLabel, fileHref, fileSign } from "../lib/files.svelte";
  import { duration } from "../lib/format";
  import Link from "./Link.svelte";
  import CoverArt from "./CoverArt.svelte";
  import Pick from "./Pick.svelte";
  import Icon from "./Icon.svelte";
  // a stack (docs/together.md) is a small pile with its count; a click fans it out (`onopen`), its files carry `stackOf`
  let { doc, selectable = false, selected = false, ontoggle, stackOf = null, onopen, onclose, find = "" }: { doc: DocSummary; selectable?: boolean; selected?: boolean; ontoggle?: () => void;
    stackOf?: number | null; onopen?: () => void; onclose?: () => void; /** words the viewer finds and jumps to (a mention, a search) */ find?: string } = $props();
  const pile = $derived(!!doc.stack && stackOf == null && !!onopen);
  function click(e: MouseEvent) {
    if (!pile || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); e.stopPropagation(); onopen!();
  }
  // a file of someone else (a search over the household) opens in their library
  const href = $derived(within(fileHref(doc, find), doc.owner ?? undefined));
  // Books and notes have their own proportions. Documents share a shelf height regardless of page size.
  const own = $derived(doc.kind === "book" || doc.kind === "audio" || doc.kind === "note" || doc.kind === "other");
  const standard = $derived(!own);
  const ratio = $derived(doc.kind === "book" ? 2 / 3 : doc.kind === "note" ? 3 / 4 : standard ? 5 / 4 : 1);
  // the second line: a book its author, a track its artist and length, the rest format and date
  const line = $derived(doc.kind === "book" ? doc.by || "Buch" : doc.kind === "audio" ? [doc.by, doc.durationMs ? duration(doc.durationMs) : ""].filter(Boolean).join(" · ") || fileSign(doc.format) : doc.kind === "note" ? `Notiz · ${dayLabel(doc.modifiedAt)}` : `${fileSign(doc.format)} · ${dayLabel(doc.modifiedAt)}`);
  let broken = $state(false);
  const shown = $derived(doc.state === "ok" && !broken);
  const room = $derived(KINDS[doc.kind].room);
</script>
<div class="card" class:on={selected} class:pile data-doc={doc.id} data-stack={stackOf ?? undefined} onclickcapture={click}>
  <Link {href} raw class="a" title={doc.title} inert={selectable}>
    <span class="pic" aria-hidden="true" class:standard style="aspect-ratio:{ratio};--room:var({room})">
      {#if pile}<span class="badge tnum"><Icon name="folge" size={12} sw={2.2} />{doc.stack!.count}</span>{/if}
      {#if own}<CoverArt {doc} />
      {:else if shown}<img src={coverUrl(doc.id)} width={doc.w > 0 ? doc.w : 3} height={doc.h > 0 ? doc.h : 4} alt="" loading="lazy" decoding="async" draggable="false" onerror={() => (broken = true)} />
      {:else}
        <span class="sign"><b>{fileSign(doc.format)}</b>{#if doc.state === "pending"}<span>Wird aufbereitet</span>{/if}</span>
        <span aria-hidden="true" class="dab" style="background:var({room})"></span>
      {/if}
    </span>
    <span class="t">{doc.title}</span>
    <span class="s tnum">{line}</span>
    {#if pile}<span class="sr">Stapel mit {doc.stack!.count} Dateien</span>{/if}
  </Link>
  {#if selectable}<Pick on={selected} ontoggle={() => ontoggle?.()} label={doc.title} />{/if}
  {#if stackOf === doc.id && onclose}<button type="button" class="fold" aria-label="Stapel zusammenlegen" title="Zusammenlegen" onclick={onclose}><Icon name="folge" size={14} sw={2.2} /></button>{/if}
</div>
<style>
  .card { position: relative; min-width: 0; border-radius: var(--photo); }
  /* a pile: two sheets peek out behind the cover, up and to the right */
  .pile .pic { box-shadow: inset 0 0 0 1px var(--rule), 5px -5px 0 -1px var(--surface), 5px -5px 0 0 var(--rule), 10px -10px 0 -2px var(--surface-2), 10px -10px 0 -1px var(--rule); }
  .badge { position: absolute; z-index: 2; right: 6px; bottom: 6px; display: inline-flex; align-items: center; gap: 3px; padding: 2px 6px 2px 4px; border-radius: 9px; background: var(--veil); color: #FBF8F2; font-size: 11px; font-weight: 650; }
  .fold { position: absolute; z-index: 2; top: 6px; right: 6px; width: 30px; height: 30px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 15px; background: var(--veil); color: #FBF8F2; cursor: pointer; }
  .card :global(.a) { display: flex; flex-direction: column; gap: 4px; min-width: 0; border-radius: inherit; }
  .pic { position: relative; display: block; width: 100%; border-radius: var(--photo); overflow: hidden; margin-bottom: 6px; background: var(--surface-2); box-shadow: var(--lift); transition: transform .24s var(--ease); }
  .pic::after { content: ""; pointer-events: none; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--hairline); }
  .standard { background: color-mix(in srgb, var(--room) 11%, var(--paper)); }
  .standard img { max-height: 100%; height: auto; box-shadow: 0 0 0 1px var(--soft-edge), var(--lift); position: absolute; top: 9%; left: 9%; width: 82%; object-position: top; }
  @media (hover: hover) { .card:hover .pic { transform: translateY(-3px); } }
  img { display: block; width: 100%; height: 100%; object-fit: cover; background: var(--surface); }
  .sign { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; color: var(--muted); }
  .sign b { font-family: var(--font-display); font-size: 26px; font-weight: 400; letter-spacing: .02em; }
  .sign span { font-size: 11.5px; }
  .dab { position: absolute; left: 22%; right: 22%; bottom: 14%; height: 6px; border-radius: 3px; opacity: .55; transform: rotate(-3deg); }
  .t { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font-weight: 620; font-size: 15px; line-height: 1.25; }
  .s { font-size: 12.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
