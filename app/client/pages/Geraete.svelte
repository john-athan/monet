<script lang="ts">
  // Geräte und Sicherung: what this phone backs up, private folders, where the photos live, the devices, extra copies,
  // how far the analysis is. On a phone its own switches come first; the app around the page answers for them.
  import type { DeviceOut } from "../../shared/types";
  import type { AccountLink, AccountPairing, AccountPasskey, AccountSession } from "../../shared/accounts";
  import { api, post } from "../lib/api";
  import { app, toast } from "../lib/state.svelte";
  import { status, loadStatus } from "../lib/stores.svelte";
  import { darkroomStatus } from "../lib/ml-api";
  import { deviceLabel, logout as signOut, register, passkeyMessage, passkeysSupported } from "../lib/passkeys";
  import { ago, bytes, num, count } from "../lib/format";
  import Icon from "../components/Icon.svelte";
  import SettingsHeader from "../components/SettingsHeader.svelte";
  import Sheet from "../components/Sheet.svelte";
  import ImportSheet from "../components/ImportSheet.svelte";
  import ExtraCopies from "../components/ExtraCopies.svelte";
  import PhoneBackup from "../components/PhoneBackup.svelte";
  import PrivateFolders from "../components/PrivateFolders.svelte";
  import ServerCheck from "../components/ServerCheck.svelte";
  import { onAndroid, phone } from "../lib/phone.svelte";

  let devices = $state<DeviceOut[]>([]), sessions = $state<AccountSession[]>([]), creds = $state<AccountPasskey[]>([]);
  let importing = $state(false), asking = $state<string | null>(null), pair = $state<AccountPairing | null>(null), now = $state(Date.now());
  let keyName = $state(deviceLabel()), busy = $state(false), addLink = $state<AccountLink | null>(null);
  const s = $derived(status.s);
  let loadError = $state(""), loading = $state(true);
  async function load() {
    loading = true; loadError = "";
    const statusOK = loadStatus();
    try {
      [devices, sessions, creds] = await Promise.all([api<DeviceOut[]>("/api/devices"), api<AccountSession[]>("/api/sessions"), api<AccountPasskey[]>("/api/passkeys")]);
      if (!await statusOK) loadError = "Der Sicherungsstand konnte nicht geladen werden.";
    } catch (e: any) { loadError = e.message; }
    finally { loading = false; }
  }
  $effect(() => { load(); const t = setInterval(() => { now = Date.now(); }, 1000); return () => clearInterval(t); });

  const live = $derived(devices.filter(d => !d.revokedAt));
  const mac = $derived(live.find(d => d.kind === "mac"));
  const chain = $derived([
    { name: "Telefon und Mac", icon: "telefon", holds: "Laden neue Fotos hoch, sobald sie entstehen.", state: !s ? "" : s.lastUpload ? `Zuletzt ${ago(s.lastUpload)}` : "Noch nichts hochgeladen", c: "--atelier" },
    { name: "Dein Server", icon: "ablage", holds: "Hier liegen die Originale.", state: s ? `${num(s.items + s.videos)} Fotos und Videos, ${bytes(s.bytes)}` : "", c: "--water" },
    { name: "Festplatte am Mac", icon: "laptop", holds: "Fotos und Videos, deren Kopie in den letzten 30 Tagen geprüft wurde.", state: !s || loading || loadError ? "" : s.verifiedCopy?.last ? `${num(s.verifiedCopy.n)} von ${num(s.items + s.videos)} geprüft, zuletzt ${ago(s.verifiedCopy.last)}` : mac ? "Noch keine aktuelle Prüfung" : "Noch kein Mac verbunden", c: "--esszimmer" },
  ]);
  const stages = $derived(s ? [
    { name: "Vorschaubilder", ...s.stages.thumbs }, { name: "Bildinhalt für die Suche", ...s.stages.clip }, { name: "Gesichter", ...s.stages.faces },
    { name: "Text in Bildern", ...s.stages.ocr }, { name: "Dinge im Bild", ...s.stages.labels },
    ...(s.files?.total ? [{ name: "Dateien für die Suche", ...s.files }] : []), ...(s.speech?.total ? [{ name: "Gesprochenes in Videos und Aufnahmen", ...s.speech }] : []),
  ].map(x => ({ ...x, pct: x.total ? Math.max(0, Math.min(100, Math.floor((x.done / x.total) * 1000) / 10)) : 0 })) : []);
  const dr = $derived($darkroomStatus);
  const drText = $derived(dr.state === "working" ? `Arbeitet: ${num(dr.pending)} ${dr.files ? (dr.pending === 1 ? "Datei wartet" : "Dateien warten") : dr.pending === 1 ? "Foto wartet" : "Fotos warten"}, ${num(dr.done)} fertig` : dr.state === "loading" ? "Lädt die Modelle" : dr.state === "paused" ? "Pausiert, solange die Seite im Hintergrund ist" : dr.state === "error" ? "Hat ein Problem, versucht es später wieder" : app.wide ? "Wartet auf neue Fotos" : "Läuft nur auf dem Computer, solange die Seite offen ist");
  const roles = (d: DeviceOut) => [d.scopes.includes("upload") ? "lädt hoch" : "", d.scopes.includes("index") ? "analysiert" : "", d.kind === "mac" ? "zweite Kopie" : "", d.scopes.includes("babelfisch") || d.scopes.includes("activity") ? "nur lesen" : ""].filter(Boolean);
  const seen = (d: DeviceOut) => d.lastSeenAt && now - d.lastSeenAt < 120_000 ? "gerade aktiv" : ago(d.lastSeenAt);

  const here = $derived(onAndroid || !!phone.app);
  let babelfisch = $state(false), pairingBusy = $state(false), pairing = $state(false);
  let opener = $state<HTMLButtonElement>();
  const title = $derived(babelfisch ? "Babelfisch verbinden" : "Gerät verbinden");
  function showPairing(open: boolean) {
    pairing = open;
    if (!open) void load();
  }
  async function copyPair() {
    if (!pair || !left) return;
    try { await navigator.clipboard.writeText(pair.code); toast("Der Code ist kopiert."); }
    catch { toast("Markiere den Code und kopiere ihn von Hand."); }
  }
  async function newPair(forBabelfisch: boolean, trigger?: HTMLButtonElement) {
    if (pairingBusy) return;
    if (trigger) opener = trigger;
    pairingBusy = true;
    try {
      pair = await post<AccountPairing>("/api/devices/pair" + (forBabelfisch ? "?kind=babelfisch" : ""));
      now = Date.now(); babelfisch = forBabelfisch; pairing = true;
    }
    catch (e: any) { toast(e.message); } finally { pairingBusy = false; }
  }
  const left = $derived(pair ? Math.max(0, Math.floor((pair.expiresAt - now) / 1000)) : 0);
  const code = $derived(pair ? pair.code.replace(/(.{4})(?=.)/g, "$1 ") : "");
  async function remove(kind: "devices" | "sessions" | "passkeys", id: string | number) {
    try { await api(`/api/${kind}/${id}`, { method: "DELETE" }); asking = null; await load(); } catch (e: any) { toast(e.message); }
  }
  async function addKey(e: Event) {
    e.preventDefault(); busy = true;
    try { await register(keyName.trim() || "Passkey"); toast("Der Passkey ist hinzugefügt."); await load(); } catch (err: any) { toast(passkeyMessage(err, "de")); } finally { busy = false; }
  }
  // for a device that cannot use this one's passkey (no phone nearby for the QR code): a link that adds one more, for an hour
  async function newAddLink() { try { addLink = await post<AccountLink>("/api/account/link"); } catch (e: any) { toast(e.message); } }
  async function copyLink() { if (!addLink) return; try { await navigator.clipboard.writeText(addLink.link); toast("Der Link ist kopiert."); } catch { toast("Kopieren ging nicht. Markiere den Link von Hand."); } }
  async function logout() {
    try { await signOut(); location.replace("/login"); }
    catch (e: any) { toast(e.message); }
  }
  const ask = (k: string) => (asking = asking === k ? null : k);
</script>

<main class="settings-page">
  <SettingsHeader devices />
  {#if loadError}<p class="problem" role="alert">{loadError}<button type="button" class="secondary" onclick={load}>Erneut versuchen</button></p>{/if}
  {#if here}<div class="cols"><PhoneBackup /><PrivateFolders {devices} /></div>{/if}
  <section aria-label="Wo deine Fotos liegen" class="chain">
    {#each chain as c}
      <div class="blk" style="--pigment:var({c.c})">
        <span class="ic"><Icon name={c.icon} size={23} /></span>
        <h2>{c.name}</h2>
        <p>{c.holds}</p>
        <p class="tnum m">{c.state}</p>
      </div>
    {/each}
  </section>
  <ServerCheck />
  <div class="cols">
      <section aria-label="Geräte" class="col">
        <div class="hh"><h2 class="h">Geräte</h2><button type="button" class="primary connect" aria-label="Gerät verbinden" title="Gerät verbinden" disabled={pairingBusy} onclick={e => newPair(false, e.currentTarget)}><Icon name="plus" size={18} sw={1.9} />Verbinden</button></div>
        <div class="list">
          {#each live as d (d.id)}
            <div class="dev">
              <span class="ic"><Icon name={d.scopes.includes("babelfisch") || d.scopes.includes("activity") ? "verbinden" : d.kind === "mac" ? "laptop" : "telefon"} size={20} /></span>
              <span class="tx">
                <span class="nm"><b>{d.name}</b>{#if d.id === phone.app?.device}<span class="tag">dieses Telefon</span>{/if}<span class="tnum m s">{seen(d)}</span></span>
                <span class="d">{d.scopes.includes("babelfisch") ? "Babelfisch liest deine eigene Bibliothek." : d.scopes.includes("activity") ? "Liest, was du an einem Tag in Monet gemacht hast." : d.uploads ? `${count(d.uploads, "Datei", "Dateien")} hochgeladen.` : "Hat noch nichts hochgeladen."}{d.kind === "android" && d.id !== phone.app?.device ? " Seine Ordner wählst du in Monet auf dem Telefon, auf dieser Seite." : ""}</span>
                <span class="roles">{#each roles(d) as r}<span>{r}</span>{/each}</span>
              </span>
              {#if asking === `d${d.id}`}<button type="button" class="danger" onclick={() => remove("devices", d.id)}>Wirklich entfernen</button>{:else}<button type="button" class="quiet ic1" onclick={() => ask(`d${d.id}`)} aria-label="{d.name} entfernen" title="Entfernen"><Icon name="papierkorb" size={20} /></button>{/if}
            </div>
          {:else}{#if !loadError}<p class="m pad">{loading ? "Geräte werden geladen …" : "Noch kein Gerät verbunden."}</p>{/if}{/each}
          <div class="dev">
            <span class="ic"><Icon name="tablet" size={20} /></span>
            <span class="tx"><span class="nm"><b>Dieser Browser</b></span><span class="d">Zum Ansehen und Importieren. Die Suche läuft auf dem Server.</span><span class="roles"><button type="button" class="chipb" aria-label="Fotos importieren" title="Fotos importieren" onclick={() => (importing = true)}><Icon name="cloud" size={18} />Importieren</button></span></span>
          </div>
        </div>
        <div class="hh helper"><span class="m">Babelfisch darf deine Bibliothek durchsuchen, Texte lesen und Vorschaubilder abrufen.</span><button type="button" class="secondary ic1" aria-label="Babelfisch verbinden" title="Babelfisch verbinden" disabled={pairingBusy} onclick={e => newPair(true, e.currentTarget)}><Icon name="verbinden" size={20} sw={1.9} /></button></div>
        <ExtraCopies {devices} />
      </section>

      <div class="col wide">
      {#if !here}<PrivateFolders {devices} />{/if}
      <section aria-label="Bildanalyse" class="col">
        <h2 class="h">Bildanalyse</h2>
        <div class="box">
          {#each stages as st}
            <div class="stage">
              <span class="sl"><span class="label">{st.name}</span><span class="tnum m">{num(st.done)} von {num(st.total)}</span></span>
              <span role="meter" aria-label={st.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={st.pct} class="meter"><span style="width:{st.pct}%;background:{st.pct >= 100 ? 'var(--water)' : 'var(--sun)'}"></span></span>
            </div>
          {/each}
          <div class="stage">
            <span class="sl"><span class="label">Dunkelkammer in diesem Browser</span></span>
            <p class="m small" role="status">{drText}</p>
          </div>
          <p class="m small">Gesichter, Dinge und Dateien erkennt ein Browser mit offener Monet-Seite oder das MacBook, Gesprochenes schreibt das MacBook mit. Text in Bildern liest der Server selbst, dazu übernimmt er die Suche und das Gruppieren der Gesichter.</p>
        </div>
      </section>
      </div>
    </div>

    <div class="cols">
      <section aria-label="Sitzungen" class="col">
        <h2 class="h">Sitzungen</h2>
        <div class="list">
          {#each sessions as x (x.id)}
            <div class="dev">
              <span class="ic"><Icon name={x.kind === "device" ? "telefon" : "laptop"} size={20} /></span>
              <span class="tx"><span class="nm"><b>{x.device ?? x.userAgent ?? "Browser"}</b>{#if x.current}<span class="tag">dieses Gerät</span>{/if}</span><span class="d tnum">Angemeldet {ago(x.createdAt)}, zuletzt aktiv {ago(x.lastSeenAt)}</span></span>
              {#if !x.current}{#if asking === `s${x.id}`}<button type="button" class="danger" onclick={() => remove("sessions", x.id)}>Wirklich abmelden</button>{:else}<button type="button" class="quiet ic1" onclick={() => ask(`s${x.id}`)} aria-label="{x.device ?? x.userAgent ?? 'Browser'} abmelden" title="Abmelden"><Icon name="abmelden" size={20} /></button>{/if}{/if}
            </div>
          {/each}
        </div>
      </section>
      <section aria-label="Passkeys" class="col">
        <h2 class="h">Passkeys</h2>
        <div class="list">
          {#each creds as c (c.id)}
            <div class="dev">
              <span class="ic"><Icon name="check" size={20} /></span>
              <span class="tx"><span class="nm"><b>{c.name}</b></span><span class="d tnum">Angelegt {ago(c.createdAt)}, zuletzt benutzt {ago(c.lastUsedAt)}</span></span>
              {#if creds.length > 1}{#if asking === `c${c.id}`}<button type="button" class="danger" onclick={() => remove("passkeys", c.id)}>Wirklich entfernen</button>{:else}<button type="button" class="quiet ic1" onclick={() => ask(`c${c.id}`)} aria-label="{c.name} entfernen" title="Entfernen"><Icon name="papierkorb" size={20} /></button>{/if}{:else}<span class="m s">der letzte bleibt</span>{/if}
            </div>
          {/each}
        </div>
        {#if passkeysSupported()}
          <form onsubmit={addKey}><input type="text" bind:value={keyName} aria-label="Name des neuen Passkeys" /><button type="submit" class="secondary" disabled={busy}>Weiteren Passkey hinzufügen</button></form>
        {/if}
        {#if addLink && addLink.expiresAt > now}
          <div class="pair" role="status">
            <p class="m">Öffne diesen Link auf dem anderen Gerät. Er gilt eine Stunde und nur einmal und legt dort einen weiteren Passkey für dich an.</p>
            <code>{addLink.link}</code>
            <button type="button" class="secondary ic1" aria-label="Link kopieren" title="Link kopieren" onclick={copyLink}><Icon name="folge" size={20} /></button>
          </div>
        {:else}
          <button type="button" class="quiet out" onclick={newAddLink}>Link für ein Gerät ohne diesen Passkey</button>
        {/if}
        <button type="button" class="quiet out" onclick={logout}>Hier abmelden</button>
      </section>
    </div>
</main>
<ImportSheet bind:open={importing} />
<Sheet bind:open={() => pairing, showPairing} label={title} returnFocus={opener}>
  <h2 class="h">{title}</h2>
  {#if pair && left > 0}
    <div class="entry">
      <div class="key">
        <span class="sr">Code {pair.code.split("").join(" ")}</span><samp class="code" aria-hidden="true">{code}</samp>
        <button type="button" class="secondary ic1" aria-label="Code kopieren" title="Code kopieren" onclick={copyPair}><Icon name="folge" size={20} /></button>
      </div>
      <p class="m small">Einmal gültig, noch <b class="tnum" role="timer">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</b> Minuten</p>
    </div>
    {#if babelfisch}
      <p>Gib diesen Code in Babelfisch unter „Monet“ ein. Damit kann Babelfisch deine Bibliothek durchsuchen, Texte lesen und Vorschaubilder abrufen.</p>
    {:else}
      <div class="steps">
        <div><Icon name="laptop" size={22} /><p><b>Am Mac</b>Öffne Monet in der Menüleiste und wähle „Gerät verbinden“.</p></div>
        <div><Icon name="telefon" size={22} /><p><b>Auf Android</b>Tippe in der Monet-App auf „Verbinden“. Erlaube danach den Zugriff auf deine Fotos.</p></div>
      </div>
      <p>Gib den Code und diese Serveradresse ein.</p>
      <code class="address">{location.origin}</code>
    {/if}
    <button type="button" class="primary" onclick={() => showPairing(false)}>Fertig</button>
  {:else}
    <p class="m" role="status">Der Code ist abgelaufen.</p>
    <button type="button" class="primary" disabled={pairingBusy} onclick={() => newPair(babelfisch)}>Neuen Code erzeugen</button>
  {/if}
</Sheet>

<style>
  .problem { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .m { color: var(--muted); } .s,.small { font-size: 13px; font-weight: 400; } .pad { padding: 16px 18px; }
  .chain { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: clamp(12px, 1.65vw, 22px); }
  .blk { min-width: 0; padding: 20px; border-radius: var(--radius); background: color-mix(in srgb, var(--pigment) 8%, var(--ground)); display: flex; flex-direction: column; gap: 6px; }
  .blk .ic { color: color-mix(in srgb, var(--pigment) 70%, var(--ink)); background: var(--surface); margin-bottom: 12px; }
  .blk h2 { font-size: clamp(22px, 2vw, 26px); }
  .blk p { font-size: 14.5px; }
  .blk p.m { font-size: 13.5px; padding-top: 6px; margin-top: auto; }
  .cols { display: grid; grid-template-columns: minmax(0, 1.04fr) minmax(0, 1fr); align-items: start; gap: clamp(24px, 3vw, 36px); }
  .col { min-width: 0; display: flex; flex-direction: column; gap: 13px; }
  .wide { gap: clamp(24px, 3vw, 36px); }
  .hh { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .h { font-size: clamp(26px, 2.4vw, 32px); line-height: 42px; }
  .helper { font-size: 14px; }
  .list, .box { border-radius: var(--radius); background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule); }
  .box { display: flex; flex-direction: column; gap: 14px; padding: 18px; }
  .dev { display: flex; gap: 14px; padding: 16px 18px; align-items: flex-start; } .dev + .dev { border-top: 1px solid var(--rule); }
  .ic { width: 40px; height: 40px; flex: none; border-radius: var(--control); background: var(--surface-2); display: grid; place-items: center; }
  .tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; } .nm { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; } .nm b { font-weight: 650; } .d { font-size: 14px; }
  .chipb { gap: 5px; }
  .roles { display: flex; gap: 6px; flex-wrap: wrap; padding-top: 2px; }
  .roles > span, .tag { height: 24px; padding: 0 9px; display: inline-flex; align-items: center; border-radius: var(--control); background: var(--surface-2); font-size: 12.5px; font-weight: 600; }
  .chipb { display: inline-flex; align-items: center; color: inherit; min-height: 32px; padding: 0 12px; border: 0; border-radius: 16px; background: var(--surface-2); font-size: 13px; font-weight: 650; } .chipb:hover { background: var(--surface-3); }
  .quiet { min-height: 44px; padding: 0 12px; border: 0; border-radius: var(--pill); background: transparent; color: var(--muted); font-weight: 600; font-size: 14px; } .quiet:hover { background: var(--surface-2); color: var(--ink); }
  .danger { min-height: 44px; padding: 0 14px; border: 0; border-radius: var(--pill); background: var(--sun); color: var(--deep); font-weight: 700; font-size: 14px; }
  .out { align-self: flex-start; }
  .ic1 { flex: none; width: 44px; height: 44px; padding: 0; display: grid; place-items: center; }
  .stage { display: flex; flex-direction: column; gap: 5px; } .sl { display: flex; justify-content: space-between; gap: 10px; font-size: 14px; } .sl .m { white-space: nowrap; } .label { font-weight: 580; }
  .meter { position: relative; height: 6px; border-radius: var(--photo); background: var(--surface-2); overflow: hidden; display: block; } .meter span { position: absolute; left: 0; top: 0; bottom: 0; border-radius: var(--photo); transition: width .32s var(--ease); }
  .pair { padding: 18px; border-radius: var(--radius); background: var(--ess-soft); box-shadow: inset 0 0 0 1px var(--ess-rule); display: flex; flex-direction: column; gap: 12px; }
  .entry { display: grid; gap: 6px; padding: 14px 16px; border-radius: var(--control); background: var(--surface-2); }
  .key { container-type: inline-size; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .code { font: 520 clamp(19px, calc(16cqw - 10px), 56px)/1.1 ui-monospace, Menlo, Consolas, monospace; letter-spacing: .04em; user-select: all; -webkit-user-select: all; white-space: pre; }
  .steps { display: grid; gap: 14px; margin-block: 4px; }
  .steps > div { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 10px; font-size: 14px; color: var(--muted); }
  .steps b { color: var(--ink); display: block; font-size: 15px; }
  .address { background: var(--surface-2); margin: -6px 0 4px; overflow-wrap: anywhere; white-space: normal; user-select: all; }
  form { display: flex; flex-wrap: wrap; gap: 8px; }
  code { display: block; max-width: 100%; overflow-x: auto; padding: 10px 12px; border-radius: 10px; background: var(--surface); font-size: 13px; white-space: nowrap; }
  input { flex: 1 1 140px; }
  .dev > .s { max-width: 7em; }
  @media (max-width: 820px) {
    .cols { grid-template-columns: minmax(0, 1fr); }
    .dev { padding: 15px; gap: 10px; }
    .chain { gap: 10px; }
    .blk { padding: 16px; }
  }
  @media (max-width: 710px) {
    .chain { grid-template-columns: minmax(0, 1fr); }
    .blk { display: grid; grid-template-columns: 39px minmax(0,1fr); gap: 4px 12px; padding: 14px; }
    .blk .ic { grid-row: span 3; width: 38px; height: 38px; }
    .blk p.m { padding-top: 0; }
    .blk p { font-size: 14px; }
    .dev { flex-wrap: wrap; }
    .dev .tx { min-width: min(60%, 148px); }
    .dev > .danger { margin-left: auto; }
    .sl { flex-wrap: wrap; gap: 2px 6px; }
  }
</style>
