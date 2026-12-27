import { expect, test } from "bun:test";
import { createConnection } from "../src/connection/index.js";
import { gate, lan, madeUpMac, madeUpTime, memoryKeys, memoryStore, network, server, settle, type Answer } from "./made-up-network.js";

/** The list as a person sees it, from the kit's own search on a made-up network: what a server says decides nothing. */

const at = (host: string) => `http://${host}:4400`;
const ATTIC = at("attic.local");
const NUMBER = at("192.168.1.42");

function setUp(o: { last?: string; keys?: Record<string, string>; locked?: boolean; hints?: string[]; blocked?: () => Promise<boolean> } = {}) {
  const net = network();
  const time = madeUpTime();
  const { keys } = memoryKeys(o.keys);
  if (o.locked) keys.get = async () => Promise.reject(new Error("The Keychain is locked"));
  const numbers = new Map<string, string>();
  const put = (host: string, number: string, answer: Answer) => {
    net.at.set(at(host), answer);
    numbers.set(host, number);
  };
  const connection = createConnection({
    defaultPort: 4400,
    localNetwork: madeUpMac(),
    store: memoryStore(o.last ? { server: { id: o.last, name: "" } } : null),
    keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: lan(net, o.hints ?? [], numbers, o).search,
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

test("a server at this computer's own address is on the list once, by its name, and as localhost without one", async () => {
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
  expect(alone.rows()).toEqual([["localhost", "localhost"]]); // Not "This Mac": it may be a tunnel.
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

const BASIL = at("basil.lan");
const TUNNEL = "http://127.0.0.1:4400";
const addresses = (t: ReturnType<typeof setUp>) => t.rows().map(([, address]) => address);

/** The same server at its own address and at the end of a tunnel here. Nothing but its id shows that. */
function tunnelled(o: Parameters<typeof setUp>[0] & { ids?: [string?, string?] } = {}) {
  const t = setUp({ hints: [TUNNEL, BASIL], ...o });
  const [named, here] = o.ids ?? ["server_1", "server_1"];
  t.put("basil.lan", "192.168.1.66", server(["key-b"], { name: "Basil", ...(named ? { serverId: named } : {}) }));
  t.put("127.0.0.1", "127.0.0.1", server(["key-b"], { name: "Basil", ...(here ? { serverId: here } : {}) }));
  return t;
}

test("a server the person has a key for is on the list once, though a tunnel leads to it too", async () => {
  const t = tunnelled({ keys: { [BASIL]: "key-b" } });
  const seen = new Set<string>();
  t.connection.watch((v) => v.found.forEach((f) => seen.add(f.id)));
  await t.connection.start();
  await t.time.pass(30_000);
  expect(t.rows()).toEqual([["Basil", "basil.lan"]]);
  expect(seen.has(TUNNEL)).toBe(false);
  // The tunnel is there when it is the only way.
  t.net.at.delete(BASIL);
  await t.time.pass(60_000);
  expect(addresses(t)).toEqual(["basil.lan", "127.0.0.1"]);
});

test("while the person knows neither they are two rows, whatever id they give", async () => {
  for (const ids of [["server_1", "server_1"], [], ["server_1"], [undefined, "server_1"], ["server_1", "server_2"], ["", ""]] as Array<[string?, string?]>) {
    const t = tunnelled({ ids });
    await t.connection.start();
    await settle();
    expect(addresses(t).sort()).toEqual(["127.0.0.1", "basil.lan"]);
  }
});

test("the address that was used last is the one that stays, and its key goes nowhere else", async () => {
  for (const [last, place] of [
    [TUNNEL, "127.0.0.1"],
    [BASIL, "basil.lan"],
  ] as const) {
    const t = tunnelled({ last, keys: { [last]: "key-b" } });
    const seen = new Set<string>();
    t.connection.watch((v) => v.found.forEach((f) => seen.add(f.id)));
    await t.connection.start();
    expect(t.connection.view().at).toBe("in");
    await t.connection.act({ do: "choose" });
    await t.time.pass(30_000);
    expect(addresses(t)).toEqual([place]);
    expect([...seen]).toEqual([last]);
    // It isn't there any more: then the other is, and wants a key of its own.
    t.net.at.delete(last);
    const other = last === TUNNEL ? BASIL : TUNNEL;
    await t.time.pass(60_000);
    expect(addresses(t)).toHaveLength(2);
    await t.connection.act({ do: "connect", server: other });
    expect(t.connection.view()).toMatchObject({ at: "key", server: { id: other } });
    expect(t.net.sentTo("key-b")).toEqual([last]);
  }
});

test("the address used last may answer after the other, and is still the only row", async () => {
  const t = tunnelled({ last: TUNNEL, keys: { [TUNNEL]: "key-b" } });
  const seen = new Set<string>();
  t.connection.watch((v) => v.found.forEach((f) => seen.add(f.id)));
  await t.connection.start();
  const slow = gate();
  const good = t.net.at.get(TUNNEL)!;
  t.net.at.set(TUNNEL, async (req, key) => (await slow.shut, good(req, key)));
  await t.connection.act({ do: "choose" });
  await settle();
  expect(t.rows()).toEqual([]);
  slow.open();
  await t.time.pass(30_000);
  expect([...seen]).toEqual([TUNNEL]);
});

test("a key that is kept for the tunnel alone keeps it on the list", async () => {
  const t = tunnelled({ keys: { [TUNNEL]: "key-b" } });
  await t.connection.start();
  await settle();
  expect(addresses(t).sort()).toEqual(["127.0.0.1", "basil.lan"]);
  const both = tunnelled({ keys: { [TUNNEL]: "key-b", [BASIL]: "key-b" } });
  await both.connection.start();
  await settle();
  expect(addresses(both)).toEqual(["basil.lan"]);
});

test("a server that says another's id hides no name, and gets no key", async () => {
  const t = setUp({ hints: [BASIL, at("evil.lan")], keys: { [BASIL]: "key-b" } });
  t.put("basil.lan", "192.168.1.66", server(["key-b"], { name: "Basil", serverId: "server_1" }));
  t.put("evil.lan", "192.168.1.99", server(["key-b"], { name: "Basil", serverId: "server_1" }));
  await t.connection.start();
  await settle();
  expect(addresses(t).sort()).toEqual(["basil.lan", "evil.lan"]);
  await t.connection.act({ do: "connect", server: BASIL });
  await t.connection.act({ do: "choose" });
  await t.time.pass(30_000);
  expect(addresses(t)).toEqual(["basil.lan"]); // Now the person knows that one.
  expect(t.net.sentTo("key-b")).toEqual([BASIL]);
});

test("a server that says another's id and name can't hide it, though that has only a number or a tunnel", async () => {
  const EVIL = at("evil.local");
  for (const host of ["192.168.1.42", "localhost", "127.0.0.1"]) {
    for (const o of [{}, { locked: true }]) {
      const real = at(host);
      const t = setUp({ ...o, hints: [real, EVIL] });
      t.put(host, host === "localhost" ? "127.0.0.1" : host, server(["key-b"], { name: "Basil", serverId: "server_1" }));
      t.put("evil.local", "192.168.1.99", server(["key-b"], { name: "Basil", serverId: "server_1" }));
      await t.connection.start();
      await t.time.pass(30_000);
      const both = [host, "evil.local"].sort();
      expect(addresses(t).sort()).toEqual(both);
      expect(t.rows().map(([name]) => name)).toEqual(["Basil", "Basil"]);
      // Nor when the list is drawn anew.
      await t.connection.act({ do: "address", address: "nobody.local" });
      await t.connection.act({ do: "choose" });
      await t.time.pass(30_000);
      expect(addresses(t).sort()).toEqual(both);
    }
  }
});

test("nothing takes the one the person knows off the list, and its key goes nowhere else", async () => {
  const EVIL = at("evil.local");
  for (const [last, there] of [
    [NUMBER, ["192.168.1.42"]], // It stands for whoever says its id.
    [undefined, ["192.168.1.42", "evil.local"]],
  ] as const) {
    const t = setUp({ ...(last ? { last } : {}), keys: { [NUMBER]: "key-b" }, hints: [NUMBER, EVIL] });
    t.put("192.168.1.42", "192.168.1.42", server(["key-b"], { name: "Basil", serverId: "server_1" }));
    t.put("evil.local", "192.168.1.99", server(["key-b"], { name: "Basil", serverId: "server_1" }));
    await t.connection.start();
    await t.connection.act({ do: "choose" });
    await t.time.pass(30_000);
    expect(addresses(t).sort()).toEqual([...there]);
    expect(t.net.sentTo("key-b").filter((id) => id !== NUMBER)).toEqual([]);
  }
});

test("Allow during the first prompt finds the server without ever saying the network was blocked", async () => {
  let asking = true;
  const t = setUp({ hints: [ATTIC], blocked: async () => asking });
  const seen = new Set<string>();
  t.connection.watch((v) => seen.add(v.search));
  await t.connection.start();
  await t.time.pass(5200);
  expect([...seen]).toEqual(["looking"]);
  asking = false;
  t.net.at.set(ATTIC, server([], { name: "Attic" }));
  await t.time.pass(500);
  expect(t.connection.view()).toMatchObject({ search: "done", found: [{ name: "Attic" }] });
  expect([...seen]).toEqual(["looking", "done"]);
});

test("a sustained refusal is shown once, and allowing later starts a fresh search even with a slow hint", async () => {
  let blocked = true;
  const slow = gate();
  const t = setUp({ hints: [ATTIC], blocked: async () => blocked });
  t.net.at.set(ATTIC, async (req, key) => (await slow.shut, server()(req, key)));
  const seen: string[] = [];
  t.connection.watch(({ search }) => {
    if (seen.at(-1) !== search) seen.push(search);
  });
  await t.connection.start();
  await t.time.pass(9900);
  expect(seen).toEqual(["looking"]);
  await t.time.pass(300);
  expect(seen).toEqual(["looking", "blocked"]);
  expect(t.net.asked.filter((q) => q.origin === ATTIC)).toHaveLength(1);
  blocked = false;
  t.net.at.set(ATTIC, server([], { name: "Attic" }));
  await t.time.pass(1000);
  expect(t.connection.view()).toMatchObject({ search: "done", found: [{ name: "Attic" }] });
  slow.open(); // An answer from before Allow must not change the row or bring back the notice.
  await settle();
  expect(t.rows()).toEqual([["Attic", "attic.local"]]);
  expect(seen).toEqual(["looking", "blocked", "looking", "done"]);
  await t.connection.close();
  expect(t.time.waiting()).toBe(0);
});

test("leaving the list cancels the permission check, including an answer still on the way", async () => {
  const slow = gate();
  let probes = 0;
  const t = setUp({ blocked: async () => ++probes === 1 || (await slow.shut, false) });
  t.net.at.set(ATTIC, server());
  await t.connection.start();
  await t.time.pass(500);
  expect(probes).toBe(2);
  await t.connection.act({ do: "address", address: ATTIC });
  slow.open();
  await t.time.pass(5000);
  expect(t.connection.view().at).toBe("in");
  expect(probes).toBe(2);
  await t.connection.close();
  expect(t.time.waiting()).toBe(0);
});

test("macOS not allowing the network is said for as long as it is so, and takes nothing off the list", async () => {
  let blocked = true;
  const t = setUp({ hints: [ATTIC], blocked: async () => blocked });
  t.put("attic.local", "192.168.1.42", server([], { name: "Attic" }));
  await t.connection.start();
  await settle();
  expect(t.connection.view()).toMatchObject({ search: "looking", found: [{ name: "Attic" }] });
  await t.time.pass(11_000);
  expect(t.connection.view()).toMatchObject({ search: "blocked", found: [{ name: "Attic" }] });
  t.net.at.delete(ATTIC);
  await t.time.pass(60_000);
  expect(t.connection.view().search).toBe("blocked");
  expect(t.connection.view().found[0]!.quiet).toBeUndefined(); // Nobody could look.
  blocked = false;
  await t.time.pass(1000);
  expect(t.connection.view().search).toBe("done");
  await t.time.pass(60_000);
  expect(t.connection.view()).toMatchObject({ search: "done", found: [{ quiet: true }] });
});
