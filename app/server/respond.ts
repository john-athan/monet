// A file as an HTTP answer: ETag, Range, and the name a download carries. Knows no routes and no database.
import { existsSync } from "node:fs";
import { fail } from "./util";

export const IMMUTABLE = "private, max-age=31536000, immutable";
export function fileResponse(req: Request, path: string, type: string, etag: string, cache = IMMUTABLE, extra: Record<string, string> = {}): Response {
  if (!existsSync(path)) return fail(404, "Das gibt es nicht (mehr).");
  const h: Record<string, string> = { "content-type": type, etag, "cache-control": cache, "accept-ranges": "bytes", ...extra };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: h });
  const f = Bun.file(path), size = f.size;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (r && (r[1] || r[2])) {
    let a = r[1] ? Number(r[1]) : size - Number(r[2]), b = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
    a = Math.max(0, a);
    if (a > b || a >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(f.slice(a, b + 1), { status: 206, headers: { ...h, "content-range": `bytes ${a}-${b}/${size}`, "content-length": String(b - a + 1) } });
  }
  return new Response(f, { headers: { ...h, "content-length": String(size) } });
}

/** Content-Disposition for the original of a file: ASCII fallback plus RFC 5987 filename*, no control characters. */
export function attachment(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, "").trim() || "Datei";
  const ascii = clean.replace(/[^\x20-\x7e]|["\\%;]/g, "_");
  const star = encodeURIComponent(clean).replace(/['()*]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}
