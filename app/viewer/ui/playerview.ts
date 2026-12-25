// Video and audio on Android (and the dev server): the browser engine's own player. On the Mac Quick Look plays them.
import type { FileRef } from "../types";
import { h } from "./dom";
import { mediaUrl, platform } from "./bridge";
import { otherView } from "./media";
import type { Ctx, View } from "./view";

export function playerView(it: FileRef, kind: "video" | "audio", ctx: Ctx): View {
  const el = h("div", { class: "playerview " + kind });
  // the page already fills the screen, and the file is on the phone: no full screen button, no download
  const m = h(kind, { controls: true, preload: "metadata", playsinline: true, controlslist: "nofullscreen nodownload noremoteplayback", "aria-label": it.name }) as HTMLMediaElement;
  let gone = false;
  const ready = new Promise<void>(done => {
    m.addEventListener("loadedmetadata", () => {
      // a video container with sound only (.mp4, .webm) would be a black stage
      if (kind === "video" && !(m as HTMLVideoElement).videoWidth) el.classList.add("audio");
      done();
    }, { once: true });
    // a codec the phone does not have: the card says so and offers the other apps
    m.addEventListener("error", () => { if (!gone) el.replaceChildren(otherView(ctx, true).el); done(); }, { once: true });
  });
  if (kind === "audio") el.append(h("p", { class: "lead" }, it.name));
  el.append(m);
  m.src = mediaUrl(it.i);
  // whoever opens a recording wants to hear it; the dev server stays quiet
  if (platform === "android") void m.play().catch(() => {});
  return {
    el, ready,
    key(cmd) {
      if (cmd !== "original") return false;
      if (m.paused) void m.play().catch(() => {}); else m.pause();
      return true;
    },
    destroy() { gone = true; m.pause(); m.removeAttribute("src"); m.load(); },
  };
}
