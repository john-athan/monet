<script lang="ts">
  let { text = "Einen Moment" }: { text?: string } = $props();
</script>
<p class="loading" role="status">
  <span class="strokes" aria-hidden="true"><i class="dab stroke"></i><i class="dab stroke"></i><i class="dab stroke"></i></span>
  {text}
</p>
<style>
  .loading { display: flex; align-items: center; gap: 12px; padding: 28px 18px; color: var(--muted); font-size: 14px; }
  .strokes { flex: none; position: relative; width: 33px; height: 16px; }
  .stroke { width: 19px; height: 6px; top: 3px; left: 0; background: var(--teich); transform: rotate(-6deg); }
  .stroke:nth-child(2) { top: 8px; left: 7px; background: var(--water); animation-delay: .18s; }
  .stroke:nth-child(3) { top: 4px; left: 16px; width: 17px; background: var(--atelier); animation-delay: .36s; }
  :global(:root[data-theme=magritte]) .stroke:first-child { width: 32px; height: 13px; top: 1px; }
  @media (prefers-reduced-motion: no-preference) {
    .stroke { animation: dab 1.6s ease-in-out infinite; }
    @keyframes dab { 0%, 80%, 100% { opacity: .56; } 38% { opacity: 1; translate: 1px -2px; } }
  }
</style>
