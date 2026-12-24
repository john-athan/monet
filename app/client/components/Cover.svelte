<script lang="ts">
  import Link from "./Link.svelte";
  import Pic from "./Pic.svelte";
  import Icon from "./Icon.svelte";
  import { count } from "../lib/format";
  import { coverUrl } from "../lib/files.svelte";
  let { href, name, n, cover, sub = "", files = 0, doc = null, album = false }: {
    href: string; name: string; n: number; cover: number | null; sub?: string; files?: number; doc?: number | null; album?: boolean;
  } = $props();
  const what = $derived([n || !files ? count(n, "Foto", "Fotos") : "", files ? count(files, "Datei", "Dateien") : ""].filter(Boolean).join(" · "));
</script>
<Link {href} class="cover">
  <span class="pic" class:album>
    {#if cover}
      <Pic id={cover} w={4} h={3} sizes="(min-width: 900px) 245px, 47vw" />
    {:else if doc}
      <img class="doc" src={coverUrl(doc)} alt="" loading="lazy" />
    {:else}
      <Icon name={album ? "alben" : "bild"} size={38} sw={1.4} />
    {/if}
  </span>
  <span class="text">
    <span class="name" title={name}>{name}</span>
    <span class="tnum count">{sub ? sub + " · " : ""}{what}</span>
  </span>
</Link>

<style>
  :global(a.cover) { display: flex; flex-direction: column; gap: 11px; min-width: 0; }
  .pic { position: relative; display: grid; place-items: center; aspect-ratio: 1.24; border-radius: var(--control); overflow: hidden; background: var(--surface-2); color: var(--muted); }
  .pic::after { content: ""; pointer-events: none; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--soft-edge); }
  .pic.album { aspect-ratio: 1.08; border-radius: var(--photo) var(--control) var(--control) var(--photo); box-shadow: 0 2px 0 var(--surface), 0 3px 0 var(--hairline), var(--lift); }
  .album::after { background: linear-gradient(90deg, #0002 0%, #fff2 1.2%, transparent 3.2%, #0001 5%, #0004 5.5%, #fff1 6%, transparent 7.5%); }
  .pic :global(img) { position: absolute; inset: 0; transition: transform .48s var(--ease); }
  :global(a.cover:hover) .pic :global(img) { transform: scale(1.05); }
  .doc { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
  .text { display: flex; flex-direction: column; gap: 4px; padding-left: 1px; line-height: 1.2; overflow-wrap: anywhere; }
  .name { font: var(--slant) 400 clamp(19px, 1.55vw, 24px)/1.14 var(--font-display); letter-spacing: var(--tracking); text-wrap: pretty; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .count { font-size: 13px; color: var(--muted); }
</style>
