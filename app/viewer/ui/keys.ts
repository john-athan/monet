// The key table of docs/viewer.md as data. The page maps a real KeyboardEvent and monetViewer.key(name) (a key the
// native side caught) through the same function, so both do the same.
export type Cmd =
  | "left" | "right" | "up" | "down" | "pageup" | "pagedown" | "home" | "end"
  | "lichttisch" | "find" | "copy" | "original" | "upload" | "edit" | "escape" | "enter"
  // editing (docs/viewer.md, "Editing"): the view gets them first, the shell answers undo, redo, save, savecopy
  | "undo" | "redo" | "save" | "savecopy" | "bold" | "italic" | "underline" | "filldown" | "fillright"
  | "delete" | "tab" | "f2";
export interface KeyIn { key: string; meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean; inField?: boolean }
export interface Mapped { cmd: Cmd; shift: boolean }

const PLAIN: Record<string, Cmd> = {
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
  PageUp: "pageup", PageDown: "pagedown", Home: "home", End: "end",
  Escape: "escape", Enter: "enter", " ": "original", Space: "original", Spacebar: "original",
  g: "lichttisch", u: "upload", e: "edit",
  Backspace: "delete", Delete: "delete", Tab: "tab", F2: "f2",
};
/** With ⌘ (Ctrl on Android): these work in a field too, the view decides what they mean there. */
const MOD: Record<string, Cmd> = { z: "undo", y: "redo", s: "save", b: "bold", i: "italic", u: "underline", d: "filldown", r: "fillright" };
/** Names monetViewer.key accepts for what the Mac's menu sends. */
const NAMED: Record<string, Cmd> = { undo: "undo", redo: "redo", save: "save", savecopy: "savecopy" };

export function mapKey(k: KeyIn): Mapped | null {
  const mod = !!(k.meta || k.ctrl), key = k.key.length === 1 ? k.key.toLowerCase() : k.key;
  if (k.alt) return null;
  if (NAMED[k.key]) return { cmd: NAMED[k.key], shift: false };
  if (mod) {
    if (key === "f") return { cmd: "find", shift: false };
    if (key === "c" && !k.inField) return { cmd: "copy", shift: false };
    if (key === "z" && k.shift) return { cmd: "redo", shift: false };
    if (key === "s" && k.shift) return { cmd: "savecopy", shift: false };
    if (MOD[key]) return { cmd: MOD[key], shift: !!k.shift };
    return null;
  }
  const cmd = PLAIN[key];
  if (!cmd) return null;
  // typing in the find bar: only Escape and Enter belong to the viewer
  if (k.inField && cmd !== "escape" && cmd !== "enter") return null;
  return { cmd, shift: !!k.shift };
}
