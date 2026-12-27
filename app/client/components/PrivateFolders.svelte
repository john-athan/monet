<script lang="ts">
  // Files that go to the server but not into the household's library. Choosing them needs the device's own file dialog,
  // so each device does that itself; whether it may send them is decided here (docs/replicas.md, `publish`).
  import { appLink, change, phone } from "../lib/phone.svelte";
  import { grant, grants, loadGrants } from "../lib/grants.svelte";
  import type { DeviceOut } from "../../shared/types";
  import Icon from "./Icon.svelte";
  import Switch from "./Switch.svelte";

  let { devices }: { devices: DeviceOut[] } = $props();
  let error = $state(""), asking = $state(""), going = $state(false);
  const a = $derived(phone.app);
  const others = $derived(devices.filter(d => !d.revokedAt && (d.kind === "mac" || d.kind === "android") && d.id !== a?.device));
  const may = (id: number) => grants.list.some(g => g.device === id && g.selection === "publish");
  $effect(() => { loadGrants().catch(e => { error = e.message; }); });

  async function set(device: number, on: boolean) {
    error = "";
    try { await grant(device, "publish", on); } catch (e: any) { error = e.message; }
  }
  /** One tap for both halves: allow this phone to send private files, then its own file dialog. */
  async function choose(path: "/ordner" | "/datei") {
    if (!a || going) return;
    error = "";
    if (!a.device) { error = "Das Telefon erreicht den Server gerade nicht. Versuche es gleich noch einmal."; return; }
    going = true;
    try {
      if (!may(a.device)) await grant(a.device, "publish", true);
      location.href = appLink(path);
    } catch (e: any) { error = e.message; } finally { going = false; }
  }
</script>

{#if a || others.length}
  <section aria-label="Private Ordner">
    <h2>Private Ordner</h2>
    <p>Sie werden auf dem Server gesichert, stehen aber nicht in der Mediathek. Im Haushalt sieht sie niemand.</p>
    {#if a}
      {#if a.private.length}
        <div class="list">
          {#each a.private as x (x.id)}
            <div class="row">
              <Icon name="ablage" size={20} /><b>{x.name}</b>
              {#if asking === x.id}<button type="button" class="danger" onclick={() => { asking = ""; change({ what: "forget", id: x.id }); }}>Nicht mehr sichern</button>
              {:else}<button type="button" class="tool" aria-label="{x.name} nicht mehr sichern" title="Nicht mehr sichern" onclick={() => (asking = x.id)}><Icon name="papierkorb" size={20} /></button>{/if}
            </div>
          {/each}
          {#if !a.copies}<Switch title="Private Ordner sichern" sub="Auf diesem Telefon zurzeit ausgeschaltet." on={false} change={on => change({ what: "copies", on })} />{/if}
        </div>
        {#if a.copies && a.report}<p class="s" role="status">{a.report}</p>{/if}
        {#if asking}<p class="s">Was schon auf dem Server liegt, bleibt dort.</p>{/if}
      {/if}
      <div class="acts">
        <button type="button" class="secondary" disabled={going} onclick={() => choose("/ordner")}><Icon name="plus" size={18} />Ordner hinzufügen</button>
        <button type="button" class="secondary" disabled={going} onclick={() => choose("/datei")}><Icon name="plus" size={18} />Einzelne Datei</button>
      </div>
    {/if}
    {#if others.length}
      <div class="list">
        {#each others as d (d.id)}
          <Switch title={d.name} on={may(d.id)} disabled={grants.busy} change={on => set(d.id, on)}
            sub={!may(d.id) ? "Darf keine privaten Ordner sichern." : d.kind === "mac" ? "Darf private Ordner sichern. Klicke dazu am Mac mit rechts auf Monet in der Menüleiste und wähle „Privat sichern“." : "Darf private Ordner sichern. Du wählst sie in Monet auf dem Telefon."} />
        {/each}
      </div>
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  section { min-width: 0; display: flex; flex-direction: column; gap: 13px; }
  h2 { font-size: clamp(26px, 2.4vw, 32px); }
  p { color: var(--muted); font-size: 14.5px; }
  .s { font-size: 13px; }
  [role=alert] { color: var(--ink); font-weight: 580; }
  .list { border-radius: var(--radius); background: var(--surface); box-shadow: inset 0 0 0 1px var(--rule); overflow: hidden; }
  .row { display: flex; align-items: center; gap: 12px; min-height: 58px; padding: 6px 8px 6px 18px; }
  .row + .row { border-top: 1px solid var(--rule); }
  .row b { flex: 1; min-width: 0; font-weight: 600; }
  .danger { min-height: 44px; padding: 0 14px; border: 0; border-radius: var(--pill); background: var(--sun); color: var(--deep); font-weight: 700; font-size: 14px; }
  .acts { display: flex; flex-wrap: wrap; gap: 10px; }
</style>
