<script lang="ts">
  // What this phone backs up by itself. The switches live in the Monet app; the page shows and moves them over the
  // line of lib/phone. In a plain browser, or with an older app, one button leads to the app's own screen.
  import { appLink, change, phone } from "../lib/phone.svelte";
  import { count, num } from "../lib/format";
  import type { PhoneFolder } from "../lib/waiting";
  import Icon from "./Icon.svelte";
  import Switch from "./Switch.svelte";

  const FIRST = 6;
  let all = $state(false);
  const a = $derived(phone.app);
  const shown = $derived(a ? all ? a.folders : a.folders.slice(0, FIRST) : []);
  const rest = $derived(a ? a.folders.slice(shown.length) : []);
  const restOn = $derived(rest.filter(f => f.on).length);
  const name = (f: PhoneFolder) => f.name === "Camera" ? "Kamera" : f.name || "Ohne Namen";
  const holds = (f: PhoneFolder) => f.photos && f.videos ? `${num(f.photos + f.videos)} Fotos und Videos` : f.videos ? count(f.videos, "Video", "Videos") : f.photos ? count(f.photos, "Foto", "Fotos") : "Zurzeit leer";
  const state = $derived.by(() => {
    if (!a) return "";
    if (a.access === "none") return "";
    if (!a.folders.some(f => f.on)) return "Zurzeit wird kein Ordner gesichert.";
    if (!phone.waiting) return "Alles aus den eingeschalteten Ordnern ist gesichert.";
    const n = phone.waiting >= 60 ? "Mindestens 60 Fotos und Videos" : count(phone.waiting, "Foto oder Video", "Fotos und Videos"), one = phone.waiting === 1;
    return phone.why === "running" ? `${n} ${one ? "wird" : "werden"} gerade gesichert.`
      : `${n} ${one ? "wartet" : "warten"} ${phone.why === "wifi" ? "auf WLAN" : phone.why === "power" ? "auf Strom" : "auf die nächste Sicherung"}.`;
  });
</script>

<section aria-label="Von diesem Telefon sichern">
  <h2>Von diesem Telefon sichern</h2>
  <p>Neue Fotos und Videos aus {a ? "diesen Ordnern" : "den Ordnern, die du wählst,"} kommen von selbst in die gemeinsame Mediathek. Alle im Haushalt sehen sie.</p>
  {#if a}
    {#if a.access !== "all"}
      <div class="ask">
        <p><b>{a.access === "none" ? "Monet darf deine Fotos noch nicht sehen." : "Monet sieht nur einzelne Fotos."}</b> Erlaube den Zugriff auf alle, damit neue Fotos gesichert werden.</p>
        <a class="primary" href={appLink()}>Zugriff erlauben</a>
      </div>
    {/if}
    {#if state}<p role="status" class="now">{state}</p>{/if}
    {#if a.folders.length}
      <div class="list">
        {#each shown as f (f.id)}<Switch title={name(f)} sub={holds(f)} on={f.on} change={on => change({ what: "folder", id: f.id, on })} />{/each}
        {#if rest.length}<button type="button" class="more" onclick={() => (all = true)}>{count(rest.length, "weiterer Ordner", "weitere Ordner")}{restOn ? `, ${num(restOn)} davon eingeschaltet` : ""}<Icon name="chevron" size={14} /></button>{/if}
      </div>
    {:else if a.access === "all"}<p>Auf diesem Telefon liegen noch keine Fotos.</p>{/if}
    <div class="list">
      <Switch title="Nur über WLAN" on={a.wifi} change={on => change({ what: "wifi", on })} />
      <Switch title="Nur beim Laden" on={a.power} change={on => change({ what: "power", on })} />
    </div>
    <a class="secondary" href={appLink()}>Speicher freigeben, wiederherstellen, trennen</a>
  {:else}
    <a class="primary" href={appLink()}><Icon name="telefon" size={18} />Ordner auf diesem Telefon wählen</a>
    <p class="s">Dafür brauchst du die Monet-App auf diesem Telefon.</p>
  {/if}
</section>

<style>
  section { min-width: 0; display: flex; flex-direction: column; gap: 13px; }
  h2 { font-size: clamp(26px, 2.4vw, 32px); }
  p { color: var(--muted); font-size: 14.5px; }
  .s { font-size: 13px; }
  .now { color: var(--ink); font-weight: 580; }
  .list { border-radius: var(--radius); background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule); overflow: hidden; }
  .more { width: 100%; min-height: 50px; padding: 0 18px; display: flex; align-items: center; justify-content: space-between; gap: 10px; border: 0; border-top: 1px solid var(--rule); background: none; color: var(--water); font-weight: 650; font-size: 14px; text-align: left; }
  .more :global(svg) { rotate: 90deg; }
  .ask { display: grid; justify-items: start; gap: 12px; padding: 16px 18px; border-radius: var(--radius); background: var(--surface-2); }
  .ask b { color: var(--ink); }
  a { align-self: flex-start; }
</style>
