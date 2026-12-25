import { mount } from "svelte";
import App from "./App.svelte";
import { app, go, installLight, loadSession, theme } from "./lib/state.svelte";
import { installKeys } from "./lib/keys";
import { api } from "./lib/api";
import { listenToApp } from "./lib/phone.svelte";

installLight();
document.documentElement.dataset.theme = theme();
installKeys();
listenToApp();
mount(App, { target: document.getElementById("app")! });

void loadSession();
window.addEventListener("online", () => { if (app.bootError) void loadSession(); });

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) navigator.serviceWorker.register("/sw.js").catch(() => {});
// a notification or the shell can ask the open page to go somewhere
navigator.serviceWorker?.addEventListener("message", e => { if (e.data?.type === "go" && typeof e.data.url === "string" && e.data.url.startsWith("/")) go(e.data.url); });
if (location.hostname === "localhost") Object.assign(window, { __monet: { app, go, api } });
