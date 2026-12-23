// A button that is a symbol: its name is the tooltip and what a screen reader says. The drawings are the web app's.
import { iconSvg } from "../../shared/icons";
import { h } from "./dom";

export function icon(name: string, size = 17): HTMLElement {
  const el = h("span", { class: "i", "aria-hidden": "true" });
  el.innerHTML = iconSvg(name, document.documentElement.dataset.theme ?? "monet", size);
  return el;
}
/** `props` go to the button as in h(); `after` is what stands beside the symbol (a number). */
export function iconBtn(name: string, label: string, on: () => void, cls = "", props: Record<string, any> = {}, after = ""): HTMLButtonElement {
  return h("button", { type: "button", class: `btn ic ${cls}`.trim(), title: label, "aria-label": label, onclick: on, ...props }, icon(name), after && h("span", { class: "in" }, after));
}
