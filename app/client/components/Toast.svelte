<script lang="ts">
  import { app, closeToast } from "../lib/state.svelte";
  import { stroke } from "../lib/motion";
</script>
{#if app.toast}
  <div class="toast" role="status" in:stroke={{ from: "middle" }} out:stroke={{ from: "middle", duration: 220 }}>
    <span>{app.toast.msg}</span>
    {#if app.toast.action}<button type="button" onclick={() => { app.toast?.action?.run(); closeToast(); }}>{app.toast.action.label}</button>{/if}
  </div>
{/if}
<style>
  .toast { position: fixed; z-index: 60; left: 50%; transform: translateX(-50%); width: max-content; bottom: calc(var(--tabs-h) + 14px + var(--player-h, 0px)); display: flex; align-items: center; gap: 14px; max-width: calc(100vw - 28px); overflow-wrap: anywhere; padding: 8px 18px; min-height: 48px; border-radius: var(--radius); background: var(--ink); color: var(--on-ink); box-shadow: var(--shadow); font-size: 14px; font-weight: 600; }
  .toast:has(button) { padding: 5px 6px 5px 16px; }
  button { flex: none; min-height: 40px; padding: 0 14px; border: 0; border-radius: var(--pill); background: var(--on-ink); color: var(--ink); font-weight: 700; }
  button:hover { background: var(--surface-3); }
  @media (min-width: 900px) { .toast { bottom: calc(30px + var(--player-h, 0px)); } }
  :global(html:has(.sheet.modal)) .toast { bottom: auto; top: max(16px, env(safe-area-inset-top)); }
</style>
