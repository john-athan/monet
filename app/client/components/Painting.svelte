<script lang="ts" module>
  import type { Theme } from "../../shared/types";
  declare const __PAINTINGS__: Record<Theme, { small: string; full: string }>;
</script>

<script lang="ts">
  import { theme as current } from "../lib/state.svelte";
  import { themeOf } from "../lib/theme";

  let { theme, large = false }: { theme?: Theme; large?: boolean } = $props();
  const key = $derived(themeOf(theme ?? current()).key);
  const scene = $derived(__PAINTINGS__[key]);
  let failed = $state("");
</script>
<img data-painting={key} src={large && failed !== scene.full ? scene.full : scene.small} alt="" draggable="false" onerror={() => { if (large) failed = scene.full; }} />

<style>
  img { display: block; width: 100%; height: 100%; object-fit: cover; }
  img[data-painting=magritte] { object-position: 50% 32%; }
  :global(:root[data-light=abend]) img { filter: sepia(.12) saturate(1.09) brightness(.98); }
  :global(:root[data-light=nacht]) img { filter: saturate(.92) brightness(.84); }
</style>
