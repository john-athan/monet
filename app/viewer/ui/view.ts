import type { FileRef, Row } from "../types";
import type { Cmd } from "./keys";

/** What the shell knows and a view may use. */
export interface Ctx {
  item: FileRef;
  row: Row;
  /** move through the row by one, -1 or 1 */
  step(d: -1 | 1): void;
  /** the bar's upload (asks once) and the other app */
  upload(): void;
  edit(): void;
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
}
