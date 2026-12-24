<script lang="ts">
  // A bottom sheet on a phone, a centered dialog on a desk.
  import type { Snippet } from "svelte";
  import { app } from "../lib/state.svelte";
  import { lily, lilyOut, veil } from "../lib/motion";
  import Icon from "./Icon.svelte";
  let { open = $bindable(false), label, children, returnFocus }: { open: boolean; label: string; children: Snippet; returnFocus?: HTMLElement } = $props();
  let el: HTMLDivElement | undefined = $state();
  const focusable = "button:enabled,input:enabled:not([type=hidden]),textarea:enabled,select:enabled,a[href],[tabindex='0'],[contenteditable=true]";
  $effect(() => {
    if (!open || !el) return;
    // An async opener can lose focus while the request disables its button.
    const prev = returnFocus ?? document.activeElement as HTMLElement | null, panel = el;
    const controls = () => [...panel.querySelectorAll<HTMLElement>(focusable)].filter(x => x.getClientRects().length);
    const first = () => controls().find(x => !x.classList.contains("dismiss")) ?? panel;
    first().focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault(); e.stopPropagation(); open = false;
      } else if (e.key === "Tab" && !e.ctrlKey && !e.metaKey) {
        // Safari can skip links and buttons entirely when tabbing out of a text field.
        // Own the full sequence so the next stop always belongs to this dialog.
        const f = controls(), current = f.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (current <= 0 ? f.at(-1) : f[current - 1]) : f[current + 1] ?? f[0];
        e.preventDefault();
        (next ?? panel).focus();
      }
    };
    addEventListener("keydown", onKey, true);
    return () => {
      removeEventListener("keydown", onKey, true);
      if (prev?.isConnected && !prev.closest("[aria-modal=true]")) prev.focus({ preventScroll: true });
    };
  });

  let start = 0, offset = $state(0);
  function drag(e: PointerEvent) {
    if (e.button || !e.isPrimary) return;
    start = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) offset = Math.max(0, e.clientY - start);
  }
  function release() { if (offset > 55) open = false; offset = 0; }
</script>

{#if open}
  <div class="scrim" onclick={() => open = false} aria-hidden="true" transition:veil></div>
  <div class="sheet modal" role="dialog" tabindex="-1" in:lily={{ wide: app.wide }} out:lilyOut={{ wide: app.wide }}
    aria-modal="true" aria-label={label} bind:this={el} style:translate={offset ? "0 " + offset + "px" : "none"}>
    <span class="grab" aria-hidden="true" onpointerdown={drag} onpointermove={move} onpointerup={release} onpointercancel={() => offset = 0}></span>
    <button type="button" class="dismiss tool" aria-label="Schließen" title="Schließen" onclick={() => open = false}><Icon name="x" size={19} sw={2} /></button>
    {@render children()}
  </div>
{/if}

<style>
  :global(html:has(.sheet.modal)) { overflow: hidden; }
  .scrim { position: fixed; inset: 0; z-index: 40; background: var(--veil); backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px); }
  .sheet { position: fixed; z-index: 41; left: 0; right: 0; bottom: 0; max-height: calc(94dvh - env(safe-area-inset-top)); overflow-y: auto; overscroll-behavior: contain; padding: 0 max(20px, env(safe-area-inset-right)) calc(env(safe-area-inset-bottom) + 22px) max(20px, env(safe-area-inset-left)); border-radius: var(--radius) var(--radius) 0 0; background: var(--surface); box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 14px; }
  .sheet > :global(*) { flex-shrink: 0; }
  .sheet :global(h2:first-of-type) { padding-right: 36px; overflow-wrap: anywhere; }
  .grab { flex: none; display: grid; place-items: center; height: 33px; margin: 0 -18px -9px; touch-action: none; }
  .grab::before { content: ""; width: 40px; height: 5px; background: var(--surface-3); border-radius: var(--pill); }
  .dismiss { position: absolute; top: 29px; right: 12px; }
  @media (min-width: 900px) {
    .sheet { left: 50%; right: auto; bottom: auto; top: 50%; width: 464px; transform: translate(-50%, -50%); border-radius: var(--radius); padding: 28px; max-height: min(86dvh, 840px); }
    .grab { display: none; }
    .dismiss { top: 21px; right: 18px; }
  }
</style>
