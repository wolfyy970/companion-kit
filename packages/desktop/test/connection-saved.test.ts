import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createConnection,
  SAVED_NAME_MAX,
  settingsStore,
  type ConnectionOptions,
  type LastServer,
  type SavedConnection,
  type Way,
} from "../src/connection/index.js";
import { updateSettings } from "../src/host/index.js";
import { madeUpMac, madeUpTime, memoryKeys, network, server, settle } from "./made-up-network.js";

const A = "http://attic.local:4400";
const B = "http://basil.lan:4400";
const C = "http://office.lan:4400";
const HERE = "http://127.0.0.1:4777";

/** A store that keeps `last` and the saved list, as `settingsStore` does. */
function memoryStore(start: LastServer | null | undefined = null) {
  const store = {
    last: start,
    saved: [] as SavedConnection[],
    load: () => (store.last ? { ...store.last, ...(store.saved.length ? { saved: [...store.saved] } : {}) } : store.last),
    save(last: LastServer | null, saved?: readonly SavedConnection[]) {
      store.last = last;
      if (saved) store.saved = [...saved];
    },
  };
  return store;
}

function setUp(o: { last?: LastServer | null | undefined; saved?: SavedConnection[]; keys?: Record<string, string>; ways?: Way[] } & Partial<Omit<ConnectionOptions, "keys">> = {}) {
  const net = network();
  const time = madeUpTime();
  const store = memoryStore("last" in o ? o.last : null);
  if (o.saved) store.saved = [...o.saved];
  const { map, keys } = memoryKeys(o.keys);
  const { last: _last, keys: __, saved: _saved, ways, ...more } = o;
  const options: ConnectionOptions = {
    defaultPort: 4400,
    store,
    keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: async () => ({ servers: [], failed: false }),
    fetch: net.fetch,
    time,
    ...(ways ? { ways } : {}),
    ...more,
    localNetwork: madeUpMac(more.localNetwork),
  };
  const connection = createConnection(options);
  return { net, time, store, keys: map, options, connection, see: () => connection.view() };
}

/** Opens one server with its key, as a person would. */
async function openWithKey(t: ReturnType<typeof setUp> | ReturnType<typeof createConnection>, id: string, key: string) {
  const c = "connection" in t ? t.connection : t;
  await c.act({ do: "address", address: id });
  await c.act({ do: "key", server: id, key });
}

test("each server that worked is kept, most recent first, and the saved list never holds a key", async () => {
  const t = setUp();
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  await t.connection.start();
  await openWithKey(t, A, "key-a");
  expect(t.see().saved).toEqual([{ id: A, name: "attic", address: "attic.local", kind: "server" }]);
  await t.connection.act({ do: "choose" });
  await openWithKey(t, B, "key-b");
  expect(t.see().saved?.map((s) => s.id)).toEqual([B, A]);
  // Opening A again brings it to the front, without a second copy.
  await t.connection.act({ do: "switch", id: A });
  expect(t.see().saved?.map((s) => s.id)).toEqual([A, B]);
  expect(t.store.saved.map((s) => s.id)).toEqual([A, B]);
  expect(JSON.stringify(t.see().saved)).not.toContain("key-a");
  expect(JSON.stringify(t.store.saved)).not.toContain("key-");
});

test("a way in that says what it is called goes by that name, in the window and on the saved list", async () => {
  const way: Way = {
    id: "mac",
    label: "Use this Mac",
    about: "Keep notes on this Mac.",
    open: async () => ({ address: HERE, key: "made-here", name: "This Mac's notes" }),
    close: async () => {},
  };
  const t = setUp({ ways: [way] });
  t.net.at.set(HERE, server(["made-here"]));
  await t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { name: "This Mac's notes", id: "mac" } } });
  expect(t.see().saved).toEqual([{ id: "mac", name: "This Mac's notes", address: "This Mac's notes", kind: "way" }]);
  expect(t.store.last).toMatchObject({ way: "mac" });
  // At the next launch it is still called that, from what the saved list keeps.
  const next = setUp({ last: t.store.last, saved: t.store.saved, ways: [way] });
  next.net.at.set(HERE, server(["made-here"]));
  const starting = next.connection.start();
  expect(next.see()).toMatchObject({ at: "opening", server: { name: "This Mac's notes" } });
  await starting;
  await settle();
  expect(next.see()).toMatchObject({ at: "in", open: { server: { name: "This Mac's notes" } } });
});

test("a way in that doesn't say keeps the name it always had, This Mac", async () => {
  const way: Way = { id: "mac", label: "Use this Mac", about: "Keep notes on this Mac.", open: async () => ({ address: HERE, key: "made-here" }) };
  const t = setUp({ ways: [way] });
  t.net.at.set(HERE, server());
  await t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  expect(t.see().open?.server.name).toBe("This Mac");
  expect(t.see().saved).toEqual([{ id: "mac", name: "This Mac", address: "This Mac", kind: "way" }]);
});

test("a legacy settings.json with only `connection` still loads, and its one connection is the saved list", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-saved-"));
  try {
    updateSettings(dir, { connection: { server: { id: A, name: "Attic" }, at: "2026-12-24T09:41:00.000Z" } });
    const store = settingsStore(dir);
    const kept = store.load();
    expect(kept).toEqual({ server: { id: A, name: "Attic" }, at: "2026-12-24T09:41:00.000Z" });
    expect(kept?.saved).toBeUndefined();
    // The connection starts from the old one, and moves it onto the saved list.
    const t = setUp({ store, keys: { [A]: "key-a" } });
    t.net.at.set(A, server(["key-a"]));
    await t.connection.start();
    await settle();
    expect(t.see()).toMatchObject({ at: "in", saved: [{ id: A, name: "Attic", kind: "server" }] });
    const written = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    expect(written.connection).toMatchObject({ server: { id: A, name: "Attic" }, saved: [{ kind: "server", id: A, name: "Attic" }] });
    expect(JSON.stringify(written)).not.toContain("key-a");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a way in saved before saved lists existed still loads from the old way", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-saved-"));
  try {
    updateSettings(dir, { connection: { way: "mac", at: "2026-12-24T09:41:00.000Z" } });
    const store = settingsStore(dir);
    expect(store.load()).toEqual({ way: "mac", at: "2026-12-24T09:41:00.000Z" });
    const way: Way = { id: "mac", label: "Use this Mac", about: "Keep notes on this Mac.", open: async () => ({ address: HERE, key: "made-here" }) };
    const t = setUp({ store, ways: [way] });
    t.net.at.set(HERE, server());
    await t.connection.start();
    await settle();
    expect(t.see()).toMatchObject({ at: "in", saved: [{ id: "mac", name: "This Mac", kind: "way" }] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("switching opens a saved server with a turn of its own, and never opens one by itself", async () => {
  const t = setUp();
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  t.net.at.set(C, server());
  await t.connection.start();
  await openWithKey(t, A, "key-a");
  await t.connection.act({ do: "choose" });
  await openWithKey(t, B, "key-b");
  const before = t.see().open!.turn;
  await t.connection.act({ do: "switch", id: A });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  // The turn is new, so the app starts anew and nothing of the one before is left in it.
  expect(t.see().open!.turn).toBeGreaterThan(before);
  expect(t.net.sentTo("key-a")).toEqual([A]);
  expect(t.net.sentTo("key-b")).toEqual([B]);
  // Switching again to the server that is open also starts a new turn.
  const same = t.see().open!.turn;
  await t.connection.act({ do: "switch", id: A });
  expect(t.see().open!.turn).toBeGreaterThan(same);
  // Nothing happens for a connection that was never saved.
  await t.connection.act({ do: "switch", id: C });
  expect(t.see().open?.server.id).toBe(A);
  expect(t.see().saved?.map((s) => s.id)).toEqual([A, B]);
});

test("a switch to a server whose key is no longer kept asks for one, and leaves the app under it", async () => {
  const t = setUp({ keys: { [A]: "key-a" } });
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  await t.connection.start();
  await openWithKey(t, A, "key-a");
  t.net.at.set(B, server(["key-b"]));
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: B });
  await t.connection.act({ do: "key", server: B, key: "key-b" });
  await t.connection.act({ do: "switch", id: A });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  // A's key is gone (as if it was deleted in the Keychain): the switch asks for one instead of guessing.
  t.keys.delete(A);
  await t.connection.act({ do: "switch", id: B });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: B } } });
  await t.connection.act({ do: "switch", id: A });
  expect(t.see()).toMatchObject({ at: "key", server: { id: A } });
});

test("a saved way in can be switched to, and its own name goes with it", async () => {
  let runs = 0;
  const way: Way = {
    id: "mac",
    label: "Use this Mac",
    about: "Keep notes on this Mac.",
    open: async () => (runs++, { address: HERE, key: "made-here", name: "This Mac's notes" }),
  };
  const t = setUp({ ways: [way] });
  t.net.at.set(HERE, server(["made-here"]));
  t.net.at.set(A, server(["key-a"]));
  await t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  await t.connection.act({ do: "choose" });
  await openWithKey(t, A, "key-a");
  expect(t.see().saved?.map((s) => s.id)).toEqual([A, "mac"]);
  await t.connection.act({ do: "switch", id: "mac" });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: "mac", name: "This Mac's notes" } } });
  expect(runs).toBe(2);
  expect(t.see().saved?.map((s) => s.id)).toEqual(["mac", A]);
});

test("renaming a saved connection trims it, keeps it in bounds, and follows what is open", async () => {
  const t = setUp();
  t.net.at.set(A, server());
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  expect(t.see().saved?.[0]?.name).toBe("attic");
  await t.connection.act({ do: "rename", id: A, name: "  The attic notes  " });
  expect(t.see().saved?.[0]?.name).toBe("The attic notes");
  expect(t.see().open?.server.name).toBe("The attic notes");
  expect(t.see().server?.name).toBe("The attic notes");
  // An empty name (or spaces only) is no name, and changes nothing.
  await t.connection.act({ do: "rename", id: A, name: "   " });
  expect(t.see().saved?.[0]?.name).toBe("The attic notes");
  // Too long is cut to the safe length.
  await t.connection.act({ do: "rename", id: A, name: "x".repeat(SAVED_NAME_MAX + 20) });
  expect(t.see().saved?.[0]?.name).toBe("x".repeat(SAVED_NAME_MAX));
  // Nothing is renamed for an id that isn't saved.
  await t.connection.act({ do: "rename", id: B, name: "Basil" });
  expect(t.see().saved?.map((s) => s.name)).toEqual(["x".repeat(SAVED_NAME_MAX)]);
});

test("renaming a saved server that is not open updates it in place without reordering live state or settings.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-saved-rename-"));
  try {
    const store = settingsStore(dir);
    const t = setUp({ store });
    t.net.at.set(A, server(["key-a"]));
    t.net.at.set(B, server(["key-b"]));
    await t.connection.start();
    await openWithKey(t, B, "key-b");
    await t.connection.act({ do: "choose" });
    await openWithKey(t, A, "key-a");
    // A is open at index 0; B is saved (not open) at index 1.
    expect(t.see().open?.server.id).toBe(A);
    expect(t.see().saved?.map((s) => ({ id: s.id, name: s.name }))).toEqual([
      { id: A, name: "attic" },
      { id: B, name: "basil" },
    ]);

    await t.connection.act({ do: "rename", id: B, name: "Basil Office" });

    // 1. The second server's name changed.
    // 2. Order did NOT change: open server stays at index 0, renamed server stays at index 1.
    expect(t.see().open?.server).toMatchObject({ id: A, name: "attic" });
    expect(t.see().saved?.map((s) => ({ id: s.id, name: s.name }))).toEqual([
      { id: A, name: "attic" },
      { id: B, name: "Basil Office" },
    ]);
    // Persisted settings.json keeps the exact same order and updated name.
    const written = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    expect(written.connection.server).toEqual({ id: A, name: "attic" });
    expect(written.connection.saved).toEqual([
      { kind: "server", id: A, name: "attic" },
      { kind: "server", id: B, name: "Basil Office" },
    ]);
    expect(store.load()?.saved).toEqual([
      { kind: "server", id: A, name: "attic" },
      { kind: "server", id: B, name: "Basil Office" },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forgetting a saved server deletes its key and only its key, and leaves the others as they were", async () => {
  const t = setUp({ keys: { [A]: "key-a", [B]: "key-b" } });
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  await t.connection.start();
  await openWithKey(t, A, "key-a");
  await t.connection.act({ do: "choose" });
  await openWithKey(t, B, "key-b");
  expect(t.see().saved?.map((s) => s.id)).toEqual([B, A]);
  await t.connection.act({ do: "forget", id: A });
  expect(t.see().saved?.map((s) => s.id)).toEqual([B]);
  expect([...t.keys.keys()]).toEqual([B]);
  expect(t.see().open?.server.id).toBe(B);
  // The one that is open is forgotten too: the app goes, and what was open last is gone.
  await t.connection.act({ do: "forget", id: B });
  expect(t.see()).toMatchObject({ at: "choosing", open: null, server: null, back: false });
  expect(t.see().saved).toEqual([]);
  expect(t.keys.size).toBe(0);
  expect(t.store.last).toBeNull();
});

test("forgetting the one that is open drops the app to choosing, and its key goes only when asked", async () => {
  const t = setUp({ keys: { [A]: "key-a" } });
  t.net.at.set(A, server(["key-a"]));
  await t.connection.start();
  await openWithKey(t, A, "key-a");
  await t.connection.act({ do: "forget", id: A, deleteKey: false });
  expect(t.see()).toMatchObject({ at: "choosing", open: null });
  expect(t.keys.get(A)).toBe("key-a");
  // It was the last one, so it isn't offered to go back to.
  expect(t.see().back).toBe(false);
  expect(t.store.last).toBeNull();
});

test("forgetting a way in closes it, and leaves every remote key alone", async () => {
  let closed = 0;
  const way: Way = { id: "mac", label: "Use this Mac", about: "Keep notes on this Mac.", open: async () => ({ address: HERE, key: "made-here" }), close: async () => void closed++ };
  const t = setUp({ ways: [way], keys: { [A]: "key-a" } });
  t.net.at.set(HERE, server(["made-here"]));
  t.net.at.set(A, server(["key-a"]));
  await t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  await t.connection.act({ do: "choose" });
  await openWithKey(t, A, "key-a");
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "switch", id: "mac" });
  expect(t.see().open?.server.id).toBe("mac");
  await t.connection.act({ do: "forget", id: "mac" });
  expect(closed).toBeGreaterThan(0);
  expect(t.see()).toMatchObject({ at: "choosing", open: null });
  expect(t.keys.get(A)).toBe("key-a");
  expect(t.see().saved?.map((s) => s.id)).toEqual([A]);
});

test("a way in that the app no longer has stays saved, and can't be switched to", async () => {
  const way: Way = { id: "mac", label: "Use this Mac", about: "Keep notes on this Mac.", open: async () => ({ address: HERE, key: "made-here" }) };
  const t = setUp({ ways: [way] });
  t.net.at.set(HERE, server());
  t.net.at.set(A, server(["key-a"]));
  await t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  // A server is on the list once it has worked, and a way in that worked never comes off it.
  const saved: SavedConnection[] = [{ kind: "server", id: A, name: "Attic" }, { kind: "way", id: "mac", name: "This Mac" }];
  const next = setUp({ saved, last: { server: { id: A, name: "Attic" } }, keys: { [A]: "key-a" } });
  next.net.at.set(A, server(["key-a"]));
  await next.connection.start();
  await settle();
  expect(next.see().saved?.map((s) => s.id)).toEqual([A, "mac"]);
  expect(next.see().at).toBe("in");
  // The way in is still on the list, and pressing it opens nothing.
  const before = next.see().open?.server.id;
  await next.connection.act({ do: "switch", id: "mac" });
  await settle();
  expect(next.see().saved?.map((s) => s.id)).toEqual([A, "mac"]);
  expect(next.see().open?.server.id).toBe(before);
});

test("forgetting the open server keeps the rest of the saved list in settings.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-saved-"));
  try {
    const store = settingsStore(dir);
    const saved: SavedConnection[] = [
      { kind: "server", id: A, name: "attic" },
      { kind: "server", id: B, name: "basil" },
      { kind: "way", id: "mac", name: "This Mac" },
    ];
    store.save({ server: { id: A, name: "attic" }, at: "2026-12-24T09:41:00.000Z" }, saved);
    // The open one is forgotten, and there is nothing to go back to next launch.
    store.save(null, saved.slice(1));
    const written = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    expect(written.connection).toEqual({ saved: saved.slice(1) });
    // What it kept has no server and no way: the list comes back, and nothing opens by itself.
    const kept = store.load();
    expect(kept).toEqual({ saved: saved.slice(1) });
    expect(kept?.server).toBeUndefined();
    const t = setUp({ store });
    await t.connection.start();
    await settle();
    expect(t.see()).toMatchObject({ at: "choosing", server: null });
    expect(t.see().saved?.map((s) => s.id)).toEqual([B, "mac"]);
    // And with nothing left at all, there is nothing to go back to.
    store.save(null, []);
    expect(store.load()).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an old settings.json that has `connection` with a legacy way keeps working after a rename and save", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-saved-"));
  try {
    updateSettings(dir, { connection: { server: { id: A, name: "attic" } } });
    const store = settingsStore(dir);
    store.save({ server: { id: A, name: "attic" }, at: "2026-12-24T09:41:00.000Z" }, [
      { kind: "server", id: A, name: "attic" },
      { kind: "way", id: "mac", name: "Use this Mac" },
    ]);
    const written = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    expect(written.connection.saved).toEqual([
      { kind: "server", id: A, name: "attic" },
      { kind: "way", id: "mac", name: "Use this Mac" },
    ]);
    expect(store.load()?.saved).toEqual([
      { kind: "server", id: A, name: "attic" },
      { kind: "way", id: "mac", name: "Use this Mac" },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
