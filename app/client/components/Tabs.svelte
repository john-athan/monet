<script lang="ts">
  // A strip of tabs that are pages of their own: links, the current one underlined in the colour of its room. The files on
  // the phone (FilePills), the parts of Audio. A strip wider than the screen scrolls and keeps the current tab in view.
  import Link from "./Link.svelte";
  type Tab = { path: string; label: string; room: string; on: boolean };
  let { label, tabs, wide = false }: { label: string; tabs: Tab[]; /** beside a page's title on the desktop: as wide as its words */ wide?: boolean } = $props();
  // Centre the active link, including after rotating a phone or resizing a window.
  function seen(el: HTMLElement) {
    const observer = new ResizeObserver(() => {
      const on = el.querySelector<HTMLElement>("[aria-current]");
      if (on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }
</script>
<nav aria-label={label} class:wide {@attach seen}>
  {#each tabs as t (t.path)}
    <Link href={t.path} style="--room:var({t.room})" aria-current={t.on ? "page" : undefined}>{t.label}</Link>
  {/each}
</nav>
<style>
  nav { position: relative; display: flex; padding: 4px 9px 0; gap: 5px; overflow-x: auto; scrollbar-width: none; box-shadow: inset 0 -1px var(--hairline); mask-image: linear-gradient(90deg, transparent, #000 14px, #000 calc(100% - 14px), transparent); }
  nav::-webkit-scrollbar { display: none; }
  nav :global(a) { flex: 1 0 auto; position: relative; min-height: 46px; display: inline-flex; align-items: center; justify-content: center; padding: 0 9px; color: var(--muted); font-size: 14px; font-weight: 550; white-space: nowrap; outline-offset: -3px; }
  nav :global(a:hover) { color: var(--ink); }
  nav :global(a[aria-current]) { color: var(--ink); font-weight: 680; }
  nav :global(a[aria-current])::after { content: ""; height: 3px; inset: auto 8px 0; position: absolute; background: var(--room); border-radius: var(--photo); }
  .wide { padding: 0; gap: 14px; mask-image: none; }
  @media (max-width: 899px) { .wide { padding-inline: 12px; } }
  .wide :global(a) { flex: none; min-height: 42px; padding: 0 4px; font-size: 15px; }
  .wide :global(a[aria-current])::after { inset-inline: 2px; }
</style>
