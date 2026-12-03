// Excel number formats, shown the way a German Mac shows them. Decision: the household is German, so the
// decimal separator is "," and the thousands separator ".", month and day names are German, and the builtin
// date format 14 is dd.mm.yyyy (Excel on a German Mac shows it so). The format codes themselves are read as written.

const DE_MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const DE_MON = ["Jan", "Feb", "Mrz", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const DE_DAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const DE_DAY = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

const BUILTIN: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "dd.mm.yyyy", 15: "dd. mmm yy", 16: "dd. mmm", 17: "mmm yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss",
  22: "dd.mm.yyyy h:mm", 37: "#,##0;-#,##0", 38: "#,##0;-#,##0", 39: "#,##0.00;-#,##0.00", 40: "#,##0.00;-#,##0.00",
  41: "#,##0", 42: '#,##0 "€"', 43: "#,##0.00", 44: '#,##0.00 "€"', 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
};
export const builtinFormat = (id: number): string | undefined => BUILTIN[id];

export interface Compiled { isDate: boolean; fmt: (n: number) => string }

/* ---------- General ---------- */
export function general(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e11) return String(n);
  if (!Number.isFinite(n)) return "#ZAHL!";
  const a = Math.abs(n);
  if (a >= 1e11 || a < 1e-4) {
    let [m, ex] = n.toExponential(5).split("e");
    if (m.indexOf(".") >= 0) m = m.replace(/0+$/, "").replace(/\.$/, "");
    const e = parseInt(ex, 10);
    return m.replace(".", ",") + "E" + (e < 0 ? "-" : "+") + String(Math.abs(e)).padStart(2, "0");
  }
  return String(Number(n.toPrecision(10))).replace(".", ",");
}

/* ---------- fixed point with Excel rounding (half away from zero, on the decimal value, not the float) ---------- */
const POW10 = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15];
/** `abs` with exactly `d` decimals, "." as the separator. */
function fixed(abs: number, d: number): string {
  if (d > 15) d = 15;
  const p = POW10[d], x = abs * p;
  if (x >= 1e15) return abs.toFixed(d);
  let r = Math.round(x);
  // 1.005 * 100 is 100.49999999999999: near a half, decide on 15 significant digits like Excel does
  if (Math.abs(x - Math.floor(x) - 0.5) < 1e-6) r = Math.round(Number(x.toPrecision(15)));
  let s = String(r);
  if (d === 0) return s;
  if (s.length <= d) s = "0".repeat(d - s.length + 1) + s;
  return s.slice(0, s.length - d) + "." + s.slice(s.length - d);
}
const group = (int: string) => int.length <= 3 ? int : int.replace(/\B(?=(\d{3})+$)/g, ".");

/* ---------- tokens ---------- */
type Tok =
  | { k: "lit"; s: string } | { k: "d"; s: string } | { k: "dot" } | { k: "comma" } | { k: "pct" }
  | { k: "exp"; plus: boolean } | { k: "date"; s: string } | { k: "el"; s: string } | { k: "ampm"; s: string } | { k: "gen" } | { k: "at" };

function splitSections(code: string): string[] {
  const out: string[] = [];
  let cur = "", q = false, br = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (q) { cur += ch; if (ch === '"') q = false; }
    else if (br) { cur += ch; if (ch === "]") br = false; }
    else if (ch === '"') { q = true; cur += ch; }
    else if (ch === "[") { br = true; cur += ch; }
    else if (ch === "\\") { cur += ch + (code[i + 1] ?? ""); i++; }
    else if (ch === ";") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
const DATE_CH = /[ymdhsYMDHS]/;
function sectionIsDate(sec: string): boolean {
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    if (ch === '"') { i = sec.indexOf('"', i + 1); if (i < 0) break; }
    else if (ch === "\\" || ch === "_" || ch === "*") i++;
    else if (ch === "[") {
      const e = sec.indexOf("]", i); if (e < 0) break;
      if (/^\[(h+|m+|s+)\]$/i.test(sec.slice(i, e + 1))) return true;
      i = e;
    } else if (DATE_CH.test(ch)) return true;
  }
  return false;
}
function tokenize(sec: string, date: boolean): Tok[] {
  const out: Tok[] = [];
  const lit = (s: string) => { const l = out[out.length - 1]; if (l && l.k === "lit") l.s += s; else out.push({ k: "lit", s }); };
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    if (ch === '"') { const e = sec.indexOf('"', i + 1); lit(sec.slice(i + 1, e < 0 ? sec.length : e)); i = e < 0 ? sec.length : e; continue; }
    if (ch === "\\") { lit(sec[i + 1] ?? ""); i++; continue; }
    if (ch === "_") { lit(" "); i++; continue; }
    if (ch === "*") { i++; continue; }
    if (ch === "[") {
      const e = sec.indexOf("]", i); if (e < 0) break;
      const inner = sec.slice(i + 1, e);
      if (inner[0] === "$") { const dash = inner.indexOf("-"); lit(inner.slice(1, dash < 0 ? undefined : dash)); }
      else if (/^(h+|m+|s+)$/i.test(inner)) out.push({ k: "el", s: inner.toLowerCase() });
      i = e; continue; // colours, conditions, locale codes: ignored
    }
    if (sec.substr(i, 7).toLowerCase() === "general") { out.push({ k: "gen" }); i += 6; continue; }
    if (date) {
      const lc = ch.toLowerCase();
      if (/^(am\/pm|a\/p)/i.test(sec.slice(i, i + 5))) { const m = /^(am\/pm|a\/p)/i.exec(sec.slice(i, i + 5))!; out.push({ k: "ampm", s: m[0] }); i += m[0].length - 1; continue; }
      if ("ymdhs".includes(lc)) { let j = i; while (j + 1 < sec.length && sec[j + 1].toLowerCase() === lc) j++; out.push({ k: "date", s: sec.slice(i, j + 1).toLowerCase() }); i = j; continue; }
      if (ch === "." && /^\.0+/.test(sec.slice(i)) && out.some(t => t.k === "date")) { const m = /^\.0+/.exec(sec.slice(i))!; out.push({ k: "date", s: m[0] }); i += m[0].length - 1; continue; }
      lit(ch); continue;
    }
    if (ch === "0" || ch === "#" || ch === "?") out.push({ k: "d", s: ch });
    else if (ch === ".") out.push({ k: "dot" });
    else if (ch === ",") out.push({ k: "comma" });
    else if (ch === "%") out.push({ k: "pct" });
    else if ((ch === "E" || ch === "e") && (sec[i + 1] === "+" || sec[i + 1] === "-")) { out.push({ k: "exp", plus: sec[i + 1] === "+" }); i++; }
    else if (ch === "@") out.push({ k: "at" });
    else lit(ch);
  }
  return out;
}

/* ---------- numbers ---------- */
function numberSection(toks: Tok[], showMinus: boolean): (v: number) => string {
  if (toks.length === 1 && toks[0].k === "gen") return v => general(v);
  const first = toks.findIndex(t => t.k === "d" || t.k === "dot");
  const ex = toks.findIndex(t => t.k === "exp");
  const lastD = (() => { let l = -1; toks.forEach((t, i) => { if ((t.k === "d" || t.k === "dot") && (ex < 0 || i < ex)) l = i; }); return l; })();
  const litOf = (a: number, b: number) => toks.slice(a, b).map(t => t.k === "lit" ? t.s : t.k === "pct" ? "%" : t.k === "at" ? "" : "").join("");
  if (first < 0 && toks.some(t => t.k === "at")) return v => general(v); // a text format shows a number as it is
  if (first < 0) { const s = litOf(0, toks.length); return () => s; } // only text, like "-" for a zero
  const pre = litOf(0, first);
  let int = 0, minInt = 0, dec = 0, minDec = 0, thousands = false, seenDot = false, scale = 0;
  let k = first;
  for (; k <= lastD; k++) {
    const t = toks[k];
    if (t.k === "d") { if (!seenDot) { int++; if (t.s === "0") minInt++; } else { dec++; if (t.s === "0") minDec++; } }
    else if (t.k === "dot") seenDot = true;
    else if (t.k === "comma") thousands = true;
  }
  // commas right behind the last placeholder scale by 1000 each
  let postFrom = lastD + 1;
  while (postFrom < toks.length && toks[postFrom].k === "comma") { scale++; postFrom++; }
  let sci: { digits: number; plus: boolean } | null = null, end = toks.length;
  if (ex >= 0) {
    let digits = 0; for (let i = ex + 1; i < toks.length && toks[i].k === "d"; i++) digits++;
    sci = { digits: Math.max(digits, 1), plus: (toks[ex] as { plus: boolean }).plus };
    end = ex + 1 + digits;
  }
  const post = sci ? litOf(postFrom, ex) + litOf(end, toks.length) : litOf(postFrom, toks.length);
  const pct = toks.filter(t => t.k === "pct").length;
  const mul = Math.pow(100, pct) / Math.pow(1000, scale);
  const body = (abs: number): string => {
    abs *= mul;
    if (sci) {
      let e = abs === 0 ? 0 : Math.floor(Math.log10(abs)), m = abs === 0 ? 0 : abs / Math.pow(10, e);
      let s = fixed(m, dec);
      if (s.startsWith("10")) { e++; s = fixed(m / 10, dec); }
      return s.replace(".", ",") + "E" + (e < 0 ? "-" : sci.plus ? "+" : "") + String(Math.abs(e)).padStart(sci.digits, "0");
    }
    let s = fixed(abs, dec), i = s.indexOf("."), ip = i < 0 ? s : s.slice(0, i), fp = i < 0 ? "" : s.slice(i + 1);
    while (fp.length > minDec && fp.charCodeAt(fp.length - 1) === 48) fp = fp.slice(0, -1);
    if (ip.length < minInt) ip = "0".repeat(minInt - ip.length) + ip;
    else if (minInt === 0 && ip === "0") ip = "";
    if (thousands) ip = group(ip);
    return ip + (fp ? "," + fp : "");
  };
  return v => {
    const neg = v < 0 && showMinus;
    return (neg ? "-" : "") + pre + body(Math.abs(v)) + post;
  };
}

/* ---------- dates ---------- */
/** Days since 1970-01-01 to y/m/d (proleptic Gregorian). */
function civil(z: number): [number, number, number] {
  z += 719468;
  const era = Math.floor(z / 146097), doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)), mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}
/** Excel serial to days since the epoch. The 1900 system believes in a 29 February 1900. */
export function epochDays(serialFloor: number, date1904: boolean): number {
  if (date1904) return serialFloor - 24107;
  return serialFloor < 60 ? serialFloor - 25568 : serialFloor - 25569;
}
const p2 = (n: number) => (n < 10 ? "0" : "") + n;

function dateSection(toks: Tok[], date1904: boolean): (v: number) => string {
  // "m" is a minute next to hours or seconds, else a month
  const dt = toks.map((t, i) => ({ t, i })).filter(x => x.t.k === "date" || x.t.k === "el");
  const minute = new Set<number>();
  dt.forEach((x, j) => {
    const t = x.t as { s: string };
    if (t.s[0] !== "m" || x.t.k !== "date" || t.s.length > 2) return;
    const prev = dt[j - 1]?.t as { s: string } | undefined, next = dt[j + 1]?.t as { s: string } | undefined;
    if ((prev && prev.s[0] === "h") || (next && next.s[0] === "s")) minute.add(x.i);
  });
  const ampm = toks.some(t => t.k === "ampm");
  const frac = toks.reduce((a, t) => t.k === "date" && t.s[0] === "." ? t.s.length - 1 : a, 0);
  return v => {
    if (v < 0 || !Number.isFinite(v)) return general(v);
    let fl = Math.floor(v), ms = Math.round((v - fl) * 86400000);
    if (!frac) ms = Math.round((v - fl) * 86400) * 1000;
    if (ms >= 86400000) { fl++; ms -= 86400000; }
    const days = epochDays(fl, date1904), [y, mo, d] = civil(days);
    const wd = (((days % 7) + 7) + 4) % 7;
    const hh = Math.floor(ms / 3600000), mi = Math.floor(ms / 60000) % 60, ss = Math.floor(ms / 1000) % 60;
    let out = "";
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k === "lit") out += t.s;
      else if (t.k === "ampm") out += t.s.length > 3 ? (hh < 12 ? "AM" : "PM") : hh < 12 ? "A" : "P";
      else if (t.k === "el") {
        const total = Math.round(v * 86400), n = t.s[0] === "h" ? Math.floor(total / 3600) : t.s[0] === "m" ? Math.floor(total / 60) : total;
        out += String(n).padStart(t.s.length, "0");
      } else if (t.k === "date") {
        const s = t.s, c = s[0], n = s.length;
        if (c === "y") out += n <= 2 ? p2(((y % 100) + 100) % 100) : String(y).padStart(4, "0");
        else if (c === "m" && !minute.has(i)) out += n === 1 ? mo : n === 2 ? p2(mo) : n === 3 ? DE_MON[mo - 1] : n === 4 ? DE_MONTHS[mo - 1] : DE_MONTHS[mo - 1][0];
        else if (c === "m") out += n === 1 ? mi : p2(mi);
        else if (c === "d") out += n === 1 ? d : n === 2 ? p2(d) : n === 3 ? DE_DAY[wd] : DE_DAYS[wd];
        else if (c === "h") { const h = ampm ? hh % 12 || 12 : hh; out += n === 1 ? h : p2(h); }
        else if (c === "s") out += n === 1 ? ss : p2(ss);
        else if (c === ".") out += "," + String(ms % 1000).padStart(3, "0").slice(0, n - 1);
      }
    }
    return out;
  };
}

/* ---------- a whole format code ---------- */
const cache = new Map<string, Compiled>();
export function compileFormat(code: string, date1904 = false): Compiled {
  const key = (date1904 ? "1" : "0") + code;
  let c = cache.get(key);
  if (!c) { c = build(code, date1904); cache.set(key, c); }
  return c;
}
function build(code: string, date1904: boolean): Compiled {
  const secs = splitSections(code);
  const forms = secs.map(s => {
    const t = s.trim().toLowerCase();
    if (t === "general" || t === "standard" || t === "") return { date: false, f: (v: number) => (t === "" && secs.length > 1 ? "" : general(v)) };
    const date = sectionIsDate(s), toks = tokenize(s, date);
    // one section shows the sign itself; with several the sections are the signs
    return { date, f: date ? dateSection(toks, date1904) : numberSection(toks, secs.length === 1) };
  });
  const isDate = forms[0].date;
  const abs = (f: (v: number) => string) => (v: number) => f(Math.abs(v));
  let fmt: (n: number) => string;
  if (forms.length === 1) fmt = forms[0].f;
  else if (forms.length === 2) { const a = forms[0].f, b = abs(forms[1].f); fmt = v => (v < 0 ? b(v) : a(v)); }
  else { const a = forms[0].f, b = abs(forms[1].f), z = forms[2].f; fmt = v => (v > 0 ? a(v) : v < 0 ? b(v) : z(v)); }
  return { isDate, fmt };
}

/* ---------- reading what a person types, the German way ---------- */
/** Days since 1970-01-01 of y/m/d (proleptic Gregorian); the inverse of civil(). */
export function daysFromCivil(y: number, m: number, d: number): number {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400), yoe = y - era * 400, doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}
/** The Excel serial of a calendar date; null when the date does not exist. */
export function serialOfDate(y: number, m: number, d: number, date1904 = false): number | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900) return null;
  const days = daysFromCivil(y, m, d), [yy, mm, dd] = civil(days);
  if (yy !== y || mm !== m || dd !== d) return null;
  return date1904 ? days + 24107 : days + (days >= -25508 ? 25569 : 25568);
}
const DE_INT = /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/;
/** "1.234,56", "1234,5", "-3", "1,5E3" as a number; NaN for anything else. Leading zeros ("007") are not numbers: ids and postcodes. */
export function parseGermanNumber(s: string): number {
  s = s.trim();
  if (/^[+-]?0\d/.test(s) && !/^[+-]?0,/.test(s)) return NaN;
  if (DE_INT.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  if (/^[+-]?\d+(?:,\d+)?[eE][+-]?\d+$/.test(s)) return Number(s.replace(",", "."));
  return NaN;
}
/** "3.12.2026", "03.12.26", "2026-12-03" as a serial; null when it is no date. */
export function parseGermanDate(s: string, date1904 = false): number | null {
  s = s.trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/.exec(s);
  if (m) { let y = +m[3]; if (m[3].length === 2) y += y < 30 ? 2000 : 1900; return serialOfDate(y, +m[2], +m[1], date1904); }
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  return m ? serialOfDate(+m[1], +m[2], +m[3], date1904) : null;
}
/** "12:30" or "12:30:15" as a fraction of a day (the part of a serial); null otherwise. */
export function parseTime(s: string): { n: number; seconds: boolean } | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m || +m[1] > 23 || +m[2] > 59 || (m[3] && +m[3] > 59)) return null;
  return { n: (+m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0)) / 86400, seconds: !!m[3] };
}
