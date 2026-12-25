// Recordings end to end (docs/recordings.md): what a browser's recorder sends (a fragmented MP4, a WebM), the copy that can
// be sought, the line of its loudness, the title from its first words, and an imported memo that becomes one.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterTitle, isFragmented, PEAKS, peaksOf, recordingType, spokenTitle, untitled } from "../server/recording";
import { pairDevice, seedSession, startServer, type Srv } from "./helpers";

const suite = Bun.which("ffmpeg") && Bun.which("ffprobe") ? describe : describe.skip;
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const j = (r: Response) => r.json() as Promise<any>;
let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "monet-rec-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
/** three seconds: a tone, silence, a quieter tone */
async function make(name: string, args: string[]): Promise<Uint8Array> {
  const out = join(dir, name);
  const p = Bun.spawn(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc='(lt(t,1)+0.2*gt(t,2))*0.5*sin(2*PI*300*t)':d=3:s=48000", ...args, out], { stderr: "pipe" });
  expect(await p.exited, await new Response(p.stderr).text()).toBe(0);
  return new Uint8Array(await Bun.file(out).arrayBuffer());
}
const FRAG = ["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "500000", "-f", "mp4"];

describe("what a recording is called", () => {
  test("its first sentence, cut to a line; its time while there are no words", () => {
    expect(spokenTitle("Der Schlüssel liegt unter der Matte. Und noch etwas.")).toBe("Der Schlüssel liegt unter der Matte");
    expect(spokenTitle("Ja. Also ich wollte dir noch von der Reise nach Rom erzählen, bevor ich es wieder vergesse.")).toBe("Ja. Also ich wollte dir noch von der Reise nach Rom…");
    expect(spokenTitle("Kommst du heute Abend? Ich koche.")).toBe("Kommst du heute Abend?");
    expect(spokenTitle("  ")).toBe("");
    expect(untitled(Date.UTC(2026, 11, 25, 13, 30))).toBe("Aufnahme, 14:30 Uhr");
    expect(untitled(Date.UTC(2026, 6, 1, 13, 5))).toBe("Aufnahme, 15:05 Uhr");
  });
  test("a card goes on where the title stops", () => {
    const t = "Der Schlüssel liegt unter der Matte. Und noch etwas.";
    expect(afterTitle(t, spokenTitle(t))).toBe("Und noch etwas.");
    expect(afterTitle(t, "Schlüssel")).toBe(t);
  });
  test("an MP4 or a WebM is sound here, a picture is not", () => {
    const h = (...a: (string | number)[]) => new Uint8Array(a.flatMap(x => typeof x === "string" ? [...x].map(c => c.charCodeAt(0)) : [x]));
    expect(recordingType(h(0, 0, 0, 24, "ftypisom"), "a.m4a")).toMatchObject({ format: "m4a", kind: "audio" });
    expect(recordingType(h(0x1a, 0x45, 0xdf, 0xa3), "a.weba")).toMatchObject({ format: "weba", mime: "audio/webm" });
    expect(recordingType(h(0xff, 0xd8, 0xff, 0xe0), "a.m4a")).toBeNull();
  });
});

suite("recordings", () => {
  let srv: Srv, cookie: string, mac: { token: string };
  beforeAll(async () => { srv = await startServer(); cookie = await seedSession(srv); mac = await pairDevice(srv, cookie, "mac"); }, 60_000);
  afterAll(async () => { await srv?.stop(); });
  const START = Date.UTC(2026, 10, 3, 9, 15);
  async function up(b: Uint8Array, name: string, recorded = true) {
    const r = await srv.fetch(`/api/upload/${sha(b)}?offset=0&total=${b.length}&name=${encodeURIComponent(name)}&mtime=${START}${recorded ? "&recorded=1" : ""}`, { method: "PUT", cookie, body: b });
    expect(r.status).toBe(200);
    return j(r);
  }
  async function done(id: number, ok = (d: any) => d.state !== "pending") {
    for (let i = 0; i < 200; i++) { const d = await j(await srv.fetch(`/api/docs/${id}`, { cookie })); if (ok(d)) return d; await Bun.sleep(50); }
    throw new Error("never got there");
  }
  const heard = (id: number, texts: string[]) => srv.fetch(`/api/index/speech/doc/${id}`, { method: "POST", token: mac.token, origin: null, json: { model: "apple-speech", lang: "de-DE", segments: texts.map((t, i) => ({ s: i * 1000, e: i * 1000 + 900, t })) } });

  let id = 0;
  test("a fragmented MP4 becomes a recording with a length, a line and a copy that has its index in front", async () => {
    const b = await make("frag.m4a", FRAG);
    expect(isFragmented(join(dir, "frag.m4a"))).toBe(true);
    const r = await up(b, "Aufnahme.m4a");
    expect(r.doc).toMatchObject({ kind: "audio", format: "m4a", title: "Aufnahme, 10:15 Uhr", modifiedAt: START, rec: { titled: false, heard: "wait", words: "", peaks: [] } });
    const d = await done(id = r.doc.id);
    expect(d.state).toBe("ok");
    expect(Math.abs(d.durationMs - 3000)).toBeLessThan(120);
    expect(d.rec.peaks).toHaveLength(PEAKS);
    const third = (k: number) => d.rec.peaks.slice(k * 32 + 4, k * 32 + 28).reduce((a: number, x: number) => a + x, 0) / 24;
    expect(third(0)).toBeGreaterThan(90); expect(third(1)).toBeLessThan(5); expect(third(2)).toBeGreaterThan(12); expect(third(2)).toBeLessThan(30);
    const play = await srv.fetch(`/media/doc/${id}/play`, { cookie });
    expect(play.headers.get("content-type")).toBe("audio/mp4");
    await Bun.write(join(dir, "play.m4a"), await play.arrayBuffer());
    expect(isFragmented(join(dir, "play.m4a"))).toBe(false);
    // the original is never changed
    expect(sha(new Uint8Array(await (await srv.fetch(`/media/doc/${id}/o`, { cookie })).arrayBuffer()))).toBe(sha(b));
    expect((await srv.fetch(`/media/doc/${id}/play`, { cookie, headers: { range: "bytes=0-9" } })).status).toBe(206);
  }, 60_000);

  test("its words give it a title and are found; a name somebody gave stays, and can be taken away again", async () => {
    expect(await j(await srv.fetch("/api/index/speech/pending", { token: mac.token }))).toContainEqual({ ref: "doc", id, durationMs: expect.any(Number), ext: "m4a" });
    await heard(id, ["Der Schlüssel liegt unter der Matte.", "Bitte gieß die Zitronen."]);
    let [d] = (await j(await srv.fetch("/api/docs?kind=audio&recorded=1", { cookie }))).docs;
    expect(d).toMatchObject({ id, title: "Der Schlüssel liegt unter der Matte", rec: { titled: false, heard: "ok", words: "Bitte gieß die Zitronen." } });
    expect((await j(await srv.fetch("/api/docs?kind=audio&recorded=1&q=zitronen", { cookie }))).docs.map((x: any) => x.id)).toEqual([id]);
    expect((await j(await srv.fetch("/api/docs?kind=audio&recorded=1&q=orangen", { cookie }))).docs).toEqual([]);
    const patch = (json: unknown) => srv.fetch(`/api/docs/${id}`, { method: "PATCH", cookie, json });
    expect(await j(await patch({ title: "Für Nora" }))).toMatchObject({ title: "Für Nora", rec: { titled: true, words: "Der Schlüssel liegt unter der Matte. Bitte gieß die Zitronen." } });
    await heard(id, ["Etwas anderes wurde verstanden."]);
    expect((await done(id)).title).toBe("Für Nora");
    expect((await j(await patch({ title: null }))).title).toBe("Etwas anderes wurde verstanden");
    await heard(id, []);
    expect(await done(id)).toMatchObject({ title: "Aufnahme, 10:15 Uhr", rec: { heard: "none", words: "" } });
  }, 60_000);

  test("a WebM becomes AAC for playing and for the Mac", async () => {
    const r = await up(await make("a.webm", ["-c:a", "libopus", "-f", "webm"]), "Aufnahme.weba");
    expect(r.doc.format).toBe("weba");
    const d = await done(r.doc.id);
    expect(d.state).toBe("ok"); expect(Math.abs(d.durationMs - 3000)).toBeLessThan(150);
    expect((await srv.fetch(`/media/doc/${d.id}/play`, { cookie })).headers.get("content-type")).toBe("audio/mp4");
    expect((await j(await srv.fetch("/api/index/speech/pending", { token: mac.token }))).find((p: any) => p.id === d.id).ext).toBe("m4a");
  }, 60_000);

  test("an imported memo moves to the recordings and back, with its title; nothing else can", async () => {
    const r = await up(await make("memo.mp3", ["-c:a", "libmp3lame"]), "Memo.mp3", false);
    expect((await done(r.doc.id)).rec).toBeUndefined();
    const patch = (i: number, json: unknown) => srv.fetch(`/api/docs/${i}`, { method: "PATCH", cookie, json });
    expect(await j(await patch(r.doc.id, { recorded: true }))).toMatchObject({ title: "Memo", rec: { titled: true } });
    expect((await done(r.doc.id, d => d.rec?.peaks.length > 0)).rec.peaks).toHaveLength(PEAKS);
    expect((await j(await patch(r.doc.id, { recorded: false }))).rec).toBeUndefined();
    expect((await patch(r.doc.id, { title: null })).status).toBe(400);
    const csv = await j(await srv.fetch(`/api/upload/${sha(new TextEncoder().encode("a,b\n"))}?offset=0&total=4&name=a.csv&recorded=1`, { method: "PUT", cookie, body: "a,b\n" }));
    expect(csv.doc.rec).toBeUndefined();
    expect((await patch(csv.doc.id, { recorded: true })).status).toBe(400);
  }, 60_000);

  test("silence is a flat line, and a recording without sound fails but keeps its original", async () => {
    await make("still.wav", ["-af", "volume=0", "-c:a", "pcm_s16le"]);
    expect((await peaksOf(join(dir, "still.wav"), 3000)).every(x => x === 0)).toBe(true);
    const r = await up(new Uint8Array([0, 0, 0, 16, ...new TextEncoder().encode("ftypisom"), 0, 0, 0, 0]), "Leer.m4a");
    const d = await done(r.doc.id);
    expect(d).toMatchObject({ state: "failed", kind: "audio", rec: { peaks: [] } });
    expect((await srv.fetch(`/media/doc/${d.id}/o`, { cookie })).status).toBe(200);
  }, 60_000);

  test("the page may use the microphone, others inside it may not", async () => {
    expect((await srv.fetch("/api/household", { cookie })).headers.get("permissions-policy")).toContain("microphone=(self)");
  });
});
