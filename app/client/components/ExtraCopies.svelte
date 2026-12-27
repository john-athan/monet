<script lang="ts">
  // A Mac or a phone can hold parts of the library a second time, in case the server is lost (docs/replicas.md).
  import { api } from "../lib/api";
  import { ago, bytes, count, num } from "../lib/format";
  import { grant, grants, loadGrants } from "../lib/grants.svelte";
  import { change as tellPhone, phone } from "../lib/phone.svelte";
  import type { DeviceOut } from "../../shared/types";
  import type { ReplicaGrant, ReplicaPoint, ReplicaEstimate } from "../../shared/replicas";
  import Switch from "./Switch.svelte";

  let { devices }: { devices: DeviceOut[] } = $props();
  const native = $derived(devices.filter(d => !d.revokedAt && (d.kind === "mac" || d.kind === "android")));
  const kinds = [
    ["album", "Ein Album"], ["folder", "Einen Ordner der Ablage"], ["item", "Ein Foto oder Video"], ["doc", "Eine Datei oder Notiz"],
    ["library", "Die ganze Mediathek"], ["private", "Einen privaten Ordner"],
  ];
  let device = $state(0), kind = $state("album"), query = $state("");
  let choices = $state<{ selection:string; label:string; bytes?: number }[]>([]);
  const preset = new URLSearchParams(location.search).get("sichern") ?? "";
  let shortcut = $state(/^(doc|folder|album|item):[1-9]\d*$/.test(preset) ? preset : "");
  let selected = $state(""), busy = $state(false), error = $state(""), open = $state(!!shortcut);
  let panel: HTMLDetailsElement | undefined = $state();
  let summary = $state<ReplicaEstimate | null>(null);
  let searching = $state(false), remove = $state("");
  let past = $state<ReplicaPoint[]>([]), fixed = $state(""), more = $state(false), loading = $state(false);
  const date = (ms:number) => new Date(ms).toLocaleString("de-DE");
  let key = $derived(shortcut || (kind === "library" ? kind
    : kind === "private" && fixed ? "saved:"+fixed : selected));
  const target = $derived(native.find(d => d.id === device) ?? native[0]);
  const mine = $derived(!!target && target.id === phone.app?.device);
  const copies = $derived(grants.list.filter(g => g.selection !== "publish" && native.some(d => d.id === g.device)));
  const active = $derived(copies.filter(g => g.device === target?.id));
  const nameOf = (id: number) => native.find(d => d.id === id)?.name ?? "Gerät";
  // two pairings of the same model have the same name
  const pick = (d: DeviceOut) => native.filter(x => x.name === d.name).length > 1 ? `${d.name} (Nr. ${d.id})` : d.name;
  const inherited = $derived(active.filter(g => g.selection !== key && summary?.rules.includes(g.selection)));
  async function historyPage(selection:string,offset:number) {
    loading = true;
    try {
      const params = new URLSearchParams({selection,offset:String(offset)});
      const rows = await api<ReplicaPoint[]>("/api/replicas/history?" + params,{of:null});
      if (selection !== selected) return;
      past = [...(offset ? past : []),...rows];
      more = rows.length === 100;
    } catch (e:any) { if (selection === selected) error=e.message; }
    finally { if (selection === selected) loading=false; }
  }
  $effect(() => {
    fixed=""; past=[]; more=false; loading=false;
    if (kind === "private" && selected.startsWith("private:")) void historyPage(selected,0);
  });
  $effect(() => {
    if (panel && shortcut) {
      const id = requestAnimationFrame(() => panel?.scrollIntoView({block:"start"}));
      return () => cancelAnimationFrame(id);
    }
  });
  $effect(() => {
    const selection = key, dest = target?.id;
    void grants.list;
    summary = null; error = "";
    if (!open || !dest || !selection) return;
    let live = true;
    const args = new URLSearchParams({selection,device:String(dest)});
    void api<ReplicaEstimate>("/api/replicas/preview?" + args, { of:null })
      .then(s => { if (live) summary = s; })
      .catch(e => { if (live) error = e.message; });
    return () => { live = false; };
  });
  const load = () => loadGrants().catch(e => { error = e.message; });
  $effect(() => {
    void load();
    if (!open) return;
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  });
  $effect(() => {
    const k = kind, q = query;
    choices = []; selected = ""; searching = false;
    if (!open || shortcut || k === "library") return;
    let live = true;
    searching = true;
    const t = setTimeout(async () => {
      try {
        const rows = await api("/api/replicas/options?" + new URLSearchParams({ kind:k, q }), { of:null });
        if (live) choices = rows;
      } catch (e: any) { if (live) error = e.message; }
      finally { if (live) searching = false; }
    }, q ? 180 : 0);
    return () => { live = false; clearTimeout(t); };
  });
  async function change(selection: string, on: boolean, to = target?.id) {
    if (!to || busy || !selection) return;
    error = ""; busy = true;
    try {
      await grant(to, selection, on);
      if (on && to === phone.app?.device && !phone.app.copies) tellPhone({ what: "copies", on: true });
      selected = ""; remove = "";
      if (on) shortcut = "";
    } catch (e: any) { error = e.message; }
    finally { busy = false; }
  }
  function status(g: ReplicaGrant) {
    if (!g.verifiedAt) return g.failedAt ? "Kopieren fehlgeschlagen, noch keine vollständige Kopie" : "Noch nicht kopiert";
    const when = Date.now() - g.verifiedAt > 30 * 86400000 ? "Prüfung überfällig" : "Geprüft " + ago(g.verifiedAt);
    const later = (g.head || g.pending) !== g.digest;
    const last = `${when} · ${g.files === 1 ? "1 Datei" : num(g.files ?? 0) + " Dateien"} · ${bytes(g.bytes ?? 0)}`;
    if (g.failedAt) return "Die letzte Änderung fehlt noch · " + last;
    return later ? last + " · Änderungen folgen" : last;
  }
</script>

{#if native.length}
  <details bind:open bind:this={panel}>
    <summary><b>Zusätzliche Kopien</b><span>{copies.length ? count(copies.length, "Kopie", "Kopien") + " auf deinen Geräten" : "Alben oder die ganze Mediathek auch auf dem Mac oder Telefon behalten"}</span></summary>
    {#if open}
      <p>Falls dein Server ausfällt, hast du diese Fotos und Dateien noch einmal. Neues kommt von selbst dazu.</p>
      {#each copies as g (g.device + g.selection)}
        <div class="row">
          <div><strong>{g.label}</strong>
            <p>Auf {nameOf(g.device)}{g.fixedAt ? `, nur der Stand vom ${date(g.fixedAt)}` : ""}</p>
            <p>{status(g)}</p></div>
          {#if remove === g.device + g.selection}
            <button type="button" class="secondary" disabled={busy} onclick={() => change(g.selection, false, g.device)}>Nicht mehr kopieren</button>
            <button type="button" class="secondary" onclick={() => remove = ""}>Abbrechen</button>
            <p class="full">Was das Gerät schon hat, bleibt dort. Es kommt nur nichts Neues mehr dazu.</p>
          {:else}
            <button type="button" class="secondary" onclick={() => remove = g.device + g.selection}>Beenden</button>
          {/if}
        </div>
      {/each}
      {#if phone.app && !phone.app.copies && copies.some(g => g.device === phone.app?.device)}
        <div class="list"><Switch title="Kopien auf diesem Telefon behalten" sub="Zurzeit ausgeschaltet." on={false} change={on => tellPhone({ what: "copies", on })} /></div>
      {/if}
      <h3>Neue Kopie</h3>
      {#if shortcut}
        <div class="picked"><strong>{summary?.label ?? "Deine Auswahl"}</strong><button type="button" class="secondary" onclick={() => { shortcut = ""; error = ""; }}>Etwas anderes</button></div>
      {:else}
        <label>Was möchtest du behalten?
          <select bind:value={kind} disabled={busy}>{#each kinds as k}<option value={k[0]}>{k[1]}</option>{/each}</select>
        </label>
        {#if kind === "library"}
          <p>Alle Originale mit Orten, Aufnahmen, Notizen und älteren Fassungen. Private Ordner gehören nicht dazu.</p>
        {:else}
          <input aria-label="Nach Namen suchen" type="search" bind:value={query} placeholder="Nach Namen suchen" />
          <select aria-label="Auswahl" bind:value={selected} disabled={busy || searching || !choices.length}>
            <option value="">{searching ? "Suche läuft …" : choices.length ? "Bitte wählen" : "Nichts gefunden"}</option>
            {#each choices as c}<option value={c.selection}>{c.label}{c.bytes != null ? " · " + bytes(c.bytes) : ""}</option>{/each}
          </select>
          {#if kind === "private" && !choices.length && !searching}<p>Noch ist kein privater Ordner auf dem Server. Füge oben unter „Private Ordner“ einen hinzu.</p>{/if}
          {#if kind === "private" && selected}
            <label>Welcher Stand?
              <select bind:value={fixed} disabled={busy || loading}>
                <option value="">Immer der neueste</option>
                {#each past as p}<option value={p.digest}>Nur der vom {date(p.created)} · {bytes(p.bytes)}</option>{/each}
              </select>
            </label>
            {#if more}<button type="button" class="secondary" disabled={loading} onclick={() => historyPage(selected,past.length)}>Ältere Stände laden</button>{/if}
          {/if}
        {/if}
      {/if}
      <label>Auf welchem Gerät?
        <select value={target?.id} onchange={e => { device = Number(e.currentTarget.value); }} disabled={busy}>
          {#each native as d}<option value={d.id}>{pick(d)}{d.id === phone.app?.device ? ", dieses Telefon" : ""}</option>{/each}
        </select>
      </label>
      {#if target?.kind === "mac"}<p>Den Ordner für die Kopie wählst du in Monet in der Menüleiste.</p>
      {:else if !mine}<p>Am einfachsten legst du diese Kopie auf dem Telefon selbst an, in Monet auf dieser Seite. Dann ist dort gleich alles eingeschaltet.</p>{/if}
      {#if summary}
        <div class="estimate">
          <p><strong>{summary.files === 1 ? "1 Datei" : num(summary.files) + " Dateien"}, {bytes(summary.bytes)}</strong></p>
          <p>{summary.current ? "Liegt vollständig auf diesem Gerät." : summary.extra ? `Braucht dort etwa ${bytes(summary.extra)} mehr Platz.` : "Braucht dort kaum zusätzlichen Platz."}</p>
          {#each inherited as g}<p>Ist dort schon über „{g.label}“ dabei.</p>{/each}
          {#if summary.files && summary.coverage.devices.length}
            <details class="coverage">
              <summary>Wo liegt das schon?</summary>
              <p>In den letzten 30 Tagen geprüft, zusätzlich zum Server:</p>
              {#each summary.coverage.devices as d}
                <p>{nameOf(d.device)}: {d.current ? "vollständig" : d.files ? num(d.files) + " von " + num(summary.files) + (summary.files === 1 ? " Datei" : " Dateien") : "nichts davon"}</p>
              {/each}
              {#if summary.coverage.sample.length && summary.coverage.without < summary.files}
                <p>Nur auf dem Server liegen {num(summary.coverage.without)}, zum Beispiel:</p>
                <ul>{#each summary.coverage.sample as path}<li>{path}</li>{/each}</ul>
              {/if}
            </details>
          {/if}
        </div>
      {/if}
      {#if active.some(g => g.selection === key)}<p>Diese Kopie gibt es auf dem Gerät schon.</p>{/if}
      <button type="button" class="primary" disabled={!key || busy || loading || !summary || active.some(g => g.selection === key)} onclick={() => change(key,true)}>Kopie anlegen</button>
      {#if error}<p role="alert">{error}</p>{/if}
    {/if}
  </details>
{:else if shortcut}
  <p>Verbinde zuerst einen Mac oder ein Android-Gerät, um dort eine Kopie zu behalten.</p>
{/if}

<style>
  details { scroll-margin-block: 80px; border-radius: var(--radius); background: var(--surface); padding: 16px 18px; box-shadow: inset 0 0 0 1px var(--rule); }
  summary { cursor: pointer; }
  summary b { font-size: 16px; font-weight: 650; }
  summary span { display: block; color: var(--muted); font-size: 13.5px; padding-top: 3px; }
  details > :not(summary) { margin-top: 12px; }
  h3 { font-size: 22px; padding-top: 10px; }
  .estimate { padding: 12px 14px; background: var(--ground); border-radius: var(--control); overflow-wrap: anywhere; }
  .coverage { padding: 0; margin-top: 8px; box-shadow: none; background: none; }
  .coverage summary { font-size: 13px; color: var(--water); font-weight: 600; padding-block: 6px; }
  .coverage > :not(summary) { margin-top: 4px; }
  .coverage ul { font-size: 13px; padding-left: 18px; line-height: 1.45; }
  .list { border-radius: var(--control); background: var(--ground); overflow: hidden; }
  p { color: var(--muted); font-size: 13.5px; line-height: 1.5; }
  p strong { color: var(--ink); }
  [role=alert] { color: var(--ink); font-weight: 580; }
  label { display: grid; gap: 5px; font-size: 14px; font-weight: 580; }
  :is(input, select) { font-weight: 400; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-block: 10px; border-block: 1px solid var(--rule); }
  .row + .row { margin-top: 0; border-top: 0; }
  .row > div { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
  .row .full { flex-basis: 100%; }
  .picked { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
  strong { font-size: 15px; }
  button { max-width: 100%; white-space: normal; }
</style>
