<script lang="ts">
  import { app, local } from "../lib/state.svelte";
  import { FILES, fileOf } from "../lib/nav";
  import Link from "./Link.svelte";
  const cur = $derived(fileOf(local()));
  const NAMES: Record<string, string> = { ablage: "Ordner", praesentationen: "Folien" };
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
{#if !app.wide}
  <nav aria-label="Dateien" {@attach seen}>
    {#each FILES as f (f.key)}
      <Link href={f.path} style="--room:var({f.room})" aria-current={f.key === cur ? "page" : undefined}>{NAMES[f.key] ?? f.label}</Link>
    {/each}
  </nav>
{/if}
<style>
  nav { position: relative; display: flex; padding: 4px 9px 0; gap: 5px; overflow-x: auto; scrollbar-width: none; box-shadow: inset 0 -1px var(--hairline); mask-image: linear-gradient(90deg, transparent, #000 14px, #000 calc(100% - 14px), transparent); }
  nav::-webkit-scrollbar { display: none; }
  nav :global(a) { flex: 1 0 auto; position: relative; min-height: 46px; display: inline-flex; align-items: center; justify-content: center; padding: 0 9px; color: var(--muted); font-size: 14px; font-weight: 550; white-space: nowrap; outline-offset: -3px; }
  nav :global(a[aria-current]) { color: var(--ink); font-weight: 680; }
  nav :global(a[aria-current])::after { content: ""; height: 3px; inset: auto 8px 0; position: absolute; background: var(--room); border-radius: var(--photo); }
</style>
