// A PNG (8 bit, not interlaced: what a canvas writes) decoded to RGB and alpha, for the signature stamp.
import { inflate } from "./objects";

/** `url` is the picture as the page can draw it (a data URL), set by the view. */
export interface Raster { w: number; h: number; rgb: Uint8Array; alpha: Uint8Array | null; url?: string }

export async function decodePng(b: Uint8Array): Promise<Raster> {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 33 || sig.some((v, i) => b[i] !== v)) throw new Error("not a png");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8, w = 0, h = 0, depth = 0, ct = 0, il = 0;
  const idat: Uint8Array[] = [];
  let plte: Uint8Array | null = null, trns: Uint8Array | null = null;
  while (p + 8 <= b.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]), d = b.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); depth = b[p + 16]; ct = b[p + 17]; il = b[p + 20]; }
    else if (type === "IDAT") idat.push(d);
    else if (type === "PLTE") plte = d;
    else if (type === "tRNS") trns = d;
    else if (type === "IEND") break;
    p += 12 + len;
  }
  if (!w || !h || depth !== 8 || il !== 0 || ![0, 2, 3, 4, 6].includes(ct)) throw new Error("unsupported png");
  let n = 0; for (const c of idat) n += c.length;
  const z = new Uint8Array(n); let q = 0; for (const c of idat) { z.set(c, q); q += c.length; }
  const raw = await inflate(z);
  const ch = ct === 0 ? 1 : ct === 2 ? 3 : ct === 3 ? 1 : ct === 4 ? 2 : 4, row = w * ch;
  if (raw.length < h * (row + 1)) throw new Error("short png");
  const px = new Uint8Array(h * row);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (row + 1)], s = y * (row + 1) + 1, d = y * row;
    for (let i = 0; i < row; i++) {
      const x = raw[s + i], a = i >= ch ? px[d + i - ch] : 0, up = y ? px[d - row + i] : 0, c = y && i >= ch ? px[d - row + i - ch] : 0;
      let v = x;
      if (ft === 1) v = x + a; else if (ft === 2) v = x + up; else if (ft === 3) v = x + ((a + up) >> 1);
      else if (ft === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); }
      px[d + i] = v & 255;
    }
  }
  const rgb = new Uint8Array(w * h * 3); let alpha: Uint8Array | null = null;
  if (ct === 6 || ct === 4 || (ct === 3 && trns)) alpha = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (ct === 6) { rgb[i * 3] = px[i * 4]; rgb[i * 3 + 1] = px[i * 4 + 1]; rgb[i * 3 + 2] = px[i * 4 + 2]; alpha![i] = px[i * 4 + 3]; }
    else if (ct === 2) { rgb[i * 3] = px[i * 3]; rgb[i * 3 + 1] = px[i * 3 + 1]; rgb[i * 3 + 2] = px[i * 3 + 2]; }
    else if (ct === 0) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = px[i];
    else if (ct === 4) { rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = px[i * 2]; alpha![i] = px[i * 2 + 1]; }
    else { const k = px[i]; rgb[i * 3] = plte?.[k * 3] ?? 0; rgb[i * 3 + 1] = plte?.[k * 3 + 1] ?? 0; rgb[i * 3 + 2] = plte?.[k * 3 + 2] ?? 0; if (alpha) alpha[i] = trns && k < trns.length ? trns[k] : 255; }
  }
  return { w, h, rgb, alpha };
}
