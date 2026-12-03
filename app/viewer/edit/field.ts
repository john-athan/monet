// The one text input laid over a canvas or a page: a sheet's cell, a PDF text box or form field. The caller places
// it, gets the text on Enter or Tab (with the key that ended it), nothing on Escape.
import { h } from "../ui/dom";

export type FieldEnd = "enter" | "shift-enter" | "tab" | "shift-tab" | "blur" | "arrow-up" | "arrow-down" | "arrow-left" | "arrow-right";
export interface FieldOpts {
  host: HTMLElement;
  /** In the host's coordinates (CSS px). */
  rect: { x: number; y: number; w: number; h: number };
  value: string;
  multiline?: boolean;
  /** CSS font and alignment of what is edited, so the text does not jump. */
  font?: string;
  align?: "left" | "center" | "right";
  /** Typed into the field when it opens (a sheet opened by a key press replaces the value with that key). */
  replaceWith?: string;
  /** Arrow keys end the field (a sheet opened by typing, like Excel); false keeps them for moving in the text. */
  arrowsEnd?: boolean;
  onCommit(value: string, end: FieldEnd): void;
  onCancel(): void;
}
export interface Field { el: HTMLTextAreaElement; close(): void; value(): string }

export function openField(o: FieldOpts): Field {
  const el = h("textarea", { class: "efield", spellcheck: "false", autocomplete: "off", rows: 1, "aria-label": "Bearbeiten" }) as HTMLTextAreaElement;
  el.style.cssText = `left:${o.rect.x}px;top:${o.rect.y}px;min-width:${Math.max(o.rect.w, 40)}px;min-height:${o.rect.h}px;` +
    (o.font ? `font:${o.font};` : "") + (o.align ? `text-align:${o.align};` : "");
  el.value = o.replaceWith ?? o.value;
  let done = false;
  const grow = () => {
    el.style.height = "auto"; el.style.width = "auto";
    el.style.height = Math.max(o.rect.h, el.scrollHeight) + "px";
    el.style.width = Math.min(Math.max(o.rect.w, el.scrollWidth + 4), o.host.clientWidth - o.rect.x - 8) + "px";
  };
  const finish = (end: FieldEnd | null) => {
    if (done) return; done = true;
    const v = el.value;
    el.remove();
    if (end) o.onCommit(v, end); else o.onCancel();
  };
  el.addEventListener("input", grow);
  el.addEventListener("keydown", e => {
    e.stopPropagation(); // the viewer's keys stay out while a field is open
    if (e.key === "Escape") { e.preventDefault(); finish(null); return; }
    if (e.key === "Enter" && !(o.multiline && (e.altKey || e.ctrlKey))) { e.preventDefault(); finish(e.shiftKey ? "shift-enter" : "enter"); return; }
    if (e.key === "Enter" && o.multiline) { e.preventDefault(); insert(el, "\n"); grow(); return; }
    if (e.key === "Tab") { e.preventDefault(); finish(e.shiftKey ? "shift-tab" : "tab"); return; }
    if (o.arrowsEnd && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const m: Record<string, FieldEnd> = { ArrowUp: "arrow-up", ArrowDown: "arrow-down", ArrowLeft: "arrow-left", ArrowRight: "arrow-right" };
      if (m[e.key]) { e.preventDefault(); finish(m[e.key]); }
    }
  });
  // a click elsewhere keeps what was typed, like every spreadsheet
  el.addEventListener("blur", () => finish("blur"));
  o.host.append(el);
  grow();
  el.focus();
  const n = el.value.length; el.setSelectionRange(n, n);
  return { el, close: () => finish(null), value: () => el.value };
}

function insert(el: HTMLTextAreaElement, s: string) {
  const a = el.selectionStart, b = el.selectionEnd;
  el.value = el.value.slice(0, a) + s + el.value.slice(b);
  el.setSelectionRange(a + s.length, a + s.length);
}
