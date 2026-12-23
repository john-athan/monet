<script lang="ts">
  // One icon in the style's own drawing (shared/icons.ts).
  import type { Theme } from "../../shared/types";
  import { iconSvg } from "../../shared/icons";
  import { theme as current } from "../lib/state.svelte";
  let { name, size = 24, sw = 1.8, theme }: { name: string; size?: number; sw?: number; theme?: Theme } = $props();
</script>
{@html iconSvg(name, theme ?? current(), size, sw)}
