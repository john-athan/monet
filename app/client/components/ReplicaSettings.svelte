<script lang="ts">
  import { api, post } from "../lib/api";
  import { ago, bytes, num } from "../lib/format";
  import type { DeviceOut } from "../../shared/types";
  import type { ReplicaGrant, ReplicaPoint, ReplicaEstimate } from "../../shared/replicas";

  let { devices }: { devices: DeviceOut[] } = $props();
  const native = $derived(devices.filter(d => !d.revokedAt && (d.kind === "mac" || d.kind === "android")));
  const kinds = [
    ["publish", "Private Dateien senden"], ["private", "Private Sicherung empfangen"], ["folder", "Ordner"],
    ["album", "Album"], ["item", "Foto oder Video"], ["doc", "Datei oder Notiz"], ["library", "Ganze Mediathek"],
  ];
  let grants = $state<ReplicaGrant[]>([]), device = $state(0), kind = $state("folder"), query = $state("");
  let choices = $state<{ selection:string; label:string; bytes?: number }[]>([]);
  const preset = new URLSearchParams(location.search).get("sichern") ?? "";
  let shortcut = $state(/^(doc|folder|album|item):[1-9]\d*$/.test(preset) ? preset : "");
  let selected = $state(""), busy = $state(false), error = $state(""), open = $state(!!shortcut);
  let panel: HTMLDetailsElement | undefined = $state();
  let summary = $state<ReplicaEstimate | null>(null);
  let refresh = $state(0);
  let searching = $state(false), remove = $state("");
  let past = $state<ReplicaPoint[]>([]), fixed = $state(""), more = $state(false), loading = $state(false);
  const date = (ms:number) => new Date(ms).toLocaleString("de-DE");
  let key = $derived(shortcut || (kind === "library" || kind === "publish" ? kind
    : kind === "private" && fixed ? "saved:"+fixed : selected));
  const target = $derived(native.find(d => d.id === device) ?? native[0]);
  const active = $derived(grants.filter(g => g.device === target?.id));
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
  type Health = {total:number;verified:number;missing:number;issues:string[];last:number|null};
  let health = $state<Health | null>(null);
  $effect(() => {
    let live = true;
    const read = () => api<Health>("/api/replicas/health",{of:null})
      .then(s => { if (live) health=s; }).catch(() => { if (live) health=null; });
    void read();
    const timer = setInterval(read,60000);
    return () => { live=false; clearInterval(timer); };
  });
  $effect(() => {
    if (panel && shortcut) {
      const id = requestAnimationFrame(() => panel?.scrollIntoView({block:"start"}));
      return () => cancelAnimationFrame(id);
    }
  });
  $effect(() => {
    const selection = key, dest = target?.id;
    void refresh;
    summary = null; error = "";
    if (!open || !dest || !selection || selection === "publish") return;
    let live = true;
    const args = new URLSearchParams({selection,device:String(dest)});
    void api<ReplicaEstimate>("/api/replicas/preview?" + args, { of:null })
      .then(s => { if (live) summary = s; })
      .catch(e => { if (live) error = e.message; });
    return () => { live = false; };
  });
  let request = 0;
  async function load() {
    const id = ++request;
    try {
      const rows = await api<ReplicaGrant[]>("/api/replicas/grants", { of:null });
      if (id !== request) return;
      if (JSON.stringify(rows) !== JSON.stringify(grants)) refresh++;
      grants = rows;
    } catch (e: any) { if (id === request) error = e.message; }
  }
  $effect(() => {
    if (!open) return;
    void load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  });
  $effect(() => {
    const k = kind, q = query;
    choices = []; selected = ""; searching = false;
    if (!open || shortcut || k === "library" || k === "publish") return;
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
  async function change(selection: string, enabled: boolean) {
    if (!target || busy || !selection) return;
    error = ""; busy = true;
    try {
      await post("/api/replicas/grants", { selection, device: target.id, enabled });
      selected = ""; remove = "";
      await load();
    } catch (e: any) { error = e.message; }
    finally { busy = false; }
  }
  function status(g: ReplicaGrant) {
    if (g.selection === "publish") return "Private Auswahl am Gerät festlegen";
    if (!g.verifiedAt) return g.failedAt ? "Sicherung fehlgeschlagen · keine bestätigte Kopie" : "Noch keine bestätigte Kopie";
    const when = Date.now() - g.verifiedAt > 30 * 86400000 ? "Prüfung überfällig" : "Geprüft " + ago(g.verifiedAt);
    const later = (g.head || g.pending) !== g.digest;
    const last = `${when} · ${g.files === 1 ? "1 Datei" : num(g.files ?? 0) + " Dateien"} · ${bytes(g.bytes ?? 0)}`;
    if (g.failedAt) return "Neuer Stand fehlgeschlagen · " + last;
    return later ? last + " · Neuer Stand wartet" : last;
  }
</script>

{#if health?.total}
  <div class="audit">
    <strong>Prüfung auf dem Server</strong>
    <p>{num(health.verified)} von {num(health.total)} Dateien und Blöcken in den letzten 30 Tagen geprüft{health.last ? ", zuletzt " + ago(health.last) : ""}.</p>
    {#if health.missing}
      <p role="alert">{num(health.missing)} fehlen oder sind beschädigt. Bewahre vorhandene Kopien auf. Betroffen sind {health.issues.join(", ")}{health.missing > 10 ? " und weitere" : ""}.</p>
    {/if}
  </div>
{/if}
{#if native.length}
  <details bind:open bind:this={panel}>
    <summary>Sicherungen auf deinen Geräten</summary>
    {#if open}
      <p>Wähle für jedes Gerät, was es sichern darf. Private Dateien bleiben außerhalb der Mediathek. Bereits geladene Kopien bleiben auch nach dem Entziehen der Freigabe auf dem Gerät.</p>
      <label>Gerät
        <select value={target?.id} onchange={e => { device = Number(e.currentTarget.value); remove = ""; selected = ""; }} disabled={busy}>
          {#each native as d}<option value={d.id}>{d.name} · {d.kind === "mac" ? "Mac" : "Android"} #{d.id}</option>{/each}
        </select>
      </label>
      {#each active as g (g.device + g.selection)}
        <div class="row">
          <div><strong>{g.label}</strong>
            {#if g.fixedAt}<p>Nur der Stand vom {date(g.fixedAt)}</p>{/if}
            <p>{status(g)}</p></div>
          {#if remove === g.selection}
            <button type="button" class="secondary" disabled={busy} onclick={() => change(g.selection, false)}>Entziehen</button>
            <button type="button" class="secondary" onclick={() => remove = ""}>Abbrechen</button>
          {:else}
            <button type="button" class="secondary" onclick={() => remove = g.selection}>Entfernen</button>
          {/if}
        </div>
      {:else}
        <p>Für dieses Gerät ist noch nichts freigegeben.</p>
      {/each}
      {#if shortcut}
        <button type="button" class="secondary" onclick={() => { shortcut = ""; error = ""; }}>Andere Auswahl</button>
      {:else}
      <label>Neue Freigabe
        <select bind:value={kind} disabled={busy}>{#each kinds as k}<option value={k[0]}>{k[1]}</option>{/each}</select>
      </label>
      {#if kind === "publish"}
        <p>Dieses Gerät darf eigene Dateien und Ordner privat auf deinen Server laden. Wähle sie am Mac unter „Privat sichern“ oder auf dem Telefon unter „Lokale Kopien“ aus.</p>
      {:else if kind === "library"}
        <p>Dieses Gerät erhält deine gesamte Mediathek mit Originalen, Orten, Aufnahmen, Notizen und älteren Versionen. Private Ordner wählst du einzeln.</p>
      {:else}
        <input aria-label="Auswahl suchen" type="search" bind:value={query} placeholder="Nach Namen suchen" />
        <select aria-label="Auswahl" bind:value={selected} disabled={busy || searching || !choices.length}>
          <option value="">{searching ? "Suche läuft …" : choices.length ? "Bitte wählen" : "Keine Treffer"}</option>
          {#each choices as c}<option value={c.selection}>{c.label} · {c.bytes != null ? bytes(c.bytes) : "#" + c.selection.split(":")[1]}</option>{/each}
        </select>
        {#if kind === "private" && !choices.length && !searching}<p>Gib zuerst „Private Dateien senden“ auf dem Quellgerät frei und starte dort die Sicherung.</p>{/if}
        {#if kind === "private" && selected}
          <label>Welcher Stand?
            <select bind:value={fixed} disabled={busy || loading}>
              <option value="">Aktueller Stand mit künftigen Änderungen</option>
              {#each past as p}
                <option value={p.digest}>{date(p.created)} · {bytes(p.bytes)} · {p.digest.slice(0,8)}</option>
              {/each}
            </select>
          </label>
          {#if more}<button type="button" class="secondary" disabled={loading} onclick={() => historyPage(selected,past.length)}>Ältere Stände laden</button>{/if}
          {#if fixed}<p>Diese Freigabe gilt nur für den gewählten Stand. Andere Freigaben bleiben bestehen.</p>{/if}
        {/if}
      {/if}
      {/if}
      {#if summary}
        <div class="estimate">
          <strong>{summary.label}</strong>
          <p>{summary.files === 1 ? "1 Datei" : num(summary.files) + " Dateien"} · {bytes(summary.bytes)} ohne doppelte Inhalte</p>
          <p>{summary.current ? "Dieser Stand ist auf dem Gerät geprüft." : "Geschätzt " + bytes(summary.extra) + " zusätzlich, zuzüglich Verzeichnis und Arbeitsbereich."}</p>
          {#each inherited as g}<p>Auch über „{g.label}“ ausgewählt.</p>{/each}
          <div class="coverage">
            <strong>In den letzten 30 Tagen geprüft</strong>
            {#each summary.coverage.devices as d}
              <p>{native.find(n => n.id === d.device)?.name ?? "Gerät"} #{d.device} ·
                {d.current ? "Vollständig mit Verzeichnis" : num(d.files) + " von " + num(summary.files) + (summary.files === 1 ? " Datei" : " Dateien")}</p>
            {/each}
            {#if summary.files}
              <p>{num(summary.coverage.without)} ohne Bestätigung · {num(summary.coverage.one)} mit einer Bestätigung · {num(summary.coverage.several)} mit mehreren Bestätigungen</p>
            {/if}
            {#if summary.coverage.sample.length}
              <p>Ohne bestätigte Kopie</p>
              <ul>{#each summary.coverage.sample as path}<li>{path}</li>{/each}</ul>
            {/if}
            <p>Jede Kopplung zählt einmal. Dasselbe Gerät kann mehrfach gekoppelt sein. Der Server wird getrennt geprüft.</p>
          </div>
        </div>
      {/if}
      <button type="button" class="primary" disabled={!key || busy || loading || (key !== "publish" && !summary) || active.some(g => g.selection === key)} onclick={() => change(key,true)}>Für dieses Gerät freigeben</button>
      {#if error}<p role="alert">{error}</p>{/if}
    {/if}
  </details>
{:else if shortcut}
  <p>Verbinde zuerst einen Mac oder ein Android-Gerät, um deine Auswahl dort zu sichern.</p>
{/if}

<style>
  details { scroll-margin-block: 80px; border-radius: var(--radius); background: var(--surface); padding: 16px 18px; box-shadow: inset 0 0 0 1px var(--rule); }
  .estimate { padding: 12px; background: var(--ground); border-radius: var(--control); overflow-wrap: anywhere; }
  .coverage { padding-top: 10px; margin-top: 10px; border-top: 1px solid var(--rule); }
  .coverage p { margin-top: 4px; }
  .coverage ul { font-size: 13px; padding-left: 18px; line-height: 1.45; }
  .audit { padding: 12px 0; overflow-wrap: anywhere; }
  .audit p { margin-top: 6px; }
  .audit [role=alert] { color: var(--ink); font-weight: 580; }
  summary { cursor: pointer; font-weight: 580; }
  details > :not(summary) { margin-top: 12px; }
  p { color: var(--muted); font-size: 13px; line-height: 1.5; }
  label { display: grid; gap: 5px; font-size: 13px; }
  input, select { font: inherit; border: 1px solid var(--rule); border-radius: var(--control); color: var(--ink); background: var(--ground); width: 100%; min-width: 0; padding: 10px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-block: 10px; border-block: 1px solid var(--rule); }
  .row > div { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
  strong { font-size: 14px; }
  button { max-width: 100%; white-space: normal; }
</style>
