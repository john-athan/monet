<script lang="ts" module>
  /** The server's three copies: s is a 256 px square crop, m 720 px on the long side, l 2048 px. */
  export const M = 720, L = 2048, S = 256;
  /** The width of a copy of a w x h picture whose long side is `long`. */
  const wid = (w: number, h: number, long: number) => Math.max(1, Math.round(long * Math.min(1, w / h)));
  export function srcsetFor(id: number, w: number, h: number, square: boolean): string {
    // The small server copy is cropped. Only offer it to a square slot.
    const short = Math.min(w, h), long = Math.max(w, h);
    const m = square ? wid(short, long, M) : wid(w, h, M);
    const l = square ? wid(short, long, L) : wid(w, h, L);
    const candidates = [];
    if (square) candidates.push(`/media/${id}/s ${S}w`);
    if (!square || m > S) candidates.push(`/media/${id}/m ${m}w`);
    if (l > (square ? Math.max(S, m) : m)) candidates.push(`/media/${id}/l ${l}w`);
    return candidates.join(", ");
  }
</script>
<script lang="ts">
  import Icon from "./Icon.svelte";
  import { settle } from "../lib/motion";
  // A photo from the server: width and height in the markup (no layout shift), lazy, the colour of the picture behind it.
  let { id, w, h, color = "var(--surface-2)", alt = "", sizes = "100vw", square = false, eager = false, fit = "cover", cls = "" }: {
    id: number; w: number; h: number; color?: string; alt?: string; sizes?: string; square?: boolean; eager?: boolean; fit?: "cover" | "contain"; cls?: string;
  } = $props();
  const wd = $derived(w > 0 ? w : 4), ht = $derived(h > 0 ? h : 3);
  let retry = $state<number | null>(null), broken = $state<number | null>(null);
  function fallback(e: Event) {
    const src = (e.currentTarget as HTMLImageElement).currentSrc;
    if (retry !== id && !src.endsWith("/m")) retry = id;
    else broken = id;
  }
</script>
{#if broken === id}
  <span class="missing" role="img" aria-label="Vorschau nicht verfügbar" title="Vorschau nicht verfügbar"><Icon name="fotos" size={22} /></span>
{:else}
<img {@attach settle} onerror={fallback} class={cls} src="/media/{id}/m" srcset={retry === id ? undefined : srcsetFor(id, wd, ht, square)} {sizes} width={wd} height={ht} {alt} loading={eager ? "eager" : "lazy"} decoding="async" draggable="false" style="background:{color};object-fit:{fit}" />
{/if}
<style>
  .missing { display: grid; width: 100%; height: 100%; place-items: center; background: var(--surface-2); color: var(--muted); }
  img { display: block; width: 100%; height: 100%; }
</style>
