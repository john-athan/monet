// A small drawing per kind, for tiles whose thumbnail the system cannot make.
import type { Kind } from "../types";
const PAGE = '<path d="M7 3h13l7 7v19H7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M20 3v7h7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>';
const LINES = '<path d="M11 15h12M11 19h12M11 23h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
const GRID = '<path d="M11 14h12M11 19h12M11 24h12M16.5 14v10" stroke="currentColor" stroke-width="1.4"/>';
const HILL = '<path d="M10 25l5-6 3 3 3-4 4 7z" fill="currentColor"/><circle cx="21" cy="16" r="1.6" fill="currentColor"/>';
const BODY: Record<Kind, string> = {
  image: HILL, pdf: '<path d="M10 24c3-1 5-6 6-11 1 5 4 9 8 10-6-1-10 0-14 1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  sheet: GRID, csv: GRID, docx: LINES, text: LINES, html: '<path d="M14 16l-4 4 4 4M20 16l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>', markdown: '<path d="M10 24v-8l3 4 3-4v8M20 16v8m-2-2l2 2 2-2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  mail: '<path d="M10 15h14v10H10zM10 15l7 6 7-6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  video: '<path d="M13 15l9 5-9 5z" fill="currentColor"/>',
  audio: '<path d="M10 18v4M13.5 15v10M17 17v6M20.5 14v12M24 18v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  other: "",
};
export function glyph(kind: Kind): string {
  return `<svg viewBox="0 0 34 34" aria-hidden="true">${PAGE}${BODY[kind]}</svg>`;
}
