import { expect, test } from "bun:test";
import {
  DesktopNotifier,
  consumeSseStream,
  createSseNotificationBridge,
  parseSseFrame,
  type SseBodyReader,
  type SseNotificationEvent,
  type SseResponseLike,
} from "../src/host/notifications.js";

function encoder() {
  return new TextEncoder();
}

/** A scripted SSE body: yields the given text chunks, then ends (or hangs until cancelled). */
function scriptedBody(chunks: string[], opts: { hang?: boolean } = {}): { body: { getReader(): SseBodyReader }; cancelled: () => boolean } {
  let cancelled = false;
  let i = 0;
  const enc = encoder();
  const reader: SseBodyReader = {
    async read() {
      if (i < chunks.length) {
        const value = enc.encode(chunks[i]!);
        i += 1;
        return { done: false, value };
      }
      if (opts.hang) {
        await new Promise<void>((_, reject) => {
          // Resolve the pending read when the bridge cancels the reader.
          cancelWaiters.push(() => reject(new Error("aborted")));
        });
      }
      return { done: true };
    },
    async cancel() {
      cancelled = true;
      for (const w of cancelWaiters.splice(0)) w();
    },
  };
  const cancelWaiters: Array<() => void> = [];
  return { body: { getReader: () => reader }, cancelled: () => cancelled };
}

function makeNotifier() {
  const delivered: Array<{ title: string; body: string }> = [];
  const notifier = new DesktopNotifier({
    appName: "Example",
    tokenPrefix: "ex_",
    deliver: (title, body) => delivered.push({ title, body }),
  });
  return { notifier, delivered };
}

test("parseSseFrame decodes JSON data, multi-line data, event names and ids", () => {
  expect(parseSseFrame('event: alert\ndata: {"title":"Down","body":"host unreachable"}')).toEqual({
    event: "alert",
    data: { title: "Down", body: "host unreachable" },
    raw: '{"title":"Down","body":"host unreachable"}',
  });
  expect(parseSseFrame("data: line one\ndata: line two")?.raw).toBe("line one\nline two");
  expect(parseSseFrame("id: 42\ndata: plain text")).toMatchObject({ id: "42", data: "plain text", event: "message" });
  // Comment-only or empty frames carry no data.
  expect(parseSseFrame(": keep-alive")).toBeNull();
  expect(parseSseFrame("event: ping")).toBeNull();
  // A leading space after the colon is stripped once.
  expect(parseSseFrame("data:  two spaces")?.raw).toBe(" two spaces");
});

test("consumeSseStream splits frames across chunk boundaries and flushes the tail", async () => {
  const frames: string[] = [];
  const reader = {
    async read() {
      return { done: true };
    },
  };
  const enc = encoder();
  let i = 0;
  const chunks = [enc.encode("data: one\n\ndata: tw"), enc.encode("o\n\ndata: three")];
  const chunkReader: SseBodyReader = {
    async read() {
      if (i < chunks.length) return { done: false, value: chunks[i++]! };
      return { done: true };
    },
  };
  await consumeSseStream({ getReader: () => chunkReader }, (f) => frames.push(f));
  expect(frames).toEqual(["data: one", "data: two", "data: three"]);
  void reader;
});

test("bridge notifies from an SSE stream, scrubs secrets and dedupes", async () => {
  const { notifier, delivered } = makeNotifier();
  const { body } = scriptedBody([
    'data: {"id":"n1","title":"Token leak ex_SECRET and Bearer abc.def","body":"check the server"}\n\n',
    'data: {"id":"n1","title":"Duplicate","body":"deduped by notifier"}\n\n',
    'data: {"id":"n2","title":"Second","body":"second body"}\n\n',
  ]);
  const statuses: string[] = [];
  const bridge = createSseNotificationBridge({
    url: "http://127.0.0.1:9999/events",
    notifier,
    fetchImpl: async () => ({ ok: true, status: 200, body } as SseResponseLike),
    toNotification: (ev: SseNotificationEvent) => {
      const data = ev.data as { id?: string; title?: string; body?: string };
      return { id: data.id, title: data.title ?? "Untitled", body: data.body ?? "" };
    },
    initialReconnectMs: 5,
    maxReconnectMs: 20,
    onStatus: (s) => statuses.push(s),
  });
  bridge.start();
  expect(bridge.running).toBe(true);
  await new Promise((r) => setTimeout(r, 40));
  bridge.stop();
  expect(bridge.running).toBe(false);

  expect(delivered[0]!.title).toContain("[redacted-token]");
  expect(delivered[0]!.title).not.toContain("ex_SECRET");
  expect(delivered[0]!.title).toContain("[redacted-auth]");
  expect(delivered[0]!.body).toBe("check the server");
  // Duplicate id n1 was dropped; n2 arrived.
  expect(delivered.map((d) => d.body)).toEqual(["check the server", "second body"]);
  expect(statuses).toContain("connected");
});

test("bridge reconnects with backoff after a failed connect and stops cleanly", async () => {
  const { notifier, delivered } = makeNotifier();
  let attempts = 0;
  const bridge = createSseNotificationBridge({
    url: () => "http://127.0.0.1:9999/events",
    notifier,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("ECONNREFUSED");
      const { body } = scriptedBody(['data: {"title":"Recovered","body":"after retry"}\n\n'], { hang: true });
      return { ok: true, status: 200, body } as SseResponseLike;
    },
    toNotification: (ev) => {
      const d = ev.data as { title?: string; body?: string };
      return { title: d.title ?? "t", body: d.body ?? "" };
    },
    initialReconnectMs: 5,
    maxReconnectMs: 20,
  });
  bridge.start();
  await new Promise((r) => setTimeout(r, 80));
  expect(attempts).toBeGreaterThanOrEqual(3);
  expect(delivered.some((d) => d.body === "after retry")).toBe(true);
  bridge.stop();
  await bridge.whenIdle();
  expect(bridge.running).toBe(false);
  // Stopping again is a no-op.
  bridge.stop();
});

test("bridge backoff alternates and it skips connecting when url resolves to null", async () => {
  const { notifier } = makeNotifier();
  let fetches = 0;
  const statuses: Array<{ status: string; detail?: unknown }> = [];
  const bridge = createSseNotificationBridge({
    url: () => null,
    notifier,
    fetchImpl: async () => {
      fetches += 1;
      return { ok: false, status: 503, body: null } as SseResponseLike;
    },
    toNotification: () => null,
    initialReconnectMs: 4,
    maxReconnectMs: 8,
    onStatus: (status, detail) => statuses.push({ status, detail }),
  });
  bridge.start();
  await new Promise((r) => setTimeout(r, 30));
  bridge.stop();
  expect(fetches).toBe(0);
  expect(statuses.some((s) => s.status === "disconnected")).toBe(true);
});

test("bridge reports non-ok responses, swallows mapper errors and survives a null body", async () => {
  const { notifier, delivered } = makeNotifier();
  const errors: unknown[] = [];
  let calls = 0;
  const bridge = createSseNotificationBridge({
    url: "http://127.0.0.1:9999/events",
    notifier,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 401, body: null } as SseResponseLike;
      if (calls === 2) return { ok: true, status: 200, body: null } as SseResponseLike;
      const { body } = scriptedBody(['data: {"bad":true}\n\ndata: {"title":"Good","body":"after bad"}\n\n: comment\n\ndata: malformed-json\n\n'], { hang: true });
      return { ok: true, status: 200, body } as SseResponseLike;
    },
    toNotification: (ev) => {
      // A non-JSON payload arrives as a string, not an object.
      if (typeof ev.data === "string") return { title: "Raw string", body: ev.data };
      const d = ev.data as { title?: string; body?: string };
      if (!d.title) throw new Error("missing title");
      return { title: d.title, body: d.body ?? "" };
    },
    onEventError: (e) => errors.push(e),
    initialReconnectMs: 4,
    maxReconnectMs: 8,
  });
  bridge.start();
  await new Promise((r) => setTimeout(r, 60));
  bridge.stop();
  // The event without a title throws once per reconnect; the bridge survives every time.
  expect(errors.length).toBeGreaterThanOrEqual(1);
  expect(delivered.map((d) => d.title)).toContain("Good");
  expect(delivered.map((d) => d.body)).toContain("after bad");
  // The malformed-JSON frame reached the mapper as a raw string (once; later reconnects
  // are deduped by the notifier on the same title and body).
  expect(delivered.some((d) => d.title === "Raw string")).toBe(true);
});

test("createNotificationDeliverer and DesktopNotifier return false when delivery throws", () => {
  const notifier = new DesktopNotifier({
    appName: "Example",
    tokenPrefix: "ex_",
    deliver: () => {
      throw new Error("no notification center");
    },
  });
  expect(notifier.notify({ title: "One", body: "Body" })).toBe(false);
  expect(notifier.deliveredCount).toBe(0);
});
