<script lang="ts">
  import { untrack } from "svelte";
  import { clearUploads } from "./lib/upload.svelte";
  import { clearActions } from "./lib/actions.svelte";
  import { resetStacks } from "./lib/stacks.svelte";
  import { app, go, light, local, viewing, theme, house, loadHousehold, rememberTheme, setupLink, inMacApp, loadSession, selectEnd, foreign, view, clearHousehold, closeToast } from "./lib/state.svelte";
  import { loadLists, loadStatus, checkPulse, status, resetLibrary, invalidateTimelines } from "./lib/stores.svelte";
  import { themeOf } from "./lib/theme";
  import { tokens } from "../shared/styles";
  import { startDarkroom } from "./lib/ml-api";
  import { transition, sunOrigin } from "./lib/motion";
  import Shell from "./components/Shell.svelte";
  import Wordmark from "./components/Wordmark.svelte";
  import Painting from "./components/Painting.svelte";
  import Loading from "./components/Loading.svelte";
  import Toast from "./components/Toast.svelte";
  import PlayerBar from "./components/PlayerBar.svelte";
  import RecorderBar from "./components/RecorderBar.svelte";
  import { haltRecording, installRecorder, recorder } from "./lib/recorder.svelte";
  import { RECORDINGS } from "./lib/nav";
  import { installUsage } from "./lib/usage";
  import { close as closePlayer, player } from "./lib/player.svelte";
  import Welcome from "./pages/Welcome.svelte";
  import Fotos from "./pages/Fotos.svelte";
  import Suche from "./pages/Suche.svelte";
  import Foto from "./pages/Foto.svelte";
  import Personen from "./pages/Personen.svelte";
  import Person from "./pages/Person.svelte";
  import Orte from "./pages/Orte.svelte";
  import Dinge from "./pages/Dinge.svelte";
  import Ort from "./pages/Ort.svelte";
  import Alben from "./pages/Alben.svelte";
  import Album from "./pages/Album.svelte";
  import Serie from "./pages/Serie.svelte";
  import Geraete from "./pages/Geraete.svelte";
  import Haushalt from "./pages/Haushalt.svelte";
  import Ablage from "./pages/Ablage.svelte";
  import Dateien from "./pages/Dateien.svelte";
  import Aufnahmen from "./pages/Aufnahmen.svelte";
  import Datei from "./pages/Datei.svelte";
  import Notizen from "./pages/Notizen.svelte";
  import Notiz from "./pages/Notiz.svelte";
  import Momente from "./pages/Momente.svelte";
  import Moment from "./pages/Moment.svelte";

  const route = $derived.by(() => {
    const p = local();
    let m: RegExpExecArray | null;
    if (p === "/setup") return { name: "setup" };
    if (p === "/login") return { name: "login" };
    if (p === "/fenster") return { name: "fenster" };
    if (p === "/suche") return { name: "suche" };
    if ((m = /^\/foto\/(\d+)$/.exec(p))) return { name: "foto", id: Number(m[1]) };
    if (p === "/personen") return { name: "personen" };
    if ((m = /^\/personen\/(\d+)$/.exec(p))) return { name: "person", id: Number(m[1]) };
    if (p === "/dinge") return { name: "dinge" };
    if (p === "/orte") return { name: "orte" };
    if ((m = /^\/orte\/(\d+)$/.exec(p))) return { name: "ort", id: Number(m[1]) };
    if (p === "/alben") return { name: "alben" };
    if ((m = /^\/alben\/(\d+)$/.exec(p))) return { name: "album", id: Number(m[1]) };
    if ((m = /^\/serie\/([^/]+)$/.exec(p))) {
      try { return { name: "serie", key: decodeURIComponent(m[1]) }; } catch { return { name: "alben" }; }
    }
    if (p === "/momente") return { name: "momente" };
    if ((m = /^\/moment\/(\d{4}-\d{2}-\d{2})$/.exec(p))) return { name: "moment", key: m[1] };
    if (p === "/geraete") return { name: "geraete" };
    if (p === "/haushalt") return { name: "haushalt" };
    if (p === "/ablage") return { name: "ablage", id: null };
    if ((m = /^\/ablage\/(\d+)$/.exec(p))) return { name: "ablage", id: Number(m[1]) };
    if (p === "/dokumente") return { name: "dokumente" };
    if (p === "/tabellen") return { name: "tabellen" };
    if (p === "/praesentationen") return { name: "praesentationen" };
    if (p === "/buecher") return { name: "buecher" };
    if (p === "/audio") return { name: "audio" };
    if (p === RECORDINGS) return { name: "aufnahmen" };
    if (p === "/notizen") return { name: "notizen" };
    if ((m = /^\/notiz\/(\d+)$/.exec(p))) return { name: "notiz", id: Number(m[1]) };
    if ((m = /^\/datei\/(\d+)$/.exec(p))) return { name: "datei", id: Number(m[1]) };
    return { name: "fotos" };
  });
  const TITLES: Record<string, string> = { notizen: "Notizen", notiz: "Notiz", setup: "Einrichten", login: "Anmelden", fenster: "Fenster freigeben", fotos: "Mediathek", suche: "Suche", foto: "Foto", personen: "Personen", person: "Person", dinge: "Dinge", orte: "Orte", ort: "Ort", alben: "Alben", album: "Album", serie: "Serie", momente: "Momente", moment: "Moment", geraete: "Geräte und Sicherung", haushalt: "Haushalt", ablage: "Ablage", dokumente: "Dokumente", tabellen: "Tabellen", praesentationen: "Präsentationen", buecher: "Bücher", audio: "Audio", aufnahmen: "Aufnahmen", datei: "Datei" };
  $effect(() => { document.title = `${TITLES[route.name]} · ${themeOf(theme()).brand}`; });
  $effect(() => {
    const color = tokens(themeOf(theme()).key, light()).ground;
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = color;
  });
  // a change of light washes over the page from where the sun stands, like the next canvas of a series
  let lit = "";
  $effect(() => {
    const l = light(), root = document.documentElement;
    if (l === lit) return;
    const first = !lit; lit = l;
    if (first) root.dataset.light = l; else transition("light", () => { root.dataset.light = l; }, { origin: sunOrigin(l) });
  });

  // the style of the library on screen. Moving into another library, the page change already washes it in (lib/state);
  // a style changed in place (on the Haushalt page) washes over the page like a change of light
  let styled = "", styledAt = "";
  $effect(() => {
    const t = theme(), root = document.documentElement, path = app.path;
    if (t === styled) { styledAt = path; return; }
    const inPlace = !!styled && path === styledAt;
    styled = t; styledAt = path;
    if (inPlace) transition("light", () => { root.dataset.theme = t; }); else root.dataset.theme = t;
  });
  // your own style is remembered on this device, so the next start does not flash the default
  $effect(() => { const me = house.members.find(m => m.id === house.me); if (me) rememberTheme(me.theme); });
  // another library: what the pages keep between visits (timeline, band, lists, people) belongs to the one before.
  // $effect.pre: the reset has to happen before {#key viewing()} below mounts the new page, or that page finds the
  // old library's data marked as loaded, loads nothing, and then the reset empties it.
  let lib: number | null | undefined;
  $effect.pre(() => {
    const v = viewing();
    if (lib === undefined) { lib = v; return; }
    if (v === lib) return;
    lib = v; selectEnd(); foreign.clear(); resetStacks(); resetLibrary();
    if (app.loggedIn) loadLists();
  });

  // signed out: only /setup, /login and /fenster exist; signed in: the first two lead home
  $effect(() => {
    if (!app.ready || app.indexer || route.name === "fenster") return;
    if (!app.loggedIn && route.name !== "setup" && route.name !== "login") go("/login", true);
    if (app.loggedIn && (route.name === "login" || (route.name === "setup" && !setupLink))) go("/", true);
  });
  // after login: lists for the sidebar, the status, and the darkroom on screens wide enough to be a desk
  $effect(() => {
    if (!app.loggedIn) return;
    const refresh = () => { loadHousehold(); loadLists(); loadStatus(); };
    refresh();
    const t = setInterval(() => { if (!document.hidden) loadStatus(); }, 30_000);
    // Back from the camera, or a photo that is being backed up right now: look at once, then every few seconds.
    const look = () => { if (!document.hidden) void checkPulse(); };
    const beat = setInterval(look, 4000);
    document.addEventListener("visibilitychange", look);
    // Note saves refresh the timeline. Completed photo imports and deletions also
    // change the household counts, series, album covers and moments.
    addEventListener("monet-uploaded", invalidateTimelines, true);
    addEventListener("monet-photos-changed", refresh);
    return () => {
      clearInterval(t); clearInterval(beat);
      document.removeEventListener("visibilitychange", look);
      removeEventListener("monet-uploaded", invalidateTimelines, true);
      removeEventListener("monet-photos-changed", refresh);
    };
  });
  // how long Monet is in front of someone, for their own day (docs/activity.md)
  $effect(() => { if (app.loggedIn) return installUsage(() => player.playing || recorder.on || [...document.querySelectorAll("video")].some(v => !v.paused)); });
  // what a closed tab or a lost connection left behind goes into the library of the person it belongs to
  $effect(() => { if (app.loggedIn && house.me > 0) return untrack(installRecorder); });
  let dark = false;
  $effect(() => { if (app.loggedIn && app.wide && !inMacApp && !dark) { dark = true; startDarkroom(); } });
  $effect(() => { if (app.indexer && !dark) { dark = true; startDarkroom({ alwaysOn: true }); } });
  // A new sign-in must never inherit the previous person's cached library or pending actions.
  $effect(() => {
    if (!app.ready || app.loggedIn || app.indexer) return;
    untrack(() => {
      haltRecording(); closePlayer(); closeToast(); selectEnd(); foreign.clear(); clearActions(); clearUploads(); resetStacks();
      clearHousehold(); resetLibrary(); status.s = null;
      if ("caches" in window) void caches.delete("monet-thumbs").catch(() => {});
      view.ids = []; view.owners = null; view.focus = false;
    });
  });
  const bare = $derived(route.name === "foto" || route.name === "datei" || route.name === "notiz" || route.name === "geraete" || route.name === "haushalt");
</script>

{#if !app.ready}
  <main class="boot">
    {#if app.bootError}
      <span class="print"><Painting /></span>
      <h1>Monet ist nicht erreichbar</h1>
      <p role="alert">{app.bootError}</p>
      <button type="button" class="primary" disabled={app.connecting} onclick={loadSession}>{app.connecting ? "Verbindet …" : "Erneut versuchen"}</button>
    {:else}
      <div class="name"><Wordmark /></div>
      <Loading text="Verbindung wird hergestellt" />
    {/if}
  </main>
{:else if app.indexer}
  <p class="boot" role="status">Monet analysiert im Hintergrund.</p>
{:else if route.name === "fenster"}
  <Welcome mode="window" />
{:else if !app.loggedIn || (route.name === "setup" && setupLink)}
  <Welcome mode={route.name === "setup" ? "setup" : "login"} />
{:else}
  <Shell chrome={!bare}>
    <!-- another library: every page starts fresh with that library's data -->
    {#key viewing()}
    {#if route.name === "fotos"}<Fotos />
    {:else if route.name === "suche"}<Suche />
    {:else if route.name === "foto"}{#key route.id}<Foto id={route.id!} />{/key}
    {:else if route.name === "personen"}<Personen />
    {:else if route.name === "person"}<Person id={route.id!} />
    {:else if route.name === "dinge"}<Dinge />
    {:else if route.name === "orte"}<Orte />
    {:else if route.name === "ort"}<Ort id={route.id!} />
    {:else if route.name === "alben"}<Alben />
    {:else if route.name === "album"}<Album id={route.id!} />
    {:else if route.name === "serie"}<Serie key={route.key!} />
    {:else if route.name === "momente"}<Momente />
    {:else if route.name === "moment"}<Moment key={route.key!} />
    {:else if route.name === "geraete"}<Geraete />
    {:else if route.name === "haushalt"}<Haushalt />
    {:else if route.name === "ablage"}<Ablage id={route.id ?? null} />
    {:else if route.name === "dokumente"}<Dateien kind="doc" />
    {:else if route.name === "tabellen"}<Dateien kind="sheet" />
    {:else if route.name === "praesentationen"}<Dateien kind="slides" />
    {:else if route.name === "buecher"}<Dateien kind="book" />
    {:else if route.name === "audio"}<Dateien kind="audio" />
    {:else if route.name === "aufnahmen"}<Aufnahmen />
    {:else if route.name === "notizen"}<Notizen />
    {:else if route.name === "notiz"}{#key route.id}<Notiz id={route.id!} />{/key}
    {:else if route.name === "datei"}{#key route.id}<Datei id={route.id!} />{/key}{/if}
    {/key}
  </Shell>
  <PlayerBar {bare} />
  <RecorderBar {bare} />
{/if}
<Toast />
<style>
  .boot { min-height: 100dvh; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 12px; padding: 32px 24px; }
  .boot .name { font-size: 44px; }
  .boot :global(.loading) { padding: 0; }
  .boot .print { width: min(230px, 72vw); aspect-ratio: 1.65; overflow: hidden; border-radius: var(--radius); box-shadow: var(--lift); margin-bottom: 12px; }
  .boot h1 { font-size: clamp(30px, 5vw, 40px); text-wrap: balance; }
  .boot p { color: var(--muted); }
  .boot .primary { margin-top: 12px; }
</style>
