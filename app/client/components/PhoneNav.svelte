<script lang="ts">
  import { SECTIONS, sectionOf } from "../lib/nav";
  import { local } from "../lib/state.svelte";
  import Link from "./Link.svelte";
  import Icon from "./Icon.svelte";
  const cur = $derived(sectionOf(local()));
  // one more tab: the Ablage, current on all four file pages
  const TABS = [...SECTIONS, { key: "ablage", path: "/ablage", label: "Ablage", room: "--water" }];
</script>
<nav aria-label="Bereiche" data-vt="tabs" style="grid-template-columns:repeat({TABS.length}, minmax(max-content, 1fr))">
  {#each TABS as s}
    <Link href={s.path} class={s.key === cur ? "on" : "tab"} aria-current={s.key === cur ? "page" : undefined}>
      <span class="icon" style="--room:var({s.room})"><Icon name={s.key} size={22} sw={s.key === cur ? 2 : 1.8} /></span>{s.label}
      {#if s.key === cur}<span class="mk" aria-hidden="true"><span class="dab stroke" style="inset:0;background:var({s.room});transform:rotate(-4deg)"></span></span>{/if}
    </Link>
  {/each}
</nav>
<style>
  nav { position: fixed; z-index: 20; left: 0; right: 0; bottom: 0; height: var(--tabs-h); display: grid; overflow-x: auto; scrollbar-width: none; padding: 7px max(5px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(5px, env(safe-area-inset-left)); background: var(--glass); backdrop-filter: blur(20px) saturate(1.4); -webkit-backdrop-filter: blur(20px) saturate(1.4); border-top: 1px solid var(--rule); }
  nav :global(a) { display: flex; flex-direction: column; align-items: center; gap: 2px; min-height: 44px; min-width: 44px; padding-inline: 3px; outline-offset: -2px; font-size: clamp(10px, 2.95vw, 12px); font-weight: 550; }
  nav :global(a.tab) { color: var(--muted); }
  nav :global(a.tab:hover) { color: var(--ink); }
  nav :global(a.on) { color: var(--ink); font-weight: 700; }
  .icon { display: grid; place-items: center; height: 25px; }
  :global(a.on) .icon { color: color-mix(in srgb,var(--room) 62%,var(--ink)); }
  .mk { position: relative; width: 26px; height: 6px; }
  .mk .dab { animation: brush .333s cubic-bezier(.3,.7,.2,1) both; }
  @keyframes brush { from { clip-path: inset(0 100% 0 0 round 3px); } to { clip-path: inset(0 0 0 0 round 3px); } }
</style>
