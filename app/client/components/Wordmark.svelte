<script lang="ts">
  import { theme } from "../lib/state.svelte";
  import { technique, themeOf } from "../lib/theme";
  const motif = $derived(technique(theme()).sun);
</script>

<span class="brand">
  <svg aria-hidden="true" viewBox="0 0 52 44" fill="currentColor">
    {#if motif === "ring"}
      <path d="M4 37V14l6-3 1 11 3-4 3 19zm14 0 1-30 6-4 1 34zm10 0 2-23 5 1 1 22zm10 0 2-27 4-2 2 29Z"/>
      <circle cx="27" cy="21" r="13" fill="none" stroke="var(--sun)" stroke-width="4"/>
    {:else if motif === "apple"}
      <path d="M12 20C12 8 16 4 26 4s14 4 14 16q9-4 9-1c0 3-10 6-23 6S3 22 3 19q0-3 9 1Z"/>
      <path fill="var(--sun)" d="M26 27c-12-5-10 15-2 13l2-.5 3 .5c8 2 10-18-3-13Zm0-1q0-6 7-6-1 6-7 6Z"/>
    {:else}
      <path fill="var(--water)" d="M3 32q8-5 24-2L17 33q14-3 31-1c6 4-25 10-43 5q-5-2-2-5Z"/>
      <path fill="var(--garten)" d="M26 31C15 30 7 26 5 19q13 0 21 12Zm1 0q7-11 20-12-6 11-20 12Z"/>
      <path fill="var(--atelier)" d="M26 30C15 23 23 8 27 3q10 16-1 27Z"/>
      <path fill="color-mix(in srgb,var(--atelier),var(--surface) 30%)" d="M25 30Q11 25 12 10q16 6 13 20Zm2 0q1-15 14-21-1 17-14 21Z"/>
      <path fill="var(--sun)" d="M26 30q-5-3 0-12 5 8 0 12Z"/>
      <path fill="var(--teich)" d="M10 41q9-2 25-1-8 3-25 1Z"/>
    {/if}
  </svg>
  <span>{themeOf(theme()).brand}</span>
</span>
<style>
  .brand { display: inline-flex; gap: .22em; align-items: center; font: var(--slant) 400 1em/1 var(--font-display); letter-spacing: -.05em; }
  svg { width: 1.16em; height: 1em; flex: none; }
</style>
