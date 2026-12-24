<script lang="ts">
  // A non-modal picker. Focus can move on naturally or return to its trigger with Escape.
  import type { Snippet } from "svelte";
  let { label, trigger, children, align = "left", illustrated = false, primary = false, disabled = false }: {
    label: string; trigger: Snippet; children: Snippet; align?: "left" | "right"; illustrated?: boolean; primary?: boolean; disabled?: boolean;
  } = $props();
  let open = $state(false);
  let popup: HTMLDivElement, button: HTMLButtonElement;
  const panel = $props.id();

  $effect(() => {
    if (!open) return;
    function outside(e: Event) { if (!popup.contains(e.target as Node)) open = false; }
    function key(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation(); e.preventDefault(); open = false; button.focus();
    }
    function choose(e: MouseEvent) {
      const hit = (e.target as Element).closest("a,button");
      if (hit && hit !== button && popup.contains(hit)) {
        open = false;
        if (hit.tagName === "BUTTON") button.focus();
      }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key, true);
    popup.addEventListener("click", choose);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key, true);
      popup.removeEventListener("click", choose);
    };
  });
</script>
<div class="picker" class:compact={primary} bind:this={popup}>
  <button type="button" {disabled} class:primary class:illustrated bind:this={button} aria-label={label} aria-controls={open ? panel : undefined}
    aria-expanded={open} onclick={() => (open = !open)}>{@render trigger()}</button>
  {#if open}
    <div class="panel" class:right={align === "right"} id={panel}>{@render children()}</div>
  {/if}
</div>
<style>
  .picker { position: relative; }
  button:not(.primary) { display: flex; align-items: center; gap: 8px; min-height: 42px; border: 0; background: transparent; padding: 0 12px; border-radius: var(--pill); color: var(--ink); font-size: 14px; font-weight: 550; }
  button:not(.illustrated, .primary):is(:hover,[aria-expanded=true]) { background: var(--surface-2); }
  button.illustrated { display: block; min-height: 0; width: 100%; padding: 0; text-align: left; border-radius: var(--control); }
  .panel { position: absolute; z-index: 4; left: 0; top: calc(100% + 7px); display: grid; width: min(280px, 85vw); max-height: min(420px, 58dvh); overflow: auto; overscroll-behavior: contain; padding: 6px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--hairline); box-shadow: var(--shadow); animation: appear .18s var(--ease); }
  .compact .panel { width: min(226px, 85vw); }
  .panel.right { right: 0; left: auto; }
  .panel :global(.option) { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 8px 10px; color: var(--ink); border: none; background: none; text-align: left; border-radius: var(--control); font-size: 14px; font-weight: 500; overflow-wrap: anywhere; }
  .panel :global(.option:hover) { background: var(--surface-2); }
  .panel :global(.option:is([aria-pressed=true],[aria-current])) { color: var(--water); font-weight: 650; background: var(--tint); }
  .panel :global(.option svg) { flex: none; }
  @keyframes appear { from { opacity: 0; transform: translateY(-4px); } }
  @media (max-width: 899px) { button.primary { width: 44px; padding: 0; } button:not(.primary) { min-height: 44px; padding: 0 8px; } }
</style>
