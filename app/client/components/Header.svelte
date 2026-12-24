<script lang="ts">
  import { app, go, setQuery, local } from "../lib/state.svelte";
  import Link from "./Link.svelte";
  import LightPicker from "./LightPicker.svelte";
  import Icon from "./Icon.svelte";
  let { onimport }: { onimport: () => void } = $props();
  const onSearch = $derived(local() === "/suche");
  const q = $derived(onSearch ? new URLSearchParams(app.query).get("q") ?? "" : "");
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Strg+";
  let input: HTMLInputElement | undefined = $state();
  function type(v: string) {
    const s = v ? "q=" + encodeURIComponent(v) : "";
    if (onSearch) { setQuery(s); scrollTo(0, 0); }
    else go("/suche" + (s ? "?" + s : ""), false, "none");
  }
  function openSearch() {
    if (!onSearch) type("");
  }
  $effect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k" || document.querySelector("[aria-modal=true]")) return;
      e.preventDefault(); openSearch(); input?.focus(); input?.select();
    };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  });
</script>
<header>
  <form role="search" onsubmit={e => { e.preventDefault(); if (!onSearch) type(input?.value ?? ""); }}>
    <label>
      <Icon name="suche" size={20} sw={1.9} />
      <input bind:this={input} type="search" aria-label="Fotos und Dateien durchsuchen" aria-keyshortcuts="Meta+k Control+k" placeholder="Personen, Orte, Dinge, Text in Bildern" value={q} onclick={openSearch} oninput={e => type(e.currentTarget.value)} />
      {#if !q}<kbd aria-hidden="true">{mod}K</kbd>{/if}
    </label>
    {#if q}<button type="button" class="clear" aria-label="Suche leeren" title="Suche leeren" onclick={() => { type(""); input?.focus(); }}><Icon name="x" size={15} sw={2} /></button>{/if}
  </form>
  <div class="actions">
    <LightPicker />
    <Link href="/haushalt" class="tool" aria-label="Einstellungen: Stil, Haushalt, Geräte" title="Einstellungen"><Icon name="stil" size={22} /></Link>
    <span class="line"></span>
    <button type="button" class="primary" onclick={onimport}><Icon name="cloud" size={20} />Importieren</button>
  </div>
</header>
<style>
  header { display: flex; align-items: center; justify-content: space-between; gap: 20px; height: 80px; }
  .actions { display: flex; align-items: center; flex: none; gap: 5px; }
  .line { width: 1px; height: 24px; background: var(--hairline); margin: 0 12px 0 6px; }
  form { flex: 1; min-width: 0; max-width: 570px; height: 44px; display: flex; align-items: center; gap: 10px; padding: 0 11px 0 15px; border-radius: var(--pill); background: var(--surface); color: var(--muted); box-shadow: inset 0 0 0 1px var(--hairline), 0 1px 3px var(--soft-edge); transition: box-shadow .22s; }
  form:focus-within { box-shadow: inset 0 0 0 1.5px var(--water), 0 0 0 4px var(--tint); }
  label { display: flex; align-items: center; gap: 10px; height: 100%; min-width: 0; flex: 1; cursor: text; }
  input::-webkit-search-cancel-button { display: none; }
  .clear { width: 34px; height: 34px; display: grid; place-items: center; padding: 0; margin-right: -6px; border: 0; background: transparent; color: var(--muted); border-radius: var(--pill); }
  .clear:hover { background: var(--surface-2); color: var(--ink); }
  form :global(svg) { flex: none; }
  input { flex: 1; min-width: 0; border: 0; padding: 0; background: transparent; color: var(--ink); outline: none; font-size: 14px; }
  kbd { padding: 2px 6px; border-radius: 6px; background: var(--ground); box-shadow: 0 0 0 1px var(--hairline); font: 500 12px var(--font-body); }
  @media (max-width: 1100px) { .line, kbd { display: none; } header { gap: 10px; } .actions { gap: 2px; } }
  @media (max-height: 640px) { header { height: 60px; } }
</style>
