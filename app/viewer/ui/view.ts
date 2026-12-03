import type { FileRef, Row } from "../types";
import type { Cmd } from "./keys";
import type { Editor } from "../edit/editor";

/** What the shell knows and a view may use. */
export interface Ctx {
  item: FileRef;
  row: Row;
  /** move through the row by one, -1 or 1 */
  step(d: -1 | 1): void;
  /** the bar's upload (asks once) and the other app */
  upload(): void;
  edit(): void;
  /** A message in the bar (goes away after 5 s with flash). */
  status(s: string, flash?: boolean): void;
  /** The view's editor appeared or changed its dirty state: the shell redraws the bar. */
  changed(): void;
  /** What `View.keep()` returned before the view was drawn again from the saved file, once; undefined otherwise. */
  keep?: unknown;
  /** A file was written next to this one (an extract, a copy): the shell reads the row again and stays here. */
  rowChanged?(): void;
}
export interface View {
  el: HTMLElement;
  /** Resolves once the first screen is drawn (or the error is shown). */
  ready: Promise<void>;
  destroy(): void;
  /** A command; true when the view used it (so the shell leaves it alone). */
  key?(cmd: Cmd, shift: boolean): boolean;
  focus?(): void;
  /** The text for the standard copy event (cells as TSV), or null to leave the copy alone. */
  copyText?(): string | null;
  /** Set when the file can be changed (docs/viewer.md, "Editing"). May appear after `ready`. */
  editor?: Editor;
  /** A printable key without a modifier, before it is a command; true when the view took it (a sheet starts editing). */
  typed?(ch: string): boolean;
  /** The paste event's text; true when the view took it. */
  paste?(text: string): boolean;
  /** The cut event: the text for the clipboard, after the view removed it; null to leave the event alone. */
  cut?(): string | null;
  /** Where the user was (scroll, selection, sheet), handed back as `Ctx.keep` when the saved file is shown again. */
  keep?(): unknown;
}
