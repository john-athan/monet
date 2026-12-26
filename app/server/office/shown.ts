// What a cell's value is written as: the way LibreOffice wrote it into the CSV Monet asked of it, so a workbook looks as
// it did (tests/server-sheets.test.ts holds what LibreOffice 26.8 wrote). Numbers come as they are stored, without the
// cell's currency sign or grouping; percentages, dates and times are recognised from the format. The language is the one
// the server runs with (the unit sets none of its own): German with a de_ locale, else American English.
import { compileFormat } from "../../viewer/read/numfmt";

export const german = (env: Record<string, string | undefined> = process.env) => /^de([_.@-]|$)/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || "");

const pad = (n: number) => String(n).padStart(2, "0");
/** 15 significant digits, the decimal mark of the language. */
export function number(v: number): string {
  let s = String(Number(v.toPrecision(15)));
  if (Math.abs(v) >= 1e16) s = Number(v.toPrecision(15)).toExponential();
  const e = /^(-?[\d.]+)e([+-])(\d+)$/.exec(s);
  if (e) s = Math.abs(v) < 1 ? Number(v).toFixed(Math.min(100, Number(e[3]) + 14)).replace(/\.?0+$/, "") : `${e[1]}E${e[2]}${e[3].padStart(3, "0")}`;
  return german() ? s.replace(".", ",") : s;
}
export const percent = (v: number) => `${number(v * 100)}%`;
export const bool = (v: unknown) => (v ? (german() ? "WAHR" : "TRUE") : german() ? "FALSCH" : "FALSE");

/** Seconds after midnight. */
export function time(seconds: number): string {
  const t = Math.round(seconds) % 86400, h = Math.floor(t / 3600), rest = `${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}`;
  return german() ? `${pad(h)}:${rest}` : `${pad(h % 12 || 12)}:${rest} ${h < 12 ? "AM" : "PM"}`;
}
/** Hours that run on past a day. */
export function duration(seconds: number): string {
  const t = Math.round(Math.abs(seconds));
  return `${seconds < 0 ? "-" : ""}${pad(Math.floor(t / 3600))}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}`;
}
/** A day (a UTC instant), with the time behind it when asked; `iso` when the file wrote it that way. */
export function date(ms: number, o: { time?: boolean; iso?: boolean } = {}): string {
  const d = new Date(Math.round(ms / 1000) * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), day = pad(d.getUTCDate());
  const s = o.iso ? `${y}-${m}-${day}` : german() ? `${day}.${m}.${y}` : `${m}/${day}/${y}`;
  return o.time ? `${s} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` : s;
}

/** A number in an Excel cell with the format `code` (undefined: General). */
export function byCode(v: number, code: string | undefined, date1904 = false): string {
  if (!code) return number(v);
  // what stands in quotes, brackets and behind a backslash is not part of the pattern
  const bare = code.split(";")[0].replace(/"[^"]*"|\\.|_.|\*./g, "");
  if (!compileFormat(code, date1904).isDate) return bare.replace(/\[[^\]]*\]/g, "").includes("%") ? percent(v) : number(v);
  const p = bare.replace(/\[(?![hms]+\])[^\]]*\]/gi, "").toLowerCase(), clock = /[hs]/.test(p);
  if (/[yd]/.test(p) || !clock) return date(Date.UTC(1899, 11, 30) + (v + (date1904 ? 1462 : 0)) * 86400_000, { time: clock, iso: /^y+-m+-d+/i.test(code.replace(/\\/g, "")) });
  const short = (v * 86400) % 86400; // minutes and seconds alone, under an hour, with hundredths
  if (!p.includes("h") && v >= 0 && v < 1 && short < 3600) return `${pad(Math.floor(short / 60))}:${german() ? (short % 60).toFixed(2).padStart(5, "0").replace(".", ",") : (short % 60).toFixed(2).padStart(5, "0")}`;
  return /\[h/.test(p) || v >= 1 || v < 0 ? duration(v * 86400) : time(v * 86400);
}
