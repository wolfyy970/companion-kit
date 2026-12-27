import { expect, test } from "bun:test";
import { createConnection, settingsStore, type ConnectionOptions, type LastServer, type OpenView } from "../src/connection/index.js";
import { isOnOneOf } from "../src/connection/network.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gate, json, lan, madeUpMac, madeUpTime, memoryKeys, memoryStore, network, server, settle } from "./made-up-network.js";

/** macOS keeps the app from the network, or the server is down. The two must never be taken for each other. */

const A = "http://attic.local:4400";
const FAR = "https://notes.example.com";
const last = (id = A): LastServer => ({ server: { id, name: "Attic" }, at: "2026-12-24T09:41:00.000Z" });

/** A Mac with one switch for Local Network. While it is off nothing gets out. */
function setUp(o: { last?: LastServer | null; blocked?: boolean; online?: boolean; near?: boolean } & Partial<Pick<ConnectionOptions, "store" | "before">> = {}) {
  const net = network();
  const time = madeUpTime();
  const mac = { blocked: o.blocked ?? true, online: o.online ?? true, checks: 0, settings: 0 };
  const isBlocked = async () => (mac.checks++, mac.blocked && mac.online);
  const wire = async (url: string, init?: RequestInit) => {
    if (!mac.online || (mac.blocked && !url.startsWith(FAR))) throw new Error("EHOSTUNREACH");
    return net.fetch(url, init);
  };
  const connection = createConnection({
    defaultPort: 4400,
    store: o.store ?? memoryStore("last" in o ? o.last : null),
    ...(o.before ? { before: o.before } : {}),
    keys: memoryKeys({ [A]: "key-a" }).keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: lan({ fetch: wire }, [A], new Map([["attic.local", "192.168.1.42"]]), { blocked: isBlocked }).search,
    fetch: wire,
    time,
    localNetwork: madeUpMac({ asks: true, online: () => mac.online, blocked: isBlocked, reaches: async (host) => host.endsWith(".local"), openSettings: async () => void mac.settings++ }),
  });
  net.at.set(A, server(["key-a"], { name: "Attic" }));
  const seen: string[] = [];
  const say = (v: OpenView) => [v.at, v.problem, v.permission && [v.permission.state, v.permission.waitsFor].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  connection.watch((v) => seen.at(-1) !== say(v) && seen.push(say(v)));
  return { net, time, mac, connection, seen, see: () => connection.view() };
}

test("a saved server behind a block is never said not to answer: it is opening, and then macOS is blocking", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(9000);
  expect(t.see()).toMatchObject({ at: "opening", trying: true, problem: null });
  await t.time.pass(2000);
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked", server: { name: "Attic" }, permission: { id: "local-network", state: "denied", opens: "privacy", pageName: "Local Network" } });
  await t.time.pass(60_000); // Tried again and again, it stays that.
  expect(t.seen).toEqual(["opening", "away, blocked, denied"]);
  expect(t.mac.settings).toBe(0);
});

test("Allow under macOS's question at launch opens the server, and nothing is ever said to be wrong", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(5000);
  t.mac.blocked = false;
  await t.time.pass(500);
  expect(t.seen).toEqual(["opening", "in"]);
  const { checks } = t.mac;
  await t.time.pass(10_000);
  expect(t.mac.checks).toBe(checks);
});

test("turned on in System Settings, it connects within a second and without a restart", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "open-settings" });
  expect(t.mac.settings).toBe(1);
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked", permission: { state: "waiting", waitsFor: "settings" } });
  await t.time.pass(120_000);
  expect(t.see().permission?.state).toBe("waiting");
  t.mac.blocked = false;
  await t.time.pass(1000);
  expect(t.see()).toMatchObject({ at: "in", problem: null });
  expect(t.see().permission).toBeUndefined();
  expect(t.seen.filter((s) => s.includes("no-answer"))).toEqual([]);
});

test("back from System Settings with nothing turned on, it says so again, and the check every second is over", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "open-settings" });
  await t.time.pass(3000);
  await t.connection.act({ do: "look" });
  await settle();
  expect(t.see().permission?.state).toBe("waiting"); // Three seconds are too few to have been there.
  await t.time.pass(8000);
  expect(t.see().permission?.state).toBe("denied");
  const { checks } = t.mac;
  await t.time.pass(60_000);
  expect(t.mac.checks - checks).toBeLessThan(6); // Only with each new try of the server.
});

test("turned on by the person alone, it goes on as soon as the window has the focus", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(45_000);
  t.mac.blocked = false;
  await t.connection.act({ do: "look" });
  await t.time.pass(1);
  expect(t.see().at).toBe("in");
});

test("a server that is down while the app is allowed doesn't answer, and macOS isn't blamed", async () => {
  const t = setUp({ last: last(), blocked: false });
  t.net.at.delete(A);
  await t.connection.start();
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer" });
  await t.time.pass(120_000);
  expect(t.seen).toEqual(["opening", "away, no-answer"]);
  await t.connection.act({ do: "open-settings" }); // There is nothing to turn on.
  expect(t.mac.settings).toBe(0);
});

test("allowed, but the server is down as well: then the server is what doesn't answer", async () => {
  const t = setUp({ last: last() });
  t.net.at.delete(A);
  await t.connection.start();
  await t.time.pass(11_000);
  expect(t.see().problem).toBe("blocked");
  t.mac.blocked = false;
  await t.time.pass(20_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer" });
  expect(t.see().permission).toBeUndefined();
});

test("without a network neither macOS nor the server is blamed", async () => {
  const t = setUp({ last: last(), online: false });
  await t.connection.start();
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "no-network" });
  expect(t.mac.checks).toBe(0);
  t.mac.online = true;
  t.mac.blocked = false;
  await t.time.pass(20_000);
  expect(t.see().at).toBe("in");
});

test("a server outside the network that is down isn't macOS's doing, and nothing makes macOS ask", async () => {
  const t = setUp({ last: last(FAR) });
  await t.connection.start();
  await t.time.pass(60_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer" });
  expect(t.mac.checks).toBe(0);
});

test("a server that answers all the same is open, whatever macOS says", async () => {
  const t = setUp({ last: last(FAR) });
  t.net.at.set(FAR, server());
  await t.connection.start();
  await t.time.pass(60_000);
  expect(t.seen).toEqual(["opening", "in"]);
});

test("blocked while the app is open: what was read stays, and it goes on by itself", async () => {
  const t = setUp({ last: last(), blocked: false });
  await t.connection.start();
  await settle();
  const { open } = t.see();
  t.mac.blocked = true;
  await t.time.pass(16_000); // Nobody asks anything: it notices by itself.
  expect(t.see()).toMatchObject({ at: "away", open });
  await t.time.pass(15_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked", open });
  await t.connection.act({ do: "open-settings" });
  t.mac.blocked = false;
  await t.time.pass(1000);
  expect(t.see()).toMatchObject({ at: "in", problem: null, open });
});

test("a server that has trouble of its own isn't blocked", async () => {
  const t = setUp({ last: last(), blocked: false });
  t.net.at.set(A, () => json({}, 503));
  await t.connection.start();
  await t.time.pass(30_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "trouble" });
});

test("to the list and back, a block that is known is said at once", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "choose" });
  expect(t.see()).toMatchObject({ at: "choosing", search: "blocked", permission: { state: "denied" } });
  await t.time.pass(5000);
  expect(t.see().search).toBe("blocked");
  // What is pressed there fails for the same reason.
  await t.connection.act({ do: "address", address: A });
  expect(t.see()).toMatchObject({ at: "choosing", problem: "blocked" });
  await t.connection.act({ do: "back" });
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked" });
  await t.connection.act({ do: "choose" });
  t.mac.blocked = false;
  await t.time.pass(2500);
  expect(t.see()).toMatchObject({ at: "choosing", search: "done", permission: { state: "granted" }, found: [{ id: A }] });
  await t.connection.close();
  expect(t.time.waiting()).toBe(0);
});

test("leaving while it is still opening behind a refusal calls the check off", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(3000);
  await t.connection.close();
  const { checks } = t.mac;
  await t.time.pass(60_000);
  expect(t.mac.checks).toBe(checks);
  expect(t.time.waiting()).toBe(0);
});

test("an answer that comes after the person left for the list changes nothing there", async () => {
  const slow = gate();
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.time.pass(11_000);
  t.net.at.set(A, async (req, key) => (await slow.shut, server(["key-a"])(req, key)));
  await t.connection.act({ do: "open-settings" });
  t.mac.blocked = false;
  await t.time.pass(1000);
  await t.connection.act({ do: "choose" });
  slow.open();
  await settle();
  expect(t.see()).toMatchObject({ at: "choosing", problem: null });
});

test("the very first search waits for a press, and only that one", async () => {
  const folder = mkdtempSync(join(tmpdir(), "first-"));
  try {
    const store = settingsStore(folder);
    const t = setUp({ store });
    await t.connection.start();
    await t.time.pass(60_000);
    expect(t.see()).toMatchObject({ at: "choosing", search: "before", permission: { state: "before" }, found: [] });
    expect(t.mac.checks).toBe(0);
    expect(t.net.asked).toEqual([]);
    await t.connection.act({ do: "find" });
    expect(t.see()).toMatchObject({ search: "looking" });
    await t.time.pass(3000);
    t.mac.blocked = false;
    await t.time.pass(1000);
    expect(t.see()).toMatchObject({ search: "done", found: [{ id: A }] });
    await t.connection.close();
    const next = setUp({ store, blocked: false });
    await next.connection.start();
    expect(next.see().search).toBe("looking");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an address typed before the first search is opened, and the list then searches", async () => {
  const t = setUp({ store: memoryStore(undefined), blocked: false });
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  expect(t.see().at).toBe("in");
  await t.connection.act({ do: "choose" });
  await t.time.pass(1);
  expect(t.see()).toMatchObject({ at: "choosing", search: "done" });
});

test("who has a server from before, or can't be told not to, sees no new step", async () => {
  const kept = setUp({ store: memoryStore(undefined), blocked: false, before: async () => ({ last: last() }) });
  await kept.connection.start();
  expect(kept.see().at).toBe("in");
  const locked = setUp({ store: memoryStore(undefined), blocked: false, before: async () => Promise.reject(new Error("locked")) });
  await locked.connection.start();
  expect(locked.see().search).toBe("looking");
  const signedOut = setUp({ last: null, blocked: false });
  await signedOut.connection.start();
  expect(signedOut.see().search).toBe("looking");
});

test("what is on the network this Mac is on", () => {
  const own = (address: string, netmask: string) => ({ address, netmask, family: "IPv4", internal: false, mac: "", cidr: null }) as const;
  const here = [own("192.168.1.7", "255.255.255.0"), own("10.8.0.2", "255.255.255.255")];
  expect(isOnOneOf("192.168.1.42", here)).toBe(true);
  for (const elsewhere of ["192.168.2.42", "10.8.0.1", "10.8.0.2", "100.100.4.2", "203.0.113.9", "2001:db8::1"]) expect(isOnOneOf(elsewhere, here)).toBe(false);
  expect(isOnOneOf("fe80::1", here)).toBe(true);
});
