import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Run the actual fetch listener with isolated storage. Deleting a cache detaches
// its handle, including for a thumbnail that is still in flight at sign-out.
const origin = "https://monet.test";
const source = readFileSync(import.meta.dir + "/../client/sw.js", "utf8").replace("__VERSION__", "test");
function worker(fetch: () => Promise<Response>) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const buckets = new Map<string, Map<string, Response>>();
  buckets.set("monet-test", new Map([["/", new Response("installed shell")]]));
  const path = (key: string | Request) => typeof key === "string" ? key : new URL(key.url).pathname;
  runInNewContext(source, {
    URL, location: { origin }, fetch, __ASSETS__: ["/", "/assets/pond.webp"],
    self: { addEventListener(type: string, handler: (event: unknown) => void) { handlers[type] = handler; } },
    caches: {
      async open(name: string) {
        const cache = buckets.get(name) ?? new Map<string, Response>();
        buckets.set(name, cache);
        return {
          match: (key: string | Request) => cache.get(path(key))?.clone(),
          put: (key: Request, response: Response) => cache.set(path(key), response),
        };
      },
    },
  });
  async function get(url: string, destination = "document", range = false) {
    const work: Promise<unknown>[] = [];
    let result: Promise<Response> | undefined;
    handlers.fetch({
      request: { url: new URL(url, origin).href, method: "GET", headers: new Headers(range ? { range: "bytes=0-9" } : {}),
        destination, mode: destination === "document" ? "navigate" : "no-cors" },
      respondWith(r: Promise<Response>) { result = r; },
      waitUntil(task: Promise<unknown>) { work.push(task); },
    });
    const body = await (await result)?.text();
    await Promise.all(work);
    return body;
  }
  return { buckets, get };
}

test("online navigation cannot replace the installed offline page", async () => {
  let online = true;
  const { get } = worker(async () => {
    if (!online) throw new Error("offline");
    return new Response("newer page");
  });
  expect(await get("/notiz/12")).toBe("newer page");
  online = false;
  expect(await get("/bei/2/suche?q=Juli")).toBe("installed shell");
  expect(await get("/")).toBe("installed shell");
  for (const url of ["/api/auth/state", "/media/1/s", "/bearbeiten/1", "/models/test", "https://other.test/"]) {
    expect(await get(url)).toBeUndefined();
  }
});

test("only thumbnail and face images use the photo cache", async () => {
  let n = 0;
  const { buckets, get } = worker(async () => new Response(String(++n)));
  for (const url of ["/media/1/s", "/media/2/m", "/media/face/3"]) {
    const image = await get(url, "image");
    expect(await get(url, "image")).toBe(image);
  }
  expect(n).toBe(3);
  expect(await get("/media/4/l", "image")).toBeUndefined();
  expect(await get("/media/5/o", "image")).toBeUndefined();
  expect(await get("/media/6/m", "image", true)).toBeUndefined();
  expect(await get("/assets/pond.webp", "image")).toBe("4");
  expect(buckets.get("monet-thumbs")?.size).toBe(3);
});

test("signing out during a download leaves no thumbnail cache", async () => {
  const { buckets, get } = worker(async () => {
    buckets.delete("monet-thumbs");
    return new Response("picture");
  });
  expect(await get("/media/1/m", "image")).toBe("picture");
  expect(buckets.has("monet-thumbs")).toBe(false);
});
