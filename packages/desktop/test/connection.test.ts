import { expect, test } from "bun:test";
import { createConnection, type ConnectionOptions, type LastServer } from "../src/connection/index.js";
import { gate, json, madeUpTime, memoryKeys, memoryStore, network, server, settle } from "./made-up-network.js";

const A = "http://studio.local:4400";
const B = "http://basil.lan:4400";
const last = (id = A): LastServer => ({ server: { id, name: "Studio" }, at: "2026-12-24T09:41:00.000Z" });

function setUp(o: { last?: LastServer | null; keys?: Record<string, string> } & Partial<Omit<ConnectionOptions, "keys">> = {}) {
  const net = network();
  const time = madeUpTime();
  const store = memoryStore(o.last ?? null);
  const { map, keys } = memoryKeys(o.keys);
  const { last: _, keys: __, ...more } = o;
  const options: ConnectionOptions = {
    defaultPort: 4400,
    store,
    keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: async () => ({ servers: [], failed: false }),
    fetch: net.fetch,
    time,
    ...more,
  };
  const connection = createConnection(options);
  return { net, time, store, keys: map, options, connection, see: () => connection.view() };
}

test("the server used last opens at once, with its key, and without a search", async () => {
  let searches = 0;
  const t = setUp({ last: last(), keys: { [A]: "key-a" }, search: async () => (searches++, { servers: [], failed: false }) });
  t.net.at.set(A, server(["key-a"]));
  t.connection.start();
  expect(t.see()).toMatchObject({ at: "opening", trying: true, server: { id: A, name: "Studio", address: "studio.local" } });
  await settle();
  expect(t.see()).toMatchObject({ at: "in", trying: false, open: { server: { id: A } } });
  expect(searches).toBe(0);
  expect(await (await t.connection.fetch("/v1/notes")).json()).toEqual({ notes: ["from studio.local:4400"] });
});

test("a server that wants no key is not sent one", async () => {
  const t = setUp({ last: last(), keys: { [A]: "key-a" } });
  t.net.at.set(A, server());
  t.connection.start();
  await settle();
  expect(t.see().at).toBe("in");
  expect(t.net.sentTo("key-a")).toEqual([]);
});

test("when the last server is away it is said, and it opens by itself when it is back", async () => {
  const t = setUp({ last: last(), keys: { [A]: "key-a" } });
  t.connection.start();
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", server: { name: "Studio" }, answeredAt: "2026-12-24T09:41:00.000Z", open: null });
  t.net.at.set(A, server(["key-a"]));
  await t.time.pass(20_000);
  expect(t.see().at).toBe("in");
});

test("it doesn't open by itself once the person went on to choose", async () => {
  const t = setUp({ last: last(), keys: { [A]: "key-a" } });
  t.connection.start();
  await settle();
  await t.connection.act({ do: "choose" });
  t.net.at.set(A, server(["key-a"]));
  await t.time.pass(60_000);
  expect(t.see()).toMatchObject({ at: "choosing", back: true, open: null });
  await t.connection.act({ do: "back" });
  expect(t.see().at).toBe("in");
});

test("a key goes only to the server it was entered for, and is kept once it worked", async () => {
  const t = setUp();
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  t.connection.start();
  await t.connection.act({ do: "address", address: A });
  expect(t.see()).toMatchObject({ at: "key", server: { id: A }, problem: null });
  await t.connection.act({ do: "key", server: A, key: " key-a " });
  expect(t.see().at).toBe("in");
  expect(t.keys.get(A)).toBe("key-a");
  expect(t.store.last?.server?.id).toBe(A);
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: B });
  expect(t.see()).toMatchObject({ at: "key", server: { id: B }, open: { server: { id: A } } });
  expect(t.net.sentTo("key-a")).toEqual([A]);
  // Nothing is saved before it has worked, and what was open still is.
  expect(t.store.last?.server?.id).toBe(A);
  await t.connection.act({ do: "back" });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
});

test("wrong key, too little access and no answer are three things, and none is tried again by itself", async () => {
  const t = setUp();
  t.net.at.set(A, server(["key-a"], { readers: ["reader"] }));
  t.connection.start();
  await t.connection.act({ do: "address", address: B });
  expect(t.see()).toMatchObject({ at: "choosing", problem: "no-answer", server: { id: B } });
  await t.connection.act({ do: "address", address: A });
  await t.connection.act({ do: "key", server: A, key: "nonsense" });
  expect(t.see()).toMatchObject({ at: "key", problem: "wrong-key" });
  await t.connection.act({ do: "key", server: A, key: "reader" });
  expect(t.see()).toMatchObject({ at: "key", problem: "too-little" });
  const asked = t.net.asked.length;
  await t.time.pass(600_000);
  expect(t.net.asked.length).toBe(asked);
  expect(t.keys.size).toBe(0);
  expect(t.store.last).toBeNull();
});

test("an answer from the server before is ignored when it comes late", async () => {
  const t = setUp();
  const slow = gate();
  t.net.at.set(A, async (req, key) => (await slow.shut, server()(req, key)));
  t.net.at.set(B, server());
  t.connection.start();
  const first = t.connection.act({ do: "address", address: A });
  await settle();
  await t.connection.act({ do: "address", address: B });
  slow.open();
  await first;
  await settle();
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: B } } });
  expect(t.store.last?.server?.id).toBe(B);
});

async function openedOnA(o: Parameters<typeof setUp>[0] = {}) {
  const t = setUp({ last: last(), keys: { [A]: "key-a" }, ...o });
  t.net.at.set(A, server(["key-a"]));
  t.connection.start();
  await settle();
  expect(t.see().at).toBe("in");
  return t;
}

test("a request that gets no answer has the server looked at, and what was shown stays while it is away", async () => {
  const t = await openedOnA();
  const { open } = t.see();
  await t.time.pass(60_000);
  await t.connection.fetch("/v1/notes");
  t.net.at.delete(A);
  await t.time.pass(120_000);
  await expect(t.connection.fetch("/v1/notes")).rejects.toThrow();
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", open, answeredAt: "2026-12-24T09:42:00.000Z" });
  t.net.at.set(A, server(["key-a"]));
  await t.time.pass(20_000);
  // The same turn: the app goes on with what it had.
  expect(t.see()).toMatchObject({ at: "in", open });
});

test("one request that fails doesn't close a server that answers", async () => {
  const t = await openedOnA();
  const good = server(["key-a"]);
  t.net.at.set(A, (req, key) => (new URL(req.url).pathname === "/v1/broken" ? Promise.reject(new Error("reset")) : good(req, key)));
  const { open } = t.see();
  await expect(t.connection.fetch("/v1/broken")).rejects.toThrow();
  await settle();
  expect(t.see()).toMatchObject({ at: "in", open, trying: false });
});

test("a key that was taken back hides what was shown at once, is forgotten, and is not tried again", async () => {
  const t = await openedOnA();
  t.net.at.set(A, server(["another"]));
  const answer = await t.connection.fetch("/v1/notes");
  expect(answer.status).toBe(401);
  expect(t.see()).toMatchObject({ at: "key", problem: "taken-back", open: null, server: { id: A } });
  await settle();
  expect(t.keys.has(A)).toBe(false);
  const asked = t.net.sentTo("key-a").length && t.net.asked.length;
  await t.time.pass(600_000);
  expect(t.net.asked.length).toBe(asked);
  await expect(t.connection.fetch("/v1/notes")).rejects.toThrow();
});

test("a key that was replaced where it is kept is used, and the refused one isn't tried again", async () => {
  const t = await openedOnA();
  t.net.at.set(A, server(["newer"]));
  t.keys.set(A, "newer");
  await t.connection.fetch("/v1/notes");
  await settle();
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  expect(t.keys.get(A)).toBe("newer");
});

test("a key refused in the background doesn't take away what the person is choosing", async () => {
  const t = await openedOnA();
  t.net.at.set(B, server(["key-b"]));
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: B });
  t.net.at.set(A, server(["another"]));
  await t.connection.fetch("/v1/notes");
  await settle();
  expect(t.see()).toMatchObject({ at: "key", server: { id: B }, problem: null, open: null });
  // And the key now typed is B's alone.
  await t.connection.act({ do: "key", server: A, key: "key-b" });
  expect(t.net.sentTo("key-b")).toEqual([]);
  await t.connection.act({ do: "key", server: B, key: "key-b" });
  expect(t.net.sentTo("key-b")).toEqual([B]);
});

test("an answer from the server before never reaches the app, not even one that was half read", async () => {
  const t = await openedOnA();
  const slow = gate();
  const good = server(["key-a"]);
  t.net.at.set(A, async (req, key) => (new URL(req.url).pathname === "/v1/slow" ? (await slow.shut, json("A's")) : good(req, key)));
  t.net.at.set(B, server());
  const late = t.connection.fetch("/v1/slow").then(
    () => "arrived",
    () => "dropped",
  );
  const half = await t.connection.fetch("/v1/notes");
  await t.connection.act({ do: "address", address: B });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: B } } });
  slow.open();
  expect(await late).toBe("dropped");
  await expect(half.json()).rejects.toThrow();
  await settle();
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: B } } });
});

test("a redirect is not followed, with a key or without", async () => {
  const t = await openedOnA();
  const elsewhere = () => new Response(null, { status: 302, headers: { location: `${B}/v1/notes` } });
  t.net.at.set(B, server());
  t.net.at.set(A, elsewhere);
  expect((await t.connection.fetch("/v1/notes")).status).toBe(302);
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: A });
  expect(t.see()).toMatchObject({ at: "choosing", problem: "not-it" });
  expect(t.net.asked.some((a) => a.origin === B)).toBe(false);
});

test("a path can't lead to another server", async () => {
  const t = await openedOnA();
  for (const path of ["@basil.lan:4400/", ".evil.example/", "http://basil.lan:4400/", ""]) await expect(t.connection.fetch(path)).rejects.toThrow();
  await t.connection.fetch("//basil.lan:4400/v1/notes");
  expect(t.net.sentTo("key-a")).toEqual([A]);
});

test("a server that fails doesn't replace the one that works", async () => {
  const t = await openedOnA();
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: B });
  expect(t.see()).toMatchObject({ at: "choosing", problem: "no-answer", open: { server: { id: A } }, back: true });
  expect(t.store.last?.server?.id).toBe(A);
  expect((await t.connection.fetch("/v1/notes")).ok).toBe(true);
});

test("a Keychain that can't be read or written says so, and no key is taken for missing", async () => {
  let locked = true;
  const kept = new Map([[A, "key-a"]]);
  const t = setUp({ last: last() });
  const keys = {
    get: async (id: string) => {
      if (locked) throw new Error("locked");
      return kept.get(id) ?? null;
    },
    set: async () => false,
    delete: async (id: string) => void kept.delete(id),
  };
  const c = createConnection({ ...t.options, keys });
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  c.start();
  await settle();
  expect(c.view()).toMatchObject({ at: "away", problem: "keychain" });
  locked = false;
  await c.act({ do: "again" });
  expect(c.view().at).toBe("in");
  await c.act({ do: "address", address: B });
  await c.act({ do: "key", server: B, key: "key-b" });
  expect(c.view()).toMatchObject({ at: "key", problem: "not-kept", open: { server: { id: A } } });
  await c.close();
});

test("signing out forgets the key and the server, and stays signed out", async () => {
  const t = await openedOnA();
  await t.connection.act({ do: "sign-out" });
  expect(t.see()).toMatchObject({ at: "choosing", open: null, back: false });
  expect(t.keys.size).toBe(0);
  expect(t.store.last).toBeNull();
});

test("quitting while it connects leaves nothing running and saves nothing that hadn't worked", async () => {
  const slow = gate();
  const seen: string[] = [];
  const t = setUp({ onChange: (v) => seen.push(v.at) });
  t.net.at.set(A, async (req, key) => (await slow.shut, server()(req, key)));
  t.connection.start();
  const trying = t.connection.act({ do: "address", address: A });
  await settle();
  await t.connection.close();
  const said = seen.length;
  slow.open();
  await trying;
  await settle();
  expect(seen.length).toBe(said);
  expect(t.time.waiting()).toBe(0);
  expect(t.store.last).toBeNull();
});
