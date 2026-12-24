<script lang="ts">
  import type { Snippet } from "svelte";
  import Painting from "./Painting.svelte";
  import Icon from "./Icon.svelte";
  let { title, text, icon, children }: { title: string; text?: string; icon?: string; children?: Snippet } = $props();
</script>
<div class="empty">
  {#if icon}
    <span class="stamp"><Icon name={icon} size={30} /></span>
  {:else}
    <span class="canvas" aria-hidden="true"><Painting /></span>
  {/if}
  <h2>{title}</h2>
  {#if text}<p>{text}</p>{/if}
  {@render children?.()}
</div>
<style>
  .empty { margin: 0 auto; padding: clamp(40px, 10vh, 105px) 20px 24px; display: flex; flex-direction: column; align-items: center; gap: 12px; max-width: 448px; text-align: center; }
  .stamp { display: grid; place-items: center; width: 60px; height: 60px; color: var(--water); border-radius: var(--radius); background: var(--tint); margin-bottom: 5px; }
  .canvas { width: min(85%, 276px); aspect-ratio: 1.5; display: block; background: var(--surface); padding: 7px; border-radius: var(--photo); box-shadow: 0 0 0 1px var(--soft-edge), var(--shadow); margin: 0 0 18px; transform: rotate(-3deg); }
  h2 { overflow-wrap: anywhere; max-width: 100%; font-size: clamp(26px, 4vw, 36px); text-wrap: balance; }
  p { overflow-wrap: anywhere; max-width: 100%; color: var(--muted); text-wrap: pretty; margin-bottom: 9px; }
</style>
