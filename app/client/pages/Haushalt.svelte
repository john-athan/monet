<script lang="ts">
  // Haushalt: your name and your style, and the people who share this Monet. Everyone sees everyone's photos;
  // each person changes only their own. Whoever verwaltet invites, makes a new link for a lost phone, and takes
  // access away (the accounts module's rules, docs/accounts.md). A link makes a passkey for the person it names.
  import type { Theme } from "../../shared/types";
  import type { AccountLink, AccountMember } from "../../shared/accounts";
  import { api, post } from "../lib/api";
  import { house, loadHousehold, saveProfile, toast, genitive, within } from "../lib/state.svelte";
  import { THEMES, themeOf } from "../lib/theme";
  import { count } from "../lib/format";
  import Icon from "../components/Icon.svelte";
  import Link from "../components/Link.svelte";
  import SettingsHeader from "../components/SettingsHeader.svelte";
  import Painting from "../components/Painting.svelte";

  const me = $derived(house.members.find(m => m.id === house.me));
  const others = $derived(house.members.filter(m => m.id !== house.me));
  let name = $state(""), named = false;
  $effect(() => { if (me && !named) { name = me.name; named = true; } });
  let guestName = $state(""), guestTheme = $state<Theme>("monet"), busy = $state(false);
  let link = $state<AccountLink | null>(null), linkFor = $state(""), asking = $state<string | null>(null);
  const until = (ms: number) => new Date(ms).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
  let accs = $state<AccountMember[]>([]);
  const acc = (id: number) => accs.find(a => a.id === id);
  const admin = $derived(acc(house.me)?.role === "admin");
  const admins = $derived(accs.filter(a => a.role === "admin").map(a => a.name));
  let saving = $state(false), loadError = $state("");
  async function loadAll() {
    loadError = "";
    if (!await loadHousehold()) loadError = "Der Haushalt konnte nicht geladen werden.";
    try { accs = await api<AccountMember[]>("/api/members"); }
    catch (e: any) { loadError = e.message; }
  }
  $effect(() => { loadAll(); });

  async function save(changes: { name?: string; theme?: Theme }) {
    if (!me || saving || changes.theme === me.theme) return;
    saving = true;
    try {
      await saveProfile(changes);
      if (changes.name) { name = me.name; toast("Dein Name ist gespeichert."); }
    } catch (e: any) { toast(e.message); }
    finally { saving = false; }
  }
  function rename(e: Event) {
    e.preventDefault();
    if (name.trim() && name.trim() !== me?.name) save({ name: name.trim() });
  }
  async function invite(e: Event) {
    e.preventDefault(); if (busy || !guestName.trim()) return; busy = true;
    try { link = await post<AccountLink>("/api/members", { name: guestName.trim(), theme: guestTheme }); linkFor = guestName.trim(); guestName = ""; await loadAll(); }
    catch (err: any) { toast(err.message); } finally { busy = false; }
  }
  async function again(id: number, who: string) { try { link = await post<AccountLink>(`/api/members/${id}/link`); linkFor = who; asking = null; await loadAll(); } catch (e: any) { toast(e.message); } }
  async function setRole(id: number, role: "admin" | "member") { try { await api(`/api/members/${id}`, { method: "PATCH", json: { role } }); asking = null; await loadAll(); } catch (e: any) { toast(e.message); } }
  async function remove(id: number, who: string) {
    try {
      const r = await api<{ result: "deleted" | "revoked" }>(`/api/members/${id}`, { method: "DELETE" });
      if (link?.member === id) link = null;
      asking = null; await loadAll();
      toast(r.result === "deleted" ? `Die Einladung für ${who} ist zurückgezogen.` : `${who} hat keinen Zugang mehr. Die Fotos bleiben.`);
    } catch (e: any) { toast(e.message); }
  }
  const ask = (k: string) => (asking = asking === k ? null : k);
  const standing = (id: number, joined: boolean) => {
    const a = acc(id);
    if (!a) return joined ? "" : ", eingeladen, noch kein Passkey";
    const r = a.role === "admin" ? ", verwaltet" : "";
    if (a.status === "active") return r;
    if (a.status === "invited") return a.link ? `${r}, eingeladen bis ${until(a.link.expiresAt)}` : `${r}, eingeladen`;
    return `${r}, ohne Zugang`;
  };
  const linkText = $derived(!link ? "" : link.purpose === "join" ? `Schick ${linkFor} diesen Link. Er gilt bis ${until(link.expiresAt)} und nur einmal. Damit legt ${linkFor} den eigenen Passkey an.`
    : link.purpose === "recover" ? `Schick ${linkFor} diesen Link. Er gilt bis ${until(link.expiresAt)} und nur einmal. Der neue Passkey ersetzt die bisherigen von ${linkFor} und meldet alle Browser ab.`
    : `Öffne diesen Link auf dem anderen Gerät. Er gilt eine Stunde und nur einmal.`);
  async function copy() { if (!link) return; try { await navigator.clipboard.writeText(link.link); toast("Der Link ist kopiert."); } catch { toast("Kopieren ging nicht. Markiere den Link von Hand."); } }
</script>

<main class="settings-page">
  <SettingsHeader />
  {#if loadError}<p class="problem" role="alert">{loadError}<button type="button" class="secondary" onclick={loadAll}>Erneut versuchen</button></p>{/if}
  <section aria-labelledby="h-stil">
    <h2 id="h-stil" class="h">Dein Stil</h2>
    <p class="m">Dein Stil gilt für alle, die deine Fotos ansehen. Das Licht wählst du auf jedem Gerät selbst.</p>
    <div class="styles" role="group" aria-labelledby="h-stil" aria-busy={saving}>
      {#each THEMES as t (t.key)}
        <button type="button" class="style" aria-pressed={me?.theme === t.key} aria-label={t.painter} title={t.motif} disabled={!me || saving} onclick={() => save({ theme: t.key })}>
          <span class="scene"><Painting theme={t.key} /></span>
          <span class="legend">
            <span class="artist" class:italic={t.key === "magritte"} style={t.swatch}>{t.painter}</span>
            <span class="palette" aria-hidden="true" style={t.swatch}>
              {#each ["water", "teich", "garten", "esszimmer", "atelier"] as paint}<span style="background:var(--{paint})"></span>{/each}
            </span>
          </span>
          {#if me?.theme === t.key}<span class="on"><Icon name="check" size={16} sw={2.6} /></span>{/if}
        </button>
      {/each}
    </div>
  </section>
  <div class="cols">
      <section aria-labelledby="h-name" class="col">
        <h2 id="h-name" class="h">Dein Name</h2>
        <form onsubmit={rename}><input type="text" disabled={!me || saving} bind:value={name} maxlength="40" aria-label="Dein Name" /><button type="submit" class="secondary" disabled={!me || saving || !name.trim() || name.trim() === me?.name}>Speichern</button></form>
        <p class="m small">Unter diesem Namen sehen die anderen deine Fotos.</p>
      </section>

      <section aria-labelledby="h-wer" class="col">
        <h2 id="h-wer" class="h">Wer dabei ist</h2>
        <div class="list">
          {#if me}
            <div class="row">
              <span class="portrait"><Painting theme={me.theme} /></span><span class="tx"><b>{me.name}</b><span class="m small">Du, {themeOf(me.theme).painter}, {count(me.count, "Foto", "Fotos")}{standing(me.id, true)}</span></span>
              {#if admin && admins.length > 1}{#if asking === `r${me.id}`}<button type="button" class="danger" onclick={() => setRole(me.id, "member")}>Wirklich abgeben</button>{:else}<button type="button" class="quiet" onclick={() => ask(`r${me.id}`)}>Verwaltung abgeben</button>{/if}{/if}
            </div>
          {/if}
          {#each others as m (m.id)}
            {@const a = acc(m.id)}
            <div class="row">
              <span class="portrait"><Painting theme={m.theme} /></span>
              <span class="tx"><b>{m.name}</b><span class="m small">{themeOf(m.theme).painter}{m.joined || m.count ? `, ${count(m.count, "Foto", "Fotos")}` : ""}{standing(m.id, m.joined)}</span></span>
              {#if m.joined || m.count}<Link href={within("/", m.id)} raw class="chipb">{genitive(m.name)} Mediathek</Link>{/if}
              {#if admin && a}
                <span class="acts">
                  <button type="button" class="quiet" onclick={() => again(m.id, m.name)}>{a.status === "active" ? "Neuer Passkey" : "Neuer Link"}</button>
                  {#if a.status === "active"}<button type="button" class="quiet" onclick={() => setRole(m.id, a.role === "admin" ? "member" : "admin")}>{a.role === "admin" ? "Verwaltung nehmen" : "Verwalten lassen"}</button>{/if}
                  {#if asking === `x${m.id}`}<button type="button" class="danger" onclick={() => remove(m.id, m.name)}>{a.status === "active" ? "Wirklich Zugang nehmen" : "Wirklich zurückziehen"}</button>
                  {:else if a.status !== "none"}<button type="button" class="quiet" onclick={() => ask(`x${m.id}`)}>{a.status === "active" ? "Zugang nehmen" : "Zurückziehen"}</button>{/if}
                </span>
              {/if}
            </div>
          {/each}
        </div>
        {#if admin}
          <form onsubmit={invite} class="inv">
            <input type="text" bind:value={guestName} maxlength="40" placeholder="Name" aria-label="Name der neuen Person" />
            <span class="choice">
              <select bind:value={guestTheme} aria-label="Stil der neuen Person">{#each THEMES as t}<option value={t.key}>{t.painter}</option>{/each}</select>
              <span class="chev"><Icon name="chevron" size={16} /></span>
            </span>
            <button type="submit" class="primary" disabled={busy || !guestName.trim()}>Einladen</button>
          </form>
        {:else if admins.length}
          <p class="m small">Einladen und einen neuen Passkey für ein verlorenes Telefon geben kann, wer hier verwaltet: {admins.join(", ")}.</p>
        {/if}
        {#if link}
          <div class="link" role="status">
            <p>{linkText}</p>
            <code>{link.link}</code>
            <button type="button" class="secondary ic1" aria-label="Link kopieren" title="Link kopieren" onclick={copy}><Icon name="folge" size={20} /></button>
          </div>
        {/if}
      </section>
  </div>
</main>
<style>
  .problem { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .h { font-size: clamp(26px, 2.4vw, 32px); margin-bottom: 6px; }
  .m { color: var(--muted); font-size: 14.5px; }
  .small { font-size: 13px; }
  .styles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: clamp(12px, 1.65vw, 22px); margin-top: 18px; }
  .style { position: relative; display: flex; flex-direction: column; padding: 0; border: 0; border-radius: var(--radius); min-width: 0; text-align: left; background: var(--surface); color: var(--ink); box-shadow: 0 0 0 1px var(--hairline), var(--lift); }
  .style[aria-pressed=true] { box-shadow: 0 0 0 3px var(--ground), 0 0 0 5px var(--water); }
  .scene { width: 100%; aspect-ratio: 1.83; min-height: 0; display: block; position: relative; overflow: hidden; border-radius: var(--radius) var(--radius) 0 0; }
  .scene :global(img) { transition: transform .6s var(--ease); position: absolute; inset: 0; }
  .style:enabled:hover .scene :global(img) { transform: scale(1.05); }
  .legend { width: 100%; display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 9px; padding: 16px 18px 17px; }
  .artist { font: 400 clamp(18px, 1.8vw, 24px)/1.2 var(--font-display); letter-spacing: -.032em; }
  .artist.italic { font-style: italic; }
  .palette { display: flex; gap: 3px; }
  .palette span { width: 14px; height: 14px; border-radius: 50%; }
  .on { position: absolute; top: 12px; right: 12px; display: grid; place-items: center; width: 29px; height: 29px; border-radius: 50%; background: var(--surface); color: var(--ink); box-shadow: var(--lift); }
  .cols { display: grid; grid-template-columns: minmax(290px, .75fr) minmax(0, 1.25fr); gap: clamp(24px, 4vw, 46px); align-items: flex-start; }
  .col { min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .list { border-radius: var(--radius); background: var(--surface); box-shadow: inset 0 0 0 1px var(--hairline); }
  .row { display: flex; align-items: center; gap: 10px 12px; padding: 15px 18px; flex-wrap: wrap; }
  .row + .row { border-top: 1px solid var(--hairline); }
  .portrait { flex: none; width: 42px; height: 42px; overflow: hidden; border-radius: var(--control); }
  .tx { flex: 1; min-width: 140px; display: flex; flex-direction: column; }
  .tx b { font-weight: 650; }
  .acts { display: flex; flex-wrap: wrap; gap: 4px; flex-basis: 100%; padding-left: 46px; }
  .danger { min-height: 40px; padding: 0 14px; border: 0; border-radius: var(--pill); background: var(--sun); color: var(--deep); font-weight: 650; font-size: 14px; }
  form { display: flex; flex-wrap: wrap; gap: 9px; }
  input { flex: 1 1 126px; }
  .choice { flex: 1 1 168px; position: relative; min-width: 0; }
  .choice select { appearance: none; -webkit-appearance: none; padding-right: 36px; cursor: pointer; }
  .chev { position: absolute; pointer-events: none; right: 12px; top: 50%; transform: translateY(-50%) rotate(90deg); display: grid; color: var(--muted); }
  .ic1 { width: 44px; height: 44px; padding: 0; display: grid; place-items: center; }
  .quiet { min-height: 38px; padding: 0 9px; border: 0; border-radius: var(--pill); background: transparent; color: var(--muted); font-weight: 560; font-size: 13.5px; }
  .quiet:hover { background: var(--surface-2); color: var(--ink); }
  .list :global(.chipb) { min-height: 38px; display: inline-flex; align-items: center; padding: 0 14px; border-radius: var(--pill); background: var(--surface-2); font-size: 13.5px; font-weight: 600; }
  .list :global(.chipb:hover) { background: var(--surface-3); }
  .link { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 16px 18px; border-radius: var(--radius); background: var(--tint); }
  code { display: block; max-width: 100%; overflow-x: auto; padding: 10px 12px; border-radius: var(--control); background: var(--surface); font-size: 13px; white-space: nowrap; }
  @media (max-width: 970px) { .legend { align-items: flex-start; flex-direction: column; padding: 13px; } .acts { padding-left: 0; } }
  @media (max-width: 780px) { .cols { grid-template-columns: minmax(0, 1fr); } .col form:not(.inv) { max-width: 460px; } }
  @media (max-width: 620px) {
    .styles { grid-template-columns: 1fr; gap: 14px; }
    .style { flex-direction: row; align-items: center; }
    .scene { flex: none; width: 35%; aspect-ratio: 1.48; border-radius: var(--radius) 0 0 var(--radius); }
    .legend { flex: 1; padding: 0 5px 0 15px; }
    .artist { font-size: clamp(16px, 4.65vw, 22px); }
    .palette span { width: 12px; height: 12px; }
    .on { position: static; flex: none; margin-right: 12px; background: var(--water); color: var(--on-ink); width: 24px; height: 24px; }
    .row { padding: 14px; }
    .m { font-size: 14px; }
    .small { font-size: 13px; }
    .inv input { flex-basis: 100%; }
  }
</style>
