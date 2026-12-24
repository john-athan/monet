import { expect, test } from "bun:test";
import { api, hooks } from "../client/lib/api";

test("a queued import checks duplicates in its original library, even when the page changes", async () => {
  const page = hooks.of;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: req => Response.json(req.headers.get("x-monet-of")),
  });
  const url = new URL("/api/upload/check", server.url).href;
  try {
    hooks.of = () => 2;
    expect(await api(url)).toBe("2");
    expect(await api(url, { method: "POST", json: { hashes: [] }, of: null })).toBeNull();
    hooks.of = () => null;
    expect(await api(url, { method: "POST", json: { hashes: [] }, of: 2 })).toBe("2");
    expect(await api(url)).toBeNull();
  } finally {
    hooks.of = page;
    server.stop(true);
  }
});
