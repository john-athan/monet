<script lang="ts">
  // The mark of recording: the sun of the style (Monet's dab of light, Ernst's ring, Magritte's apple) with a microphone in
  // it. While something is recorded it breathes with the voice (`level`, 0 to 99). The parent sets its size.
  import Icon from "./Icon.svelte";
  let { level = 0, icon = 26 }: { level?: number; icon?: number } = $props();
</script>
<span class="sun" aria-hidden="true">
  <span class="halo" style="transform:scale({1 + level / 99 * .24})"></span>
  <span class="disc" data-sun></span>
  <span class="ic"><Icon name="mikro" size={icon} sw={1.9} /></span>
</span>
<style>
  .sun { position: relative; display: grid; place-items: center; width: 100%; height: 100%; color: #1C2B2A; }
  .sun > * { grid-area: 1 / 1; }
  .disc { width: 100%; height: 100%; border-radius: 50%; background: var(--sun); }
  .halo { width: 100%; height: 100%; border-radius: 50%; background: var(--sun); opacity: .26; transition: transform .14s linear; }
  .ic { position: relative; display: grid; }
  :global(:root[data-theme=ernst]) .sun { color: var(--ink); }
  :global(:root[data-theme=magritte]) .sun { color: #FDFEFF; }
</style>
