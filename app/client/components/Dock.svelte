<script lang="ts">
  // The glass bar at the bottom: the player, or the recorder while something is recorded. It sits at the bottom of the main
  // column on the desktop and just above the tab bar on the phone. While it is there, --player-h on the root says how much
  // room it takes, so pages pad their bottom and the floating bars lift above it. What is in it lays itself out.
  import type { Snippet } from "svelte";
  import { app } from "../lib/state.svelte";
  import { stroke } from "../lib/motion";
  let { label, bare = false, children }: { label: string; bare?: boolean; children: Snippet } = $props();
  $effect(() => {
    document.documentElement.style.setProperty("--player-h", app.wide ? "78px" : "102px");
    return () => document.documentElement.style.removeProperty("--player-h");
  });
</script>
<section class="dock" class:bare class:wide={app.wide} aria-label={label} in:stroke>{@render children()}</section>
<style>
  .dock { position: fixed; z-index: 27; left: 10px; right: 10px; bottom: calc(var(--tabs-h) + 8px); height: 90px; padding: 8px 6px 4px 8px;
    border-radius: 18px; background: var(--glass); backdrop-filter: blur(20px) saturate(1.4); -webkit-backdrop-filter: blur(20px) saturate(1.4); box-shadow: inset 0 0 0 1px var(--rule), var(--shadow); }
  .bare { bottom: calc(max(10px, env(safe-area-inset-bottom))); }
  /* desktop: one row at the bottom of the main column (right of the sidebar), on a bare page centred */
  .wide { bottom: 14px; left: calc(var(--rail) + 14px); right: 14px; max-width: 900px; height: 64px; padding: 8px; }
  .wide.bare { left: 14px; margin: 0 auto; }
  :global(:root:is([data-theme=ernst],[data-theme=magritte])) .dock { border-radius: var(--radius); }
  /* its keys, the same for both */
  .dock :global(.key) { flex: none; display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 20px; background: transparent; color: var(--ink); }
  .dock :global(.key:hover:not(:disabled)) { background: var(--surface-2); }
  .dock :global(.key:disabled) { opacity: .35; }
  .dock :global(.key.main) { width: 44px; height: 44px; border-radius: 22px; background: var(--ink); color: var(--on-ink); }
  .dock :global(.key.main:hover:not(:disabled)) { background: var(--water); }
  .dock :global(.key.quiet) { width: 36px; height: 36px; color: var(--muted); }
</style>
