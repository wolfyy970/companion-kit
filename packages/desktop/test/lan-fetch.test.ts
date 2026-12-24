import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { curlFetch } from "../src/discovery/lan-fetch.js";

/** The way around macOS's local network rules, against a made-up server. It needs curl, not macOS. */
const it = test.skipIf(!existsSync("/usr/bin/curl"));

let server: ReturnType<typeof Bun.serve>;
let at = "";
const seen: Array<{ method: string; headers: Headers; body: Buffer }> = [];
let hungUp = false;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      seen.push({ method: req.method, headers: req.headers, body: Buffer.from(await req.arrayBuffer()) });
      if (pathname === "/away") return new Response("moved", { status: 302, headers: { location: "http://127.0.0.1:1/" } });
      if (pathname === "/empty") return new Response(null, { status: 204 });
      if (pathname === "/bytes") return new Response(new Uint8Array([0, 255, 10, 13, 10, 13, 128]), { headers: { "content-type": "image/x", etag: '"1"' } });
      if (pathname === "/never") return new Promise<Response>(() => {});
      if (pathname === "/events") {
        return new Response(
          new ReadableStream({
            start: (to) => to.enqueue(new TextEncoder().encode("data: 1\n\n")),
            cancel: () => void (hungUp = true),
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return Response.json({ ok: true });
    },
  });
  at = `http://127.0.0.1:${server.port}`;
});
afterAll(() => void server.stop(true));

it("sends any body whole, and headers as they are", async () => {
  const body = new Uint8Array(3_000_000).map((_, i) => (i * 7) % 256);
  const res = await curlFetch(`${at}/v1/upload`, { method: "PUT", body, headers: { authorization: 'Bearer a"b\\c', "x-more": "1" } });
  expect(await res.json()).toEqual({ ok: true });
  const got = seen.at(-1)!;
  expect(got.method).toBe("PUT");
  expect(got.headers.get("authorization")).toBe('Bearer a"b\\c');
  expect(got.headers.has("content-type")).toBe(false);
  const mark = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  expect(mark(got.body)).toBe(mark(body));
});

it("brings back bytes, headers and statuses, and follows nothing", async () => {
  const bytes = await curlFetch(`${at}/bytes`);
  expect([bytes.headers.get("content-type"), bytes.headers.get("etag")]).toEqual(["image/x", '"1"']);
  expect([...new Uint8Array(await bytes.arrayBuffer())]).toEqual([0, 255, 10, 13, 10, 13, 128]);
  const away = await curlFetch(`${at}/away`);
  expect([away.status, away.headers.get("location")]).toEqual([302, "http://127.0.0.1:1/"]);
  expect((await curlFetch(`${at}/empty`)).status).toBe(204);
  expect((await curlFetch(`${at}/x`, { method: "HEAD" })).status).toBe(200);
  expect(seen.at(-1)!.method).toBe("HEAD");
});

it("takes nothing from the person's own curl settings, so a key never follows a redirect", async () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  writeFileSync(join(home, ".curlrc"), "location\nlocation-trusted\n");
  const reached: Array<string | null> = [];
  const elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (reached.push(req.headers.get("authorization")), new Response("here")) });
  const first = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${elsewhere.port}/` } }) });
  const before = { HOME: process.env.HOME, CURL_HOME: process.env.CURL_HOME };
  Object.assign(process.env, { HOME: home, CURL_HOME: home });
  try {
    const res = await curlFetch(`http://127.0.0.1:${first.port}/`, { headers: { authorization: "Bearer key-a" } });
    expect([res.status, reached]).toEqual([302, []]);
  } finally {
    for (const [name, value] of Object.entries(before)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    rmSync(home, { recursive: true });
    void first.stop(true);
    void elsewhere.stop(true);
  }
});

it("hands on an endless answer as it comes, and hangs up when it is left", async () => {
  const over = new AbortController();
  const res = await curlFetch(`${at}/events`, { signal: over.signal });
  const reader = res.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
  const next = reader.read();
  over.abort(new Error("left"));
  await expect(next).rejects.toThrow("left");
  await Bun.sleep(100);
  expect(hungUp).toBe(true);
});

it("fails when nobody answers, and when it takes too long", async () => {
  await expect(curlFetch("http://127.0.0.1:1/")).rejects.toThrow("curl fallback failed");
  await expect(curlFetch(`${at}/never`, { signal: AbortSignal.timeout(50) })).rejects.toThrow();
});
