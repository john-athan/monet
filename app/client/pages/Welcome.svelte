<script lang="ts">
  // /setup, /login and /fenster: one button each. A link (/setup#token) first says whose passkey it makes and what
  // happens to the old ones; /fenster#token names the Mac that asks for a window. Errors in plain German.
  import { untrack } from "svelte";
  import type { AccountLinkPreview, AccountWindow } from "../../shared/accounts";
  import { app, go, member, theme } from "../lib/state.svelte";
  import { approveWindow, deviceLabel, login, passkeyMessage, passkeysSupported, previewLink, previewWindow, register, takeLinkToken } from "../lib/passkeys";
  import { themeOf } from "../lib/theme";
  import Painting from "../components/Painting.svelte";
  import Wordmark from "../components/Wordmark.svelte";
  import LightPicker from "../components/LightPicker.svelte";
  let { mode }: { mode: "setup" | "login" | "window" } = $props();
  let busy = $state(false), error = $state(""), link = $state<AccountLinkPreview | null>(null), gone = $state("");
  let win = $state<AccountWindow | null>(null), approved = $state(false);
  // the token lives in the fragment, which no server and no log ever sees; take it and clear the address bar
  const token = untrack(() => mode === "login" ? "" : takeLinkToken());
  if (token && mode === "window") previewWindow(token).then(w => (win = w), e => (gone = e.message));
  else if (token) previewLink(token).then(l => (link = l), e => (gone = e.message));
  async function enter() { await login(); app.loggedIn = true; app.setupOpen = false; go("/", true); }
  // a link opened where someone is signed in: the new passkey signs this browser in as the person it was made for
  const switching = app.loggedIn;
  const signedIn = $derived(member(null)?.name ?? "jemand anderes");
  const forOther = $derived(switching && !!link?.name && link.name !== member(null)?.name);
  const lead = $derived(!link ? "" : link.purpose === "setup" ? "Lege den ersten Passkey an. Damit verwaltest du dieses Monet und lädst die anderen ein."
    : link.purpose === "join" ? `Willkommen, ${link.name}. Lege deinen Passkey an. Er bleibt auf diesem Gerät und wandert mit deinem Passwortmanager.`
    : link.purpose === "recover" ? `Ein neuer Passkey für ${link.name}. Er ersetzt alle bisherigen und meldet jeden Browser ab, in dem ${link.name} angemeldet war.`
    : `Ein weiterer Passkey für ${link.name}, für dieses Gerät. Die bisherigen bleiben.`);
  async function run() {
    if (busy) return;
    busy = true; error = "";
    try {
      if (mode === "setup") { await register(deviceLabel(), token); location.replace("/"); }
      else if (mode === "window") { await approveWindow(token); approved = true; busy = false; }
      else await enter();
    } catch (e: any) { error = passkeyMessage(e, "de"); busy = false; }
  }
  const painter = $derived(themeOf(theme()).painter);
</script>

{#snippet passkey(label: string)}
  <button type="button" class="primary" disabled={busy} aria-busy={busy} onclick={run}>
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="8.5" cy="7" r="3.5" /><path d="M2 19.5c0-3.5 2.4-5.7 6.5-5.7 1.8 0 3.2.4 4.4 1.2"/><circle cx="18" cy="11.5" r="3"/><path d="M18 14.5V21l2-1.6-1.3-1.5 1.3-1.4"/>
    </svg>
    {busy ? "Einen Moment …" : label}
  </button>
{/snippet}

<main>
  <div class="art"><Painting large /></div>
  <div class="page">
    <div class="lighting"><LightPicker /></div>
    <div class="entry">
      <h1><Wordmark /></h1>
      {#if mode === "login"}<p class="lead">Ein Fotoalbum, wie ein Maler es bauen würde.</p>{/if}
      {#if !passkeysSupported()}
        <p>Dieser Browser kann keine Passkeys. Öffne Monet in einem aktuellen Safari, Chrome oder Firefox.</p>
      {:else if mode === "window" && approved}
        <p class="lead" role="status">Freigegeben.</p>
        <p>Monet auf „{win?.device}“ zeigt jetzt deine Mediathek. Diesen Tab kannst du schließen.</p>
      {:else if mode === "window" && (gone || !token)}
        <p role="alert">{gone || "Hier gibt es gerade nichts freizugeben. Öffne Monet auf dem Mac, dann kommst du mit dem richtigen Link hierher."}</p>
      {:else if mode === "window" && win}
        <p class="lead">Die Mediathek von {win.name} auf „{win.device}“ zeigen?</p>
        <p>Monet auf diesem Mac bleibt danach angemeldet. Unter „Geräte“ kannst du es jederzeit wieder abmelden.</p>
        {@render passkey("Mit Passkey freigeben")}
      {:else if mode === "window"}
        <p role="status">Einen Moment …</p>
      {:else if mode === "setup" && !token}
        <p>Zum Einrichten brauchst du den Link vom ersten Serverstart oder eine Einladung aus dem Haushalt. Öffne den vollständigen Link mit allem hinter dem #.</p>
      {:else if mode === "setup" && gone}
        <p role="alert">{gone}</p>
        {#if !app.loggedIn}<button type="button" class="secondary" onclick={() => go("/login", true)}>Zur Anmeldung</button>{/if}
      {:else if mode === "setup" && link}
        <p>{lead}</p>
        {#if forOther}<p>In diesem Browser ist gerade {signedIn} angemeldet. Mit dem neuen Passkey gehört er danach {link.name}.</p>{/if}
        {@render passkey("Passkey anlegen")}
      {:else if mode === "setup"}
        <p role="status">Einen Moment …</p>
      {:else}
        {@render passkey("Mit Passkey anmelden")}
      {/if}
      {#if error}<p class="err" role="alert">{error}</p>{/if}
    </div>
    <p class="credit"><span class="dab stroke" aria-hidden="true"></span>Inspiriert von {painter}</p>
  </div>
</main>
<style>
  main { min-height: 100dvh; display: grid; grid-template-columns: minmax(0, 1.26fr) minmax(415px, 1fr); }
  .art { position: relative; overflow: hidden; background: var(--surface-2); }
  .art :global(img) { position: absolute; inset: 0; }
  .page { display: flex; flex-direction: column; justify-content: space-between; padding: max(24px, env(safe-area-inset-top)) max(26px, env(safe-area-inset-right)) max(36px, env(safe-area-inset-bottom)) 26px; }
  .lighting { display: flex; justify-content: flex-end; }
  .entry { display: flex; flex-direction: column; align-items: flex-start; margin: auto; gap: 20px; width: min(81%, 395px); padding: 48px 0; }
  h1 { max-width: 100%; font-size: clamp(58px, 6vw, 88px); line-height: 1; }
  h1 :global(.brand) { flex-wrap: wrap; max-width: 100%; white-space: nowrap; justify-content: center; }
  :global(:root[data-theme=magritte]) h1 { font-size: clamp(51px, 5vw, 77px); }
  p { color: var(--muted); font-size: 16px; line-height: 1.55; text-wrap: pretty; }
  .lead { font: var(--slant) 400 clamp(25px, 2.2vw, 32px)/1.22 var(--font-display); color: var(--ink); letter-spacing: -.025em; max-width: 16em; text-wrap: balance; }
  button { min-height: 54px; padding: 0 26px; font-size: 16px; gap: 12px; margin-top: 14px; }
  .err { color: var(--sun-ink); font-weight: 580; }
  .credit { display: flex; align-items: center; justify-content: center; gap: 9px; font-size: 13px; }
  .stroke { position: static; width: 27px; height: 7px; transform: rotate(-6deg); background: var(--teich); }
  @media (max-width: 759px) {
    main { grid-template-columns: minmax(0, 1fr); grid-template-rows: clamp(160px, 44dvh, 85vw) 1fr; }
    .page { padding: 0 max(22px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(22px, env(safe-area-inset-left)); }
    .entry { width: min(100%, 370px); text-align: center; align-items: center; gap: 16px; padding: 34px 0; }
    .lighting { position: absolute; z-index: 1; right: max(14px, env(safe-area-inset-right)); top: calc(12px + env(safe-area-inset-top)); background: var(--glass); border-radius: var(--pill); box-shadow: var(--lift); }
    button { min-height: 52px; padding: 0 18px; margin-top: 8px; }
  }
  @media (max-height: 510px) and (min-width: 550px) {
    main { grid-template-columns: minmax(0, 1fr) 56%; grid-template-rows: auto; }
    .page { padding-block: 10px 15px; }
    .entry { width: min(100%, 310px); padding-block: 18px; gap: 10px; text-align: left; align-items: flex-start; }
    .lighting { display: none; }
    .lead { font-size: 22px; }
    h1 { font-size: 46px; }
    button { margin-top: 5px; }
  }
</style>
