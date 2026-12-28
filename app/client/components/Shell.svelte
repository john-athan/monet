<script lang="ts">
  // The frame around a page: on the desktop the header, band, sidebar and the floating bar; on the phone the tab bar.
  import type { Snippet } from "svelte";
  import { app, sel, viewing, member, genitive } from "../lib/state.svelte";
  import { band } from "../lib/stores.svelte";
  import { themeOf } from "../lib/theme";
  import Link from "./Link.svelte";
  import Header from "./Header.svelte";
  import Sidebar from "./Sidebar.svelte";
  import PhoneNav from "./PhoneNav.svelte";
  import Band from "./Band.svelte";
  import SelectBar from "./SelectBar.svelte";
  import ImportSheet from "./ImportSheet.svelte";
  import DropZone from "./DropZone.svelte";
  import UploadCard from "./UploadCard.svelte";
  let { children, chrome = true }: { children: Snippet; chrome?: boolean } = $props();
  let importing = $state(false);
  let height = $state(0);
  $effect(() => {
    if (!chrome || !app.wide) return;
    const root = document.documentElement;
    root.style.setProperty("--chrome", height + "px");
    dispatchEvent(new Event("monet-measure"));
    return () => root.style.removeProperty("--chrome");
  });
  const guest = $derived(viewing() != null ? member(viewing()) : undefined);
</script>
{#snippet visit()}
  {#if guest}
    <p class="visit" role="status"><span>Du siehst <b>{genitive(guest.name)} Mediathek</b> im Stil von {themeOf(guest.theme).painter}. Was du hier importierst, landet in {genitive(guest.name)} Mediathek. Ändern kann sie nur {guest.name}.</span><Link href="/" raw class="home">Zu meiner Mediathek</Link></p>
  {/if}
{/snippet}
{#snippet page()}
  {@render visit()}
  {@render children()}
  <SelectBar />
{/snippet}
{#if chrome && app.wide}
  <aside class="side" data-vt="side" aria-label="Bibliothek und Sicherung"><Sidebar /></aside>
  <div class="body">
    <div class="tools" data-vt="header" bind:clientHeight={height}>
      <Header onimport={() => (importing = true)} />
      {#if band.jump && band.months.length > 1}<Band vertical={false} />{/if}
    </div>
    <main>{@render page()}</main>
  </div>
{:else if chrome}
  <main class="phone">{@render page()}</main>
  {#if !sel.on}<PhoneNav />{/if}
{:else}
  {@render children()}
{/if}
{#if app.wide}<DropZone />{/if}
<ImportSheet bind:open={importing} />
{#if !app.wide || !chrome}<UploadCard />{/if}
<style>
  .side { position: fixed; z-index: 18; inset: 0 auto 0 0; width: var(--rail); background: var(--paper); border-right: 1px solid var(--hairline); }
  .body { margin-left: var(--rail); padding: 0 var(--edge) calc(82px + var(--player-h, 0px)); }
  .tools { position: sticky; z-index: 17; top: 0; margin-inline: calc(-1 * var(--edge)); padding: 0 var(--edge); background: color-mix(in srgb, var(--ground) 93%, transparent); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px); box-shadow: 0 1px 0 var(--hairline); }
  main { min-width: 0; }
  main.phone { padding: env(safe-area-inset-top) env(safe-area-inset-right) calc(var(--tabs-h) + 32px + var(--player-h, 0px) + var(--progress-h, 0px)) env(safe-area-inset-left); }
  .visit { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 14px; margin: 0 0 10px; padding: 8px 8px 8px 14px; border-radius: 14px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule); font-size: 13.5px; color: var(--muted); }
  .visit b { color: var(--ink); font-weight: 650; }
  .visit { margin-top: 16px; }
  .phone .visit { margin: 10px 14px 0; }
  .visit :global(.home) { min-height: 36px; display: inline-flex; align-items: center; padding: 0 14px; border-radius: 18px; background: var(--surface-2); color: var(--ink); font-weight: 650; }
  .visit :global(.home:hover) { background: var(--surface-3); }
</style>
