import { expect, test } from "bun:test";
import { createConnection } from "../src/connection/index.js";
import { lan, madeUpTime, memoryKeys, memoryStore, network, server, settle, type Answer } from "./made-up-network.js";

/** The list as a person sees it, from the kit's own search on a made-up network: what a server says decides nothing. */

const at = (host: string) => `http://${host}:4400`;
const ATTIC = at("attic.local");
const NUMBER = at("192.168.1.42");

function setUp(o: { last?: string; keys?: Record<string, string>; hints?: string[] } = {}) {
  const net = network();
  const time = madeUpTime();
  const { keys } = memoryKeys(o.keys);
  const numbers = new Map<string, string>();
  const put = (host: string, number: string, answer: Answer) => {
    net.at.set(at(host), answer);
    numbers.set(host, number);
  };
  const connection = createConnection({
    defaultPort: 4400,
    store: memoryStore(o.last ? { server: { id: o.last, name: "" } } : null),
    keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: lan(net, o.hints ?? [], numbers).search,
    fetch: net.fetch,
    time,
  });
  const rows = () => connection.view().found.map((f) => [f.name, f.address]);
  return { net, time, connection, put, rows };
}

test("a number is left out while a name on the list leads there, and two names are two rows", async () => {
  const t = setUp({ hints: [NUMBER, ATTIC, at("attic.lan"), at("192.168.1.66")] });
  for (const host of ["192.168.1.42", "attic.local", "attic.lan"]) t.put(host, "192.168.1.42", server(["key-a"], { name: "Attic" }));
  t.put("192.168.1.66", "192.168.1.66", server([], { name: "Attic" })); // It says what it wants, and is where it is.
  const seen = new Set<string>();
  t.connection.watch((v) => v.found.forEach((f) => seen.add(f.id)));
  await t.connection.start();
  await t.time.pass(60_000);
  expect(t.rows().map(([, address]) => address).sort()).toEqual(["192.168.1.66", "attic.lan", "attic.local"]);
  // Nor was it there for a moment, to go away under somebody's pointer.
  expect(seen.has(NUMBER)).toBe(false);
});

test("this Mac's own server is on the list once, by its name, and as localhost without one", async () => {
  const t = setUp({ hints: [at("desk.local")] });
  t.put("localhost", "127.0.0.1", server([], { name: "" }));
  t.put("desk.local", "192.168.1.7", server([], { name: "" })); // One of this Mac's own numbers.
  await t.connection.start();
  await settle();
  expect(t.rows()).toEqual([["desk", "desk.local"]]);
  const alone = setUp();
  alone.put("localhost", "127.0.0.1", server([], { name: "" }));
  await alone.connection.start();
  await settle();
  expect(alone.rows()).toEqual([["This Mac", "localhost"]]);
});

test("a number that was used last, or that has a key, is on the list beside the name", async () => {
  for (const o of [{ last: NUMBER }, { keys: { [NUMBER]: "key-a" } }]) {
    const t = setUp({ ...o, hints: [NUMBER, ATTIC] });
    for (const host of ["192.168.1.42", "attic.local"]) t.put(host, "192.168.1.42", server(["key-a"], { name: "Attic" }));
    await t.connection.start();
    await t.connection.act({ do: "choose" });
    await settle();
    expect(t.rows().sort()).toEqual([
      ["Attic", "192.168.1.42"],
      ["Attic", "attic.local"],
    ]);
    await t.connection.act({ do: "connect", server: ATTIC });
    expect(t.connection.view()).toMatchObject({ at: "key", server: { id: ATTIC } });
    expect(t.net.sentTo("key-a").filter((id) => id !== NUMBER)).toEqual([]);
  }
});

test("a number is on the list once the name that led there no longer answers, and then stays where it is", async () => {
  const t = setUp({ hints: [NUMBER, ATTIC, at("basil.lan")] });
  for (const host of ["192.168.1.42", "attic.local"]) t.put(host, "192.168.1.42", server(["key-a"], { name: "Attic" }));
  t.put("basil.lan", "192.168.1.66", server([], { name: "Basil" }));
  await t.connection.start();
  await settle();
  const before = t.rows();
  expect(before).toHaveLength(2);
  t.net.at.delete(ATTIC);
  await t.time.pass(60_000);
  expect(t.rows()).toEqual([...before, ["Attic", "192.168.1.42"]]);
  t.put("attic.local", "192.168.1.42", server(["key-a"], { name: "Attic" }));
  await t.time.pass(60_000);
  expect(t.rows()).toEqual([...before, ["Attic", "192.168.1.42"]]);
  // Drawn anew, it is the name again.
  t.net.at.set(at("basil.lan"), server([], { name: "Basil" }));
  await t.connection.act({ do: "connect", server: at("basil.lan") });
  await t.connection.act({ do: "choose" });
  await settle();
  expect(t.rows()).toEqual(before);
});

test("a name that isn't listed, because it is outside the network, hides no number", async () => {
  const t = setUp({ hints: [NUMBER, at("notes.example.com")] });
  for (const host of ["192.168.1.42", "notes.example.com"]) t.put(host, "192.168.1.42", server([], { name: "Notes" }));
  await t.connection.start();
  await settle();
  expect(t.rows()).toEqual([["Notes", "192.168.1.42"]]);
});

test("a row shows where a key would go", async () => {
  const t = setUp();
  await t.connection.start();
  const shown: Record<string, string> = {
    "attic.local": "attic.local",
    "attic.local:5000": "attic.local:5000",
    "http://attic.local": "attic.local:80",
    "https://attic.local": "https://attic.local",
    "https://attic.local:4400": "https://attic.local:4400",
    "notes.example.com": "https://notes.example.com",
    localhost: "localhost",
    "127.0.0.1:5000": "127.0.0.1:5000",
  };
  for (const [address, place] of Object.entries(shown)) {
    await t.connection.act({ do: "address", address });
    expect([address, t.connection.view().server!.address]).toEqual([address, place]);
  }
});
