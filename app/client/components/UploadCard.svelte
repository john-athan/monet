<script lang="ts">
  import { up, busy } from "../lib/upload.svelte";
  import { num, bytes } from "../lib/format";
  import { stroke } from "../lib/motion";
  import Icon from "./Icon.svelte";

  let { docked = false }: { docked?: boolean } = $props();
  let expanded = $state<boolean>();
  const open = $derived(expanded ?? docked);
  const through = $derived(up.done + up.skipped + up.failed);
  const share = $derived(up.bytes ? Math.min(1, up.moved / up.bytes) : 0);
  const percent = $derived(Math.floor(share * 100));
  const files = $derived(up.reading ? "Liest den Ordner" : `${num(through)} von ${num(up.total)}`);
  $effect(() => { if (!busy()) expanded = undefined; });
</script>

{#if busy()}
  <section class="upcard" class:docked class:open data-upload={docked ? "docked" : "floating"} aria-label="Import" in:stroke={{ from: "left" }} out:stroke={{ from: "left", duration: 200 }}>
    <button type="button" aria-expanded={open} onclick={() => expanded = !open}>
      <span class="sun" data-sun aria-hidden="true"></span>
      <span>{up.reading ? files : "Lädt hoch"}</span>
      {#if !up.reading}<span class="pc tnum">{percent} %</span>{/if}
      <span class="chev"><Icon name="chevron" size={15} /></span>
    </button>
    <div class="bar" class:wait={up.reading} role="progressbar" aria-label="Importfortschritt" aria-valuenow={up.reading ? undefined : percent}>
      <span style:width={up.reading ? null : `${Math.max(1, share * 100)}%`}></span>
    </div>
    {#if open}
      <div class="more tnum">
        {#if up.reading}
          <p>Bei Tausenden Dateien dauert das einen Moment.</p>
        {:else}
          <p class="row"><span class="file" title={up.now}>{up.now}</span><span class="n">{files}</span></p>
          <p>{bytes(up.moved).replace(" ", "\u00a0")} von {bytes(up.bytes).replace(" ", "\u00a0")}</p>
          {#if up.other}<p>{num(up.other)} {up.other === 1 ? "versteckte Datei" : "versteckte Dateien"} übersprungen</p>{/if}
        {/if}
      </div>
    {/if}
  </section>
{/if}

<style>
  .upcard { flex: none; --inset: 15px; background: var(--surface); }
  .docked { margin: 0 var(--pad) 12px; border-radius: var(--control); box-shadow: var(--lift), inset 0 0 0 1px var(--hairline); --inset: 12px; }
  .upcard:not(.docked) { position: fixed; z-index: 29; left: max(12px, env(safe-area-inset-left)); bottom: calc(var(--tabs-h) + 10px + var(--player-h, 0px)); max-width: calc(100vw - 32px); border-radius: var(--radius); box-shadow: var(--shadow), inset 0 0 0 1px var(--hairline); }
  .upcard.open:not(.docked) { width: min(332px, calc(100vw - 40px)); }
  button { width: 100%; display: flex; align-items: center; gap: 9px; min-height: 45px; background: transparent; padding: 5px var(--inset); border: 0; border-radius: inherit; color: var(--ink); font-size: 13.5px; font-weight: 640; }
  button:hover { color: var(--water); }
  .pc { margin-left: auto; color: var(--muted); font-size: 12.5px; white-space: nowrap; }
  .sun { flex: none; width: 12px; height: 12px; border-radius: 50%; background: var(--sun); animation: breathe 1.8s ease-in-out infinite; }
  .chev { display: grid; color: var(--muted); transform: rotate(-90deg); transition: transform .24s var(--ease); }
  .open .chev { transform: rotate(90deg); }
  .more { display: grid; gap: 4px; padding: 0 var(--inset) 12px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  .row { display: flex; justify-content: space-between; gap: 8px; }
  .n { flex: none; }
  .file { color: var(--ink); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .bar { position: relative; height: 5px; margin: -2px var(--inset) 9px; border-radius: var(--photo); background: var(--surface-2); overflow: hidden; }
  .bar span { position: absolute; inset: 0 auto 0 0; background: linear-gradient(90deg, var(--water), var(--teich), var(--water)); background-size: 190px 100%; transition: width .45s var(--ease); animation: wash 1.8s linear infinite; }
  .bar.wait span { width: 34%; animation: sweep 1.4s ease-in-out infinite alternate; }
  @keyframes wash { to { background-position: 190px 0; } }
  @keyframes sweep { from { left: -10%; } to { left: 76%; } }
  @keyframes breathe { 50% { transform: scale(.75); opacity: .6; } }
  @media (prefers-reduced-motion: reduce) { .bar.wait span { width: 100%; opacity: .5; } }
  @media (min-width: 900px) { .upcard:not(.docked) { bottom: calc(18px + var(--player-h, 0px)); left: 24px; } }
  @media (max-width: 899px) { :global(main.phone:has([role=toolbar]:not([data-photo-selection]))) ~ .upcard { margin-bottom: 65px; } }
</style>
