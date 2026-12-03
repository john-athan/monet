// Turning a JPEG without recompressing it: only the EXIF Orientation tag changes (docs/viewer.md, "Editing", images).
// The tag says how a viewer must turn the stored pixels; turning the picture one more step is one more step in the tag.

/** Orientation value -> [mirrored horizontally first, then turned clockwise by this many degrees]. */
const DECODE: Record<number, [boolean, number]> = {
  1: [false, 0], 2: [true, 0], 3: [false, 180], 4: [true, 180], 5: [true, 270], 6: [false, 90], 7: [true, 90], 8: [false, 270],
};
const ENCODE = new Map<string, number>(Object.entries(DECODE).map(([v, [m, r]]) => [`${m}:${r}`, Number(v)]));

/** The orientation after the picture is also turned clockwise by `rot` (0, 90, 180, 270) as it is displayed. */
export function composeOrientation(current: number, rot: number): number {
  const [mirror, r] = DECODE[current] ?? DECODE[1];
  return ENCODE.get(`${mirror}:${(((r + rot) % 360) + 360) % 360}`)!;
}

interface Tag { /** offset of the 2 value bytes of the Orientation entry */ at: number; le: boolean; value: number }
interface Scan { app1End: number; tag: Tag | null; hasExif: boolean; afterApp0: number }

const u16 = (b: Uint8Array, o: number, le = false) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
const u32 = (b: Uint8Array, o: number, le = false) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);

export const isJpeg = (b: Uint8Array) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** Walks the segments up to the scan; finds the Exif APP1 and the Orientation entry in IFD0. */
function scan(b: Uint8Array): Scan | null {
  if (!isJpeg(b)) return null;
  let o = 2;
  const r: Scan = { app1End: 2, tag: null, hasExif: false, afterApp0: 2 };
  while (o + 4 <= b.length && b[o] === 0xff) {
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m === 0xda || m === 0xd9 || (m >= 0xd0 && m <= 0xd8) || m === 0x01) break;
    const len = u16(b, o + 2), end = o + 2 + len;
    if (len < 2 || end > b.length) return null;
    if (m === 0xe0 && o === r.afterApp0) r.afterApp0 = end;
    if (m === 0xe1 && !r.hasExif && len >= 16 && b[o + 4] === 0x45 && b[o + 5] === 0x78 && b[o + 6] === 0x69 && b[o + 7] === 0x66 && b[o + 8] === 0 && b[o + 9] === 0) {
      r.hasExif = true; r.app1End = end;
      const t = o + 10, le = b[t] === 0x49 && b[t + 1] === 0x49;
      if (!(le || (b[t] === 0x4d && b[t + 1] === 0x4d)) || u16(b, t + 2, le) !== 42) return null;
      const ifd = t + u32(b, t + 4, le);
      if (ifd + 2 > end) return null;
      const n = u16(b, ifd, le);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 12 > end) return null;
        if (u16(b, e, le) === 0x0112) {
          if (u16(b, e + 2, le) !== 3 || u32(b, e + 4, le) !== 1) return null;
          r.tag = { at: e + 8, le, value: u16(b, e + 8, le) };
          break;
        }
      }
    }
    o = end;
  }
  return r;
}

/** The stored orientation, 1 when there is none or the file is not a readable JPEG. */
export function readOrientation(b: Uint8Array): number {
  const v = scan(b)?.tag?.value ?? 1;
  return v >= 1 && v <= 8 ? v : 1;
}

/** An APP1 segment holding an Exif block with only the Orientation entry, big endian. 36 bytes. */
function exifSegment(orientation: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

/**
 * The same JPEG turned clockwise by `rot` (0, 90, 180, 270) in its orientation tag, nothing else touched.
 * Without an Exif block one is inserted after the JFIF segment. Returns null when the bytes are not a JPEG, or when
 * an Exif block exists without an Orientation entry (adding one would shift every offset in it: that file goes
 * through the native `imagesave` instead, which keeps its metadata).
 */
export function turnJpeg(b: Uint8Array, rot: number): Uint8Array | null {
  const s = scan(b);
  if (!s) return null;
  if (s.hasExif && !s.tag) return null;
  if (s.tag) {
    const cur = s.tag.value >= 1 && s.tag.value <= 8 ? s.tag.value : 1;
    const next = composeOrientation(cur, rot);
    const out = b.slice();
    if (s.tag.le) { out[s.tag.at] = next; out[s.tag.at + 1] = 0; } else { out[s.tag.at] = 0; out[s.tag.at + 1] = next; }
    return out;
  }
  const seg = exifSegment(composeOrientation(1, rot)), at = s.afterApp0;
  const out = new Uint8Array(b.length + seg.length);
  out.set(b.subarray(0, at), 0); out.set(seg, at); out.set(b.subarray(at), at + seg.length);
  return out;
}

/** Pixel size of a JPEG, PNG or GIF as shown (orientation applied for a JPEG); null for anything else. */
export function imageSize(b: Uint8Array): [number, number] | null {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return [u32(b, 16), u32(b, 20)];
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return [u16(b, 6, true), u16(b, 8, true)];
  if (!isJpeg(b)) return null;
  let o = 2;
  while (o + 4 <= b.length && b[o] === 0xff) {
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
    const len = u16(b, o + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = u16(b, o + 5), w = u16(b, o + 7);
      return readOrientation(b) >= 5 ? [h, w] : [w, h];
    }
    if (m === 0xda || m === 0xd9) break;
    o += 2 + len;
  }
  return null;
}
