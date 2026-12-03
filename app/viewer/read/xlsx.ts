// xlsx and xlsm: the zip directory, the workbook parts, then the sheet XML streamed through a hand written scanner.
// Formulas are not computed: the value Excel stored in <v> is what is shown.
import type { CellStyle, Sheet, Workbook, Zip } from "../types";
import { Grid, MAX_CHARS, MAX_ROWS, T_BLANK, T_BOOL, T_FORMULA, T_NUM, T_SST } from "./grid";
import { builtinFormat, compileFormat } from "./numfmt";
import { Reporter, Slicer, XmlScanner, attr, decodeEntities, decodeEsc, scanAll, throwIfAborted, unreadable, type XmlHandler } from "./util";
import { openZip } from "./zip";

/** Excel column width units (characters) to CSS px, as Excel itself computes it for the default font. */
const widthPx = (w: number) => Math.trunc(((256 * w + Math.trunc(128 / 7)) / 256) * 7);

/* ---------- workbook.xml, rels ---------- */
interface WbInfo { sheets: { name: string; hidden: boolean; rid: string }[]; active: number; date1904: boolean }
function parseWorkbook(xml: string): WbInfo {
  const info: WbInfo = { sheets: [], active: 0, date1904: false };
  scanAll(xml, {
    open(name, a) {
      if (name === "sheet") info.sheets.push({ name: attr(a, "name") ?? "", hidden: /hidden/i.test(attr(a, "state") ?? ""), rid: attr(a, "r:id") ?? attr(a, "id") ?? "" });
      else if (name === "workbookPr") info.date1904 = /^(1|true)$/.test(attr(a, "date1904") ?? "");
      else if (name === "workbookView") info.active = parseInt(attr(a, "activeTab") ?? "0", 10) || 0;
    }, close() {}, text() {},
  }, true);
  return info;
}
function parseRels(xml: string): Map<string, string> {
  const m = new Map<string, string>();
  scanAll(xml, { open(name, a) { if (name === "Relationship") m.set(attr(a, "Id") ?? "", attr(a, "Target") ?? ""); }, close() {}, text() {} }, true);
  return m;
}
const sheetPath = (target: string) => {
  if (target.startsWith("/")) return target.slice(1);
  const parts = ("xl/" + target).split("/"), out: string[] = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p !== ".") out.push(p); }
  return out.join("/");
};

/* ---------- theme, styles ---------- */
function parseTheme(xml: string): string[] {
  const order = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
  const got: Record<string, string> = {};
  let cur = "", inScheme = false;
  scanAll(xml, {
    open(name, a) {
      if (name === "clrScheme") inScheme = true;
      else if (inScheme && order.includes(name)) cur = name;
      else if (inScheme && cur && name === "sysClr") got[cur] = "#" + (attr(a, "lastClr") ?? "000000").toLowerCase();
      else if (inScheme && cur && name === "srgbClr") got[cur] = "#" + (attr(a, "val") ?? "000000").toLowerCase();
    },
    close(name) { if (name === "clrScheme") inScheme = false; else if (name === cur) cur = ""; }, text() {},
  }, true);
  // in styles.xml theme="0" is lt1 and "1" is dk1: the first two swap
  const o = [got.lt1, got.dk1, got.lt2, got.dk2, got.accent1, got.accent2, got.accent3, got.accent4, got.accent5, got.accent6, got.hlink, got.folHlink];
  return o.map(c => c ?? "");
}

interface Styles { styles: CellStyle[]; fmts: (((n: number) => string) | null)[]; numStyle: Uint16Array; hasFill: boolean[]; codes: (string | undefined)[] }
function parseStyles(xml: string | null, theme: string[], date1904: boolean): Styles {
  type Font = { b?: boolean; i?: boolean; u?: boolean; s?: boolean; color?: string };
  const custom = new Map<number, string>(), fonts: Font[] = [], fills: (string | undefined)[] = [];
  const xfs: { fmt: number; font: number; fill: number; h?: string; wrap?: boolean }[] = [];
  const colorOf = (a: string): string | undefined => {
    const rgb = attr(a, "rgb");
    if (rgb && rgb.length >= 6) return "#" + rgb.slice(-6).toLowerCase();
    const th = attr(a, "theme");
    return th !== undefined ? theme[+th] || undefined : undefined;
  };
  const flag = (a: string) => !/^(0|false)$/.test(attr(a, "val") ?? "1");
  let sec = "", font: Font | null = null, fill: { solid: boolean; color?: string } | null = null, xf: (typeof xfs)[number] | null = null;
  if (xml) scanAll(xml, {
    open(name, a) {
      switch (name) {
        case "numFmts": case "fonts": case "fills": case "cellXfs": case "cellStyleXfs": case "dxfs": case "cellStyles": sec = name; break;
        case "numFmt": if (sec === "numFmts") custom.set(+(attr(a, "numFmtId") ?? -1), attr(a, "formatCode") ?? ""); break;
        case "font": if (sec === "fonts") font = {}; break;
        case "b": if (font) font.b = flag(a); break;
        case "i": if (font) font.i = flag(a); break;
        case "strike": if (font) font.s = flag(a); break;
        case "u": if (font) font.u = (attr(a, "val") ?? "single") !== "none"; break;
        case "color": if (font) { const c = colorOf(a); if (c && c !== "#000000") font.color = c; } break;
        case "fill": if (sec === "fills") fill = { solid: false }; break;
        case "patternFill": if (fill) fill.solid = attr(a, "patternType") === "solid"; break;
        case "fgColor": if (fill && fill.solid) fill.color = colorOf(a); break;
        case "xf": if (sec === "cellXfs") xf = { fmt: +(attr(a, "numFmtId") ?? 0), font: +(attr(a, "fontId") ?? 0), fill: +(attr(a, "fillId") ?? 0) }; break;
        case "alignment": if (xf) { xf.h = attr(a, "horizontal"); xf.wrap = /^(1|true)$/.test(attr(a, "wrapText") ?? ""); } break;
      }
    },
    close(name) {
      if (name === sec) sec = "";
      else if (name === "font" && font) { fonts.push(font); font = null; }
      else if (name === "fill" && fill) { fills.push(fill.solid && fill.color !== "#ffffff" ? fill.color : undefined); fill = null; }
      else if (name === "xf" && xf) { xfs.push(xf); xf = null; }
    }, text() {},
  }, true);
  const n = Math.max(xfs.length, 1);
  if (!xfs.length) xfs.push({ fmt: 0, font: 0, fill: 0 });
  const styles: CellStyle[] = [], fmts: Styles["fmts"] = [], hasFill: boolean[] = [], codes: (string | undefined)[] = [];
  for (const x of xfs) {
    const st: CellStyle = {}, f = fonts[x.font], fl = fills[x.fill];
    if (f?.b) st.bold = true; if (f?.i) st.italic = true; if (f?.u) st.underline = true; if (f?.s) st.strike = true;
    if (f?.color) st.color = f.color;
    if (fl) st.fill = fl;
    if (x.h === "left" || x.h === "justify") st.align = "left"; else if (x.h === "center" || x.h === "centerContinuous") st.align = "center"; else if (x.h === "right") st.align = "right";
    if (x.wrap) st.wrap = true;
    styles.push(st); hasFill.push(!!fl);
    const code = custom.get(x.fmt) ?? builtinFormat(x.fmt);
    fmts.push(!code || code === "General" ? null : compileFormat(code, date1904).fmt);
    codes.push(code && code !== "General" ? code : undefined);
  }
  // number cells are right aligned unless the style says otherwise: a second set of styles behind the first
  const numStyle = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    if (styles[i].align || n + i > 65535) { numStyle[i] = i; styles.push(styles[i]); }
    else { numStyle[i] = n + i; styles.push({ ...styles[i], align: "right" }); }
    fmts.push(fmts[i]); hasFill.push(hasFill[i]); codes.push(codes[i]);
  }
  return { styles, fmts, numStyle, hasFill, codes };
}

/* ---------- shared strings ---------- */
async function readSharedStrings(zip: Zip): Promise<string[]> {
  const s = zip.stream("xl/sharedStrings.xml");
  const out: string[] = [];
  if (!s) return out;
  let cur = "", inT = false, inPh = false;
  const sc = new XmlScanner({
    open(name) { if (name === "si") cur = ""; else if (name === "t" && !inPh) inT = true; else if (name === "rPh") inPh = true; },
    close(name) {
      if (name === "si") out.push(decodeEsc(cur)); else if (name === "t") inT = false; else if (name === "rPh") inPh = false;
    },
    text(t) { if (inT) cur += decodeEntities(t); },
  }, true);
  const rd = s.getReader(), dec = new TextDecoder(), slicer = new Slicer(20);
  for (;;) { const { done, value } = await rd.read(); if (done) break; sc.feed(dec.decode(value, { stream: true })); await slicer.maybe(); }
  return out;
}

/* ---------- one sheet ---------- */
function colOf(a: string, from: number): number { // "AB12" at `from` -> 27, stops at the first digit
  let c = 0;
  for (let i = from; i < a.length; i++) { const k = a.charCodeAt(i); if (k >= 65 && k <= 90) c = c * 26 + k - 64; else if (k >= 97 && k <= 122) c = c * 26 + k - 96; else break; }
  return c - 1;
}
function refToCell(ref: string): [number, number] {
  const c = colOf(ref, 0); const m = /\d+/.exec(ref);
  return [m ? +m[0] - 1 : 0, c];
}

class SheetParser implements XmlHandler {
  stop = false;
  private curRow = -1; private nextCol = 0;
  private sty = 0; private col = 0; private tcode = 0; private hasV = false;
  private hasF = false; private inV = false; private vtxt = ""; private inIs = false; private inT = false; private inPh = false; private itxt = "";
  private frozenState = false; private xs = 0; private ys = 0;
  constructor(private g: Grid, private st: Styles, private date1904: boolean) {}

  open(name: string, a: string) {
    if (this.stop) return;
    switch (name) {
      case "c": this.cellOpen(a); break;
      case "v": this.inV = true; this.vtxt = ""; break;
      case "f": this.hasF = true; break;
      case "tableParts": case "legacyDrawing": this.g.locked = true; break;
      case "t": if (this.inIs && !this.inPh) this.inT = true; break;
      case "is": this.inIs = true; this.itxt = ""; break;
      case "rPh": this.inPh = true; break;
      case "row": this.rowOpen(a); break;
      case "col": {
        const min = +(attr(a, "min") ?? 0) - 1, max = Math.min(+(attr(a, "max") ?? 0) - 1, 16383), w = attr(a, "width");
        const px = /^(1|true)$/.test(attr(a, "hidden") ?? "") ? 0 : w !== undefined ? widthPx(+w) : undefined;
        if (px !== undefined && min >= 0) for (let k = min; k <= max; k++) this.g.colW[k] = px;
        break;
      }
      case "sheetFormatPr": {
        const dw = attr(a, "defaultColWidth"), dh = attr(a, "defaultRowHeight");
        if (dw) this.g.defColW = widthPx(+dw);
        if (dh) this.g.defRowH = Math.round((+dh * 4) / 3);
        break;
      }
      case "pane": {
        const state = attr(a, "state") ?? "";
        if (state.startsWith("frozen")) { this.g.frozen = { rows: Math.round(+(attr(a, "ySplit") ?? 0)), cols: Math.round(+(attr(a, "xSplit") ?? 0)) }; }
        break;
      }
      case "mergeCell": {
        const ref = attr(a, "ref"); if (!ref) break;
        const [p, q] = ref.split(":"), [r0, c0] = refToCell(p), [r1, c1] = q ? refToCell(q) : [r0, c0];
        if (r1 > r0 || c1 > c0) this.g.merges.push({ r0, c0, r1, c1 });
        break;
      }
    }
  }
  private rowOpen(a: string) {
    const rs = attr(a, "r");
    const r = rs ? +rs - 1 : this.curRow + 1;
    if (r >= MAX_ROWS) { this.g.truncated = true; this.stop = true; return; }
    this.g.beginRow(r);
    this.curRow = Math.max(r, this.curRow); this.nextCol = 0;
    const ht = attr(a, "ht");
    const hidden = /^(1|true)$/.test(attr(a, "hidden") ?? "");
    if (hidden) this.g.rowH.set(this.curRow, 0);
    else if (ht) { const px = Math.round((+ht * 4) / 3); if (px !== this.g.defRowH) this.g.rowH.set(this.curRow, px); }
  }
  private cellOpen(a: string) {
    // one pass over ` r="B5" s="3" t="s"`, no allocations
    let col = -1, sty = 0, tc = 1;
    for (let i = 0, n = a.length; i < n;) {
      while (i < n && a.charCodeAt(i) <= 32) i++;
      const ns = i;
      while (i < n && a.charCodeAt(i) !== 61) i++;
      const nl = i - ns, q = a.charCodeAt(i + 1);
      const vs = i + 2, ve = a.indexOf(q === 39 ? "'" : '"', vs);
      if (ve < 0) break;
      const k = a.charCodeAt(ns);
      if (nl === 1) {
        if (k === 114) col = colOf(a, vs);
        else if (k === 115) { sty = 0; for (let j = vs; j < ve; j++) sty = sty * 10 + a.charCodeAt(j) - 48; }
        else if (k === 116) {
          const l = ve - vs, c = a.charCodeAt(vs);
          tc = l === 1 ? (c === 115 ? 2 : c === 101 ? 4 : c === 98 ? 5 : c === 100 ? 6 : 1) : l === 3 ? 3 : l === 9 ? 7 : 1;
        }
      }
      i = ve + 1;
    }
    this.col = col >= 0 ? col : this.nextCol;
    this.nextCol = this.col + 1;
    this.sty = sty < this.st.styles.length / 2 ? sty : 0;
    this.tcode = tc; this.hasF = false; this.hasV = false; this.vtxt = ""; this.itxt = "";
  }
  text(t: string) {
    if (this.inV) { this.vtxt += t; this.hasV = true; }
    else if (this.inT) this.itxt += decodeEntities(t);
  }
  close(name: string) {
    if (this.stop) return;
    switch (name) {
      case "c": this.cellDone(); break;
      case "v": this.inV = false; break;
      case "t": this.inT = false; break;
      case "is": this.inIs = false; break;
      case "rPh": this.inPh = false; break;
    }
  }
  private cellDone() {
    this.g.fflag = this.hasF ? T_FORMULA : 0;
    this.cellDone2();
    this.g.fflag = 0;
  }
  private cellDone2() {
    const g = this.g, sty = this.sty;
    if (g.chars > MAX_CHARS) { g.truncated = true; this.stop = true; return; }
    switch (this.tcode) {
      case 7: if (this.itxt) g.addText(this.col, sty, decodeEsc(this.itxt)); else this.blank(); return;
      case 2: { // shared string
        if (!this.hasV) return this.blank();
        const i = parseInt(this.vtxt, 10), s = g.sst[i];
        if (s === undefined) return this.blank();
        g.chars += s.length; g.add(this.col, sty, T_SST, i); return;
      }
      case 3: case 4: if (this.hasV && this.vtxt) g.addText(this.col, sty, decodeEsc(decodeEntities(this.vtxt))); else this.blank(); return;
      case 5: if (this.hasV) g.add(this.col, sty, T_BOOL, this.vtxt.trim() === "1" ? 1 : 0); else this.blank(); return;
      case 6: { // ISO 8601 date
        const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d))?)?/.exec(this.vtxt);
        if (!m) { if (this.vtxt) g.addText(this.col, sty, this.vtxt); return; }
        const days = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000, sec = (+(m[4] ?? 0) * 3600 + +(m[5] ?? 0) * 60 + +(m[6] ?? 0)) / 86400;
        const serial = this.date1904 ? days + 24107 + sec : days + (days >= -25508 ? 25569 : 25568) + sec;
        if (g.fmts[sty]) g.add(this.col, sty, T_NUM, serial); else g.addText(this.col, sty, this.vtxt);
        return;
      }
      default: {
        if (!this.hasV || !this.vtxt) return this.blank();
        const x = +this.vtxt;
        if (x !== x) g.addText(this.col, sty, decodeEntities(this.vtxt)); else g.add(this.col, sty, T_NUM, x);
      }
    }
  }
  /** An empty cell is kept only when its style paints a fill. */
  private blank() { if (this.st.hasFill[this.sty] || this.hasF) this.g.add(this.col, this.sty, T_BLANK, 0); }
}

/* ---------- the workbook ---------- */
export async function openXlsx(src: import("../types").Bytes): Promise<Workbook> {
  let zip: Zip | null = null, info: WbInfo, rels: Map<string, string>;
  try {
    zip = await openZip(src);
    if (!zip) throw 0;
    const wb = await zip.text("xl/workbook.xml");
    if (!wb) throw 0;
    info = parseWorkbook(wb);
    rels = parseRels((await zip.text("xl/_rels/workbook.xml.rels")) ?? "");
    if (!info.sheets.length) throw 0;
  } catch { throw unreadable(); }
  const z = zip;
  let prep: Promise<{ styles: Styles; sst: string[] }> | null = null;
  const prepare = () => prep ??= (async () => {
    const themeXml = await z.text("xl/theme/theme1.xml");
    const styles = parseStyles(await z.text("xl/styles.xml"), themeXml ? parseTheme(themeXml) : [], info.date1904);
    return { styles, sst: await readSharedStrings(z) };
  })();

  const loaded = new Map<number, { grid: Grid; listeners: ((s: Sheet) => void)[]; promise: Promise<Sheet> }>();
  const wbk: Workbook = {
    sheets: info.sheets.map(s => ({ name: s.name, hidden: s.hidden })),
    active: Math.min(Math.max(info.active, 0), info.sheets.length - 1),
    load(index, onProgress, signal) {
      if (!(index >= 0 && index < info.sheets.length)) return Promise.reject(new Error("Blatt nicht gefunden"));
      const have = loaded.get(index);
      if (have) {
        if (onProgress) { if (have.grid.done) onProgress(have.grid); else have.listeners.push(onProgress); }
        return have.promise;
      }
      const grid = new Grid(info.sheets[index].name), listeners: ((s: Sheet) => void)[] = onProgress ? [onProgress] : [];
      const promise = (async () => {
        throwIfAborted(signal);
        const { styles, sst } = await prepare();
        grid.styles = styles.styles; grid.fmtCodes = styles.codes; grid.fmts = styles.fmts; grid.numStyle = styles.numStyle; grid.sst = sst;
        const target = rels.get(info.sheets[index].rid);
        const path = target ? sheetPath(target) : "";
        const stream = path ? z.stream(path) : null;
        if (!stream) { grid.done = true; for (const f of listeners) f(grid); return grid; }
        const parser = new SheetParser(grid, styles, info.date1904);
        const sc = new XmlScanner(parser, true), rep = new Reporter<Sheet>(listeners, 60), slicer = new Slicer(10);
        const rd = stream.getReader(), dec = new TextDecoder();
        try {
          for (;;) {
            throwIfAborted(signal);
            const { done, value } = await rd.read();
            if (done) break;
            sc.feed(dec.decode(value, { stream: true }));
            if (parser.stop) break;
            rep.tick(grid, grid.rows);
            await slicer.maybe(signal);
          }
        } finally { try { await rd.cancel(); } catch { /* already closed */ } }
        grid.endRow();
        grid.done = true;
        rep.done(grid);
        return grid;
      })();
      const entry = { grid, listeners, promise };
      loaded.set(index, entry);
      promise.catch(() => { if (loaded.get(index) === entry) loaded.delete(index); }); // an aborted or failed load starts over next time
      return promise;
    },
  };
  return wbk;
}
