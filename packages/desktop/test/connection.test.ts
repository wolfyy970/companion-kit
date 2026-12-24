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
  const connection = createConnection({
    defaultPort: 4400,
    store,
    keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: async () => ({ servers: [], failed: false }),
    fetch: net.fetch,
    time,
    ...more,
  });
  return { net, time, store, keys: map, connection, see: () => connection.view() };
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
