// A chunk that would eat into the disk reserve is a 507 and leaves the part as it was; with room again the same chunk goes through.
// In-process with a fake free-space function, so no disk is filled; a subprocess because upload.ts reads its paths from the env.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "./helpers";

test("507 when the reserve would be breached, then the same chunk succeeds once space is free", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monet-disk-"));
  const script = `
    const { putChunk, disk, DISK_RESERVE } = await import(${JSON.stringify(join(ROOT, "server/upload.ts"))});
    const sha = "d".repeat(64), p = { owner: 1, deviceId: null };
    const put = () => putChunk(new Request("http://x/api/upload/" + sha + "?offset=0&total=100", { method: "PUT", headers: { "content-length": "10" }, body: new Uint8Array(10) }), p, sha);
    disk.free = () => DISK_RESERVE + 5;
    const low = await put();
    const lowBody = await low.json();
    disk.free = () => DISK_RESERVE + 10;
    const ok = await put();
    console.log(JSON.stringify({ low: low.status, lowBody, ok: ok.status, okBody: await ok.json() }));`;
  const p = Bun.spawn(["bun", "-e", script], { cwd: ROOT, stdout: "pipe", stderr: "pipe",
    env: { ...process.env, MONET_DB: join(dir, "monet.db"), MONET_DATA: join(dir, "data"), MONET_ORIGINALS: join(dir, "originals") } });
  const out = await new Response(p.stdout).text(); await p.exited;
  const r = JSON.parse(out.trim().split("\n").pop()!);
  expect(r.low).toBe(507);
  expect(r.lowBody).toMatchObject({ received: 0 });
  expect(existsSync(join(dir, "data", "up", "d".repeat(64) + ".part"))).toBe(true); // created by the second, accepted chunk
  expect(r.ok).toBe(200);
  expect(r.okBody).toEqual({ received: 10 });
  rmSync(dir, { recursive: true, force: true });
});
