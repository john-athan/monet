// Style from ?style=, light from the clock and the colour scheme (lightFor), rechecked every minute. ?light= forces one.
import { lightFor, NIGHT_GROUND } from "../../client/lib/light";
import type { Light } from "../../shared/types";
export { NIGHT_GROUND };

const q = new URLSearchParams(location.search);
const STYLES = ["monet", "ernst", "magritte"];
const forced = q.get("light");

export function currentLight(): Light {
  if (forced === "morgen" || forced === "mittag" || forced === "abend" || forced === "nacht") return forced;
  return lightFor(new Date().getHours(), matchMedia("(prefers-color-scheme: dark)").matches);
}
export function applyLook() {
  const root = document.documentElement, style = q.get("style");
  root.dataset.theme = STYLES.includes(style ?? "") ? style! : "monet";
  const l = currentLight();
  if (root.dataset.light !== l) { root.dataset.light = l; dispatchEvent(new Event("monet-look")); }
}
export function startLook() {
  applyLook();
  setInterval(applyLook, 60_000);
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyLook);
}
/** The CSS custom properties a canvas needs, read once per look. */
export function tokens(...names: string[]): Record<string, string> {
  const cs = getComputedStyle(document.documentElement), o: Record<string, string> = {};
  for (const n of names) o[n] = cs.getPropertyValue("--" + n).trim();
  return o;
}
