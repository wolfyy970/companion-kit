import { expect, spyOn, test } from "bun:test";
import { createConnection, settingsStore, type ConnectionOptions } from "../src/connection/index.js";
import { createLanDiscovery } from "../src/discovery/index.js";
import * as settings from "../src/host/settings.js";
import { json, madeUpTime, memoryKeys, memoryStore, network, server, settle } from "./made-up-network.js";

const A = "http://attic.local:4400";
const B = "http://basil.local:4400";
const last = (id: string) => ({ server: { id, name: "" } });

function fixture() {
  const net = network();
  const time = madeUpTime();
  const store = memoryStore(undefined);
  const { map, keys } = memoryKeys();
  const options: ConnectionOptions = {
    defaultPort: 4400, store, keys, time, fetch: net.fetch,
    search: async () => ({ servers: [], failed: false }),
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
  };
  return { net, time, store, map, options };
}

for (const shared of ["record", "interfaces"]) {
  test(`distinct names and selections through shared ${shared} and separation`, async () => {
    const { net, time, options } = fixture();
    net.at.set(A, server(["a"], { name: "Attic" }));
    net.at.set(B, server(["b"], { name: "Basil" }));
    let together = true;
    const discovery = createLanDiscovery({
      service: "notes", defaultPort: 4400, fetchImpl: net.fetch,
      bonjourImpl: async () => ({ urls: [A, B], failed: false }),
      ownAddressesImpl: () => together && shared === "interfaces" ? ["10.0.0.1", "10.0.0.2"] : ["10.0.0.3"],
      resolveIpImpl: async (host) => host === "attic.local" || (together && shared === "record") ? "10.0.0.1" : "10.0.0.2",
    });
    const c = createConnection({ ...options, search: discovery.search });
    await c.start();
    await settle();
    const rows = () => c.view().found.map(({ id, name, address }) => [id, name, address]).sort();
    const first = rows();
    together = false;
    await time.pass(10_000);
    const split = rows();
    await time.pass(10_000);
    const refreshed = rows();
    const selections = [];
    for (const id of [A, B]) {
      await c.act({ do: "connect", server: id });
      const { at, server } = c.view();
      selections.push([at, server?.id, server?.name]);
      await c.act({ do: "choose" });
      await settle();
    }
    const both = [[A, "Attic", "attic.local"], [B, "Basil", "basil.local"]];
    expect({ first, split, refreshed, selections }).toEqual({
      first: both, split: both, refreshed: both, selections: [["key", A, "Attic"], ["key", B, "Basil"]],
    });
  });
}

test("only the origin displayed on the key form accepts submission across a refresh", async () => {
  const { net, time, options, map } = fixture();
  net.at.set(A, server(["typed"]));
  net.at.set(B, server(["typed"]));
  let origins = [A];
  options.search = async () => ({ servers: origins.map((id) => ({ id, origins: [id], name: id === A ? "Attic" : "Basil" })), failed: false });
  const c = createConnection(options);
  await c.start();
  await settle();
  origins = [A, B];
  await time.pass(10_000);
  await c.act({ do: "connect", server: B });
  origins = [A];
  await time.pass(10_000);
  expect(c.view()).toMatchObject({ at: "key", server: { id: B, name: "Basil", address: "basil.local" } });
  await c.act({ do: "key", server: A, key: "typed" });
  expect(net.sentTo("typed")).toEqual([]);
  await c.act({ do: "key", server: B, key: "typed" });
  expect(net.sentTo("typed")).toEqual([B]);
  expect([...map.keys()]).toEqual([B]);
  expect(c.view().open?.server.id).toBe(B);
});

for (const revoked of [false, true]) {
  test(revoked ? "true rejection forgets the saved key" : "one route's 401 preserves a working sign-in", async () => {
    const { net, store, map, options } = fixture();
    store.last = last(A);
    map.set(A, "saved");
    net.at.set(A, server(["saved"]));
    const c = createConnection(options);
    await c.start();
    expect(c.view().at).toBe("in");
    const normal = server([revoked ? "other" : "saved"]);
    net.at.set(A, (req, key) => new URL(req.url).pathname === "/v1/extra" ? json({}, 401) : normal(req, key));
    expect((await c.fetch("/v1/extra")).status).toBe(401);
    await settle();
    const { at, problem } = c.view();
    const kept = map.has(A);
    await c.close();
    const next = createConnection(options);
    await next.start();
    const restart = next.view().at;
    expect((await net.fetch(`${A}/v1/notes`, { headers: { authorization: "Bearer saved" } })).status).toBe(revoked ? 401 : 200);
    expect({ at, problem, kept, restart }).toEqual(revoked
      ? { at: "key", problem: "taken-back", kept: false, restart: "key" }
      : { at: "in", problem: null, kept: true, restart: "in" });
  });
}

// Exercise the settings decoder, but keep both reads and subsequent saves in memory.
function decoded(id: string) {
  const load = spyOn(settings, "loadSettings").mockReturnValue({ schemaVersion: 1, connection: last(id) });
  try {
    const result = settingsStore("unused").load();
    expect(load).toHaveBeenCalledTimes(1);
    return result;
  } finally {
    load.mockRestore();
  }
}

for (const [id, problem] of [
  ["http://notes.example.com:4400", "plain-http"],
  ["https://[broken", "address"],
  ["https://fixture@notes.example.com", "address"],
  ["file:///invalid", "address"],
  ["https://notes.example.com/", null],
] as const) {
  for (const source of ["legacy", "settings"]) {
    test(`${source} follows manual address policy: ${id}`, async () => {
      const manual = fixture();
      const c = createConnection(manual.options);
      await c.start();
      await c.act({ do: "address", address: id });
      expect(manual.net.asked.length > 0).toBe(!problem);
      if (problem) expect(c.view().problem).toBe(problem);
      const { net, options, map, store } = fixture();
      const origin = URL.canParse(id) ? new URL(id).origin : null;
      if (origin) net.at.set(origin, server(["saved"]));
      if (source === "legacy") options.before = async () => ({ last: last(id), key: "saved" });
      else {
        store.last = decoded(id);
        if (origin) map.set(origin, "saved");
      }
      const restored = createConnection(options);
      let threw = false;
      try { await restored.start(); } catch { threw = true; }
      expect({ threw, at: restored.view().at, contacted: net.asked.length > 0, sent: net.sentTo("saved"), imported: source === "legacy" && map.size > 0 })
        .toEqual({ threw: false, at: problem ? "choosing" : "in", contacted: !problem, sent: problem ? [] : [origin], imported: source === "legacy" && !problem });
    });
  }
}

for (const signOut of [false, true]) {
  test(signOut ? "explicit sign-out suppresses reimport" : "typed replacement survives a failed legacy write and restart", async () => {
    const { net, options, map, store } = fixture();
    let imports = 0;
    options.before = async () => (++imports, { last: last(A), key: "reader" });
    const writes: string[] = [];
    const save = options.keys.set;
    options.keys.set = async (id, key) => writes.push(key) > 1 && save(id, key);
    net.at.set(A, server(["replacement"], { readers: ["reader"] }));
    const c = createConnection(options);
    await c.start();
    expect(c.view()).toMatchObject({ at: "key", problem: "too-little" });
    expect(map.size).toBe(0);
    await c.act({ do: "key", server: A, key: "replacement" });
    expect(c.view().at).toBe("in");
    if (signOut) await c.act({ do: "sign-out" });
    await c.close();
    net.asked.length = 0;
    const next = createConnection(options);
    await next.start();
    expect(imports).toBe(1);
    if (signOut) {
      expect([store.last, map.size, next.view().at, net.asked.length]).toEqual([null, 0, "choosing", 0]);
    } else {
      const { at, problem } = next.view();
      expect({ writes, saved: map.get(A), used: net.asked.map((a) => a.key).filter(Boolean), at, problem }).toEqual({
        writes: ["reader", "replacement"], saved: "replacement", used: ["replacement"], at: "in", problem: null,
      });
    }
  });
}

test("after separation a saved key on Basil cannot change the Attic selection", async () => {
  const { net, options, time, map } = fixture();
  map.set(B, "reader");
  net.at.set(A, server(["typed"]));
  net.at.set(B, server(["typed"], { readers: ["reader"] }));
  let servers = [{ id: A, name: "Attic", origins: [A, B] }];
  options.search = async () => ({ servers, failed: false });
  const c = createConnection(options);
  await c.start();
  await settle();
  servers = [{ id: B, name: "Basil", origins: [B] }, { id: A, name: "Attic", origins: [A] }];
  await time.pass(10_000);
  const row = c.view().found.find((s) => s.id === A)!;
  await c.act({ do: "connect", server: row.id });
  const form = c.view().server!;
  await c.act({ do: "key", server: row.id, key: "typed" });
  expect({ row, form, sent: net.sentTo("typed"), open: c.view().open?.server.id }).toEqual({
    row: { id: A, name: "Attic", address: "attic.local" },
    form: { id: A, name: "Attic", address: "attic.local" },
    sent: [A], open: A,
  });
});
