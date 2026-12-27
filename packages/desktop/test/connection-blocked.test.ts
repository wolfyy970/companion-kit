import { expect, test } from "bun:test";
import { createConnection, settingsStore, type ConnectionOptions, type LastServer, type OpenView } from "../src/connection/index.js";
import { isOnOneOf } from "../src/connection/network.js";
import { createSettingsGuide } from "../src/permissions/index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { gate, json, lan, madeUpMac, madeUpTime, memoryKeys, memoryStore, network, server, settle } from "./made-up-network.js";

/** macOS keeps the app from the network, or the server is down. The two must never be taken for each other. */

const A = "http://attic.local:4400";
const FAR = "https://notes.example.com";
const last = (id = A): LastServer => ({ server: { id, name: "Attic" }, at: "2026-12-24T09:41:00.000Z" });

/** A Mac with one switch for Local Network. While it is off nothing gets out. */
function setUp(o: { last?: LastServer | null; blocked?: boolean; online?: boolean; near?: boolean; oldSearch?: boolean; unwatched?: boolean } & Partial<Pick<ConnectionOptions, "store" | "before">> = {}) {
  const net = network();
  const time = madeUpTime();
  const mac = { blocked: o.blocked ?? true, online: o.online ?? true, checks: 0, settings: 0, searches: 0, opens: true };
  const isBlocked = async () => (mac.checks++, mac.blocked && mac.online);
  const wire = async (url: string, init?: RequestInit) => {
    if (!mac.online || (mac.blocked && !url.startsWith(FAR))) throw new Error("EHOSTUNREACH");
    return net.fetch(url, init);
  };
  const { search } = lan({ fetch: wire }, [A], new Map([["attic.local", "192.168.1.42"]]), { blocked: isBlocked });
  const connection = createConnection({
    defaultPort: 4400,
    store: o.store ?? memoryStore("last" in o ? o.last : null),
    ...(o.before ? { before: o.before } : {}),
    keys: memoryKeys({ [A]: "key-a" }).keys,
    check: async (ask) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes),
    search: (hints, heard, refused) => (mac.searches++, search(hints, heard, o.oldSearch ? undefined : refused)),
    fetch: wire,
    time,
    localNetwork: madeUpMac({ asks: true, online: () => mac.online, blocked: isBlocked, reaches: async (host) => host.endsWith(".local"), openSettings: async () => (mac.settings++, mac.opens) }),
  });
  net.at.set(A, server(["key-a"], { name: "Attic" }));
  const seen: string[] = [];
  const say = (v: OpenView) => [v.at, v.problem, v.permission && [v.permission.state, v.permission.waitsFor].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  if (!o.unwatched) connection.watch((v) => seen.at(-1) !== say(v) && seen.push(say(v)));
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
  expect(t.see().permission?.state).toBe("waiting"); // They may be on their way back there.
  await t.time.pass(9000);
  expect(t.see().permission?.state).toBe("waiting");
  await t.time.pass(2000);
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
    expect(t.mac.searches).toBe(0);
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
  const own = (address: string, netmask: string, family: "IPv4" | "IPv6" = "IPv4") => ({ address, netmask, family, internal: false, mac: "", cidr: null, scopeid: 0 }) as NetworkInterfaceInfo;
  const here = {
    en0: [own("192.168.1.7", "255.255.255.0"), own("fd12:3456:789a::7", "ffff:ffff:ffff:ffff::", "IPv6"), own("2001:db8:1:2:3:4:5:6", "ffff:ffff:ffff:ffff::", "IPv6")],
    utun3: [own("10.8.0.2", "255.255.255.255")],
    // Such as WireGuard's, with a network of its own.
    utun4: [own("10.9.0.2", "255.255.255.0"), own("fd99::2", "ffff:ffff:ffff:ffff::", "IPv6")],
    en5: [own("fd77::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "IPv6")],
  };
  for (const near of ["192.168.1.42", "fd12:3456:789a::42", "FD12:3456:789A:0:1::2", "2001:db8:1:2::9", "fe80::1"]) expect([near, isOnOneOf(near, here)]).toEqual([near, true]);
  for (const elsewhere of ["192.168.2.42", "10.8.0.1", "10.8.0.2", "10.9.0.1", "100.100.4.2", "203.0.113.9", "2001:db8::1", "fd12:3456:789b::42", "fd99::1", "fd77::1"]) expect([elsewhere, isOnOneOf(elsewhere, here)]).toEqual([elsewhere, false]);
});

/** Counts the guide's windows, as an app opens them from what the connection says. */
function withGuide(t: ReturnType<typeof setUp>) {
  const guides = { opened: 0, open: false, shut: () => {} };
  const guide = createSettingsGuide({
    app: "Notes",
    url: () => "views://ui/guide.html",
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }), getAllDisplays: () => [], getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    open: () => {
      guides.opened++;
      guides.open = true;
      return { setAlwaysOnTop: () => {}, setVisibleOnAllWorkspaces: () => {}, showInactive: () => {}, close: () => void (guides.open = false), on: (_, heard) => void (guides.shut = () => ((guides.open = false), heard())) };
    },
  });
  t.connection.watch((view) => guide.show(view.permission));
  return { guide, guides };
}

test("H1: a guide that the app or the person closed stays away until System Settings is opened again", async () => {
  const t = setUp({ last: last() });
  const { guide, guides } = withGuide(t);
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "open-settings" });
  expect(guides).toMatchObject({ opened: 1, open: true });
  guides.shut();
  await t.connection.act({ do: "choose" });
  await t.time.pass(3000);
  await t.connection.act({ do: "back" });
  await t.time.pass(5000);
  expect(t.see().permission).toMatchObject({ state: "waiting", waitsFor: "settings" });
  expect(guides).toMatchObject({ opened: 1, open: false });
  await t.connection.act({ do: "open-settings" });
  expect(guides).toMatchObject({ opened: 2, open: true });
  guide.close(); // With the main window, while the connection goes on.
  await t.time.pass(60_000);
  expect(guides).toMatchObject({ opened: 2, open: false });
});

test("H3: who goes back and forth between the app and System Settings keeps the steps and the guide", async () => {
  const t = setUp({ last: last() });
  const { guides } = withGuide(t);
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "open-settings" });
  await t.connection.act({ do: "look-away" });
  for (let i = 0; i < 5; i++) {
    await t.time.pass(4000);
    await t.connection.act({ do: "look" });
    await t.time.pass(4000);
    await t.connection.act({ do: "look-away" });
  }
  await t.time.pass(60_000);
  expect(t.see().permission).toMatchObject({ state: "waiting", waitsFor: "settings" });
  expect(guides).toMatchObject({ opened: 1, open: true });
  t.mac.blocked = false;
  await t.time.pass(1000);
  expect(t.see().at).toBe("in");
  expect(guides.open).toBe(false);
});

test("H4: nothing is blamed on macOS while its question has the focus, and Don't Allow is said at once", async () => {
  const t = setUp({ last: last() });
  await t.connection.act({ do: "look-away" }); // The question was there before the window.
  await t.connection.start();
  await t.time.pass(30_000);
  expect(t.seen).toEqual(["opening"]);
  await t.connection.act({ do: "look" });
  await t.time.pass(400);
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked", permission: { state: "denied" } });
});

test("H4: the same for the first search", async () => {
  const t = setUp({ last: null });
  await t.connection.start();
  await t.time.pass(1000);
  await t.connection.act({ do: "look-away" });
  await t.time.pass(30_000);
  expect(t.see().search).toBe("looking");
  await t.connection.act({ do: "look" });
  await t.time.pass(400);
  expect(t.see()).toMatchObject({ search: "blocked", permission: { state: "denied" } });
});

test("H4: Allow after a long time under the question opens the server, and nothing is said to be wrong", async () => {
  const t = setUp({ last: last() });
  await t.connection.start();
  await t.connection.act({ do: "look-away" });
  await t.time.pass(30_000);
  await t.connection.act({ do: "look" });
  await t.time.pass(200); // It counts a moment after the window has the focus.
  t.mac.blocked = false;
  await t.time.pass(1000);
  expect(t.seen).toEqual(["opening", "in"]);
});

test("H4: a window that never says that it has the focus isn't left opening for ever", async () => {
  const t = setUp({ last: last() });
  await t.connection.act({ do: "look-away" });
  await t.connection.start();
  await t.time.pass(65_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked" });
});

test("H5.2: a search that hands on only the hints and what it heard finds out as fast", async () => {
  const t = setUp({ last: null, oldSearch: true });
  await t.connection.start();
  await t.time.pass(12_000);
  expect(t.see()).toMatchObject({ search: "blocked", permission: { state: "denied" } });
  const { searches } = t.mac;
  await t.time.pass(6000);
  expect(t.mac.searches - searches).toBeLessThanOrEqual(2); // The socket is looked at every second, not the whole network.
  t.mac.blocked = false;
  await t.connection.act({ do: "look" });
  await t.time.pass(1);
  expect(t.see()).toMatchObject({ search: "done", permission: { state: "granted" }, found: [{ id: A }] });
});

test("H5.4: a server on this Mac itself is offered before the first search, which still waits for a press", async () => {
  const t = setUp({ store: memoryStore(undefined), blocked: false });
  const HERE = "http://localhost:4400";
  t.net.at.set(HERE, server(["key-h"]));
  await t.connection.start();
  await t.time.pass(5000);
  expect(t.see()).toMatchObject({ search: "before", permission: { state: "before" }, found: [{ id: HERE, name: "localhost" }] });
  expect(t.mac).toMatchObject({ checks: 0, searches: 0 });
  expect([...new Set(t.net.asked.map((a) => a.origin))]).toEqual([HERE]);
  await t.connection.act({ do: "connect", server: HERE });
  expect(t.see()).toMatchObject({ at: "key", server: { id: HERE } });
});

test("H5.4: something else on this Mac isn't offered", async () => {
  const t = setUp({ store: memoryStore(undefined), blocked: false });
  t.net.at.set("http://localhost:4400", () => new Response("<html>"));
  await t.connection.start();
  await t.time.pass(5000);
  expect(t.see()).toMatchObject({ search: "before", found: [] });
});

test("M2: an address typed under macOS's question waits for the answer, and Allow opens it", async () => {
  const t = setUp({ store: memoryStore(undefined) });
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  await t.time.pass(3000);
  expect(t.see()).toMatchObject({ at: "choosing", trying: true, problem: null, server: { id: A } });
  t.mac.blocked = false;
  await t.time.pass(1000);
  expect(t.see().at).toBe("in");
  expect(t.seen.filter((s) => s.includes("no-answer"))).toEqual([]);
});

test("M2: refused, a typed address is macOS's doing, and nothing of that stays once it is on", async () => {
  const t = setUp({ store: memoryStore(undefined) });
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  await t.time.pass(11_000);
  expect(t.see()).toMatchObject({ at: "choosing", trying: false, problem: "blocked", search: "blocked" });
  t.mac.blocked = false;
  await t.time.pass(1000);
  expect(t.see()).toMatchObject({ at: "choosing", problem: null, permission: { state: "granted" } });
});

test("M2: an address that waits is tried again when it is the search that gets out first", async () => {
  const t = setUp({ last: null });
  await t.connection.start();
  await t.time.pass(1000);
  await t.connection.act({ do: "address", address: A });
  for (let i = 0; i < 20 && t.see().at !== "in"; i++) {
    if (i === 2) t.mac.blocked = false;
    await t.time.pass(500);
  }
  expect(t.see().at).toBe("in");
});

test("M3: a Mac that slept hasn't been refused all that time, and a clock that is set back delays nothing", async () => {
  for (const jump of [60_000, -3_600_000]) {
    const t = setUp({ last: last() });
    await t.connection.start();
    await t.time.pass(1000);
    t.time.jump(jump);
    await t.time.pass(5000);
    expect(t.see()).toMatchObject({ at: "opening", problem: null });
    await t.time.pass(5000);
    expect(t.see()).toMatchObject({ at: "away", problem: "blocked" });
  }
});

test("M4: with every window closed nothing searches or looks at the socket, and a new window goes on", async () => {
  const t = setUp({ last: null, unwatched: true });
  const off = t.connection.watch(() => {});
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "open-settings" });
  off();
  await t.time.pass(1000);
  const { searches, checks } = t.mac;
  await t.time.pass(120_000);
  expect(t.mac).toMatchObject({ searches, checks });
  expect(t.time.waiting()).toBe(0);
  t.mac.blocked = false;
  t.connection.watch(() => {});
  await t.time.pass(1000);
  expect(t.see()).toMatchObject({ search: "done", found: [{ id: A }] });
});

test("M4: the server that was open is still tried again with every window closed", async () => {
  const t = setUp({ last: last(), unwatched: true });
  const off = t.connection.watch(() => {});
  await t.connection.start();
  off();
  await t.time.pass(20_000);
  expect(t.see().problem).toBe("blocked");
  t.mac.blocked = false;
  await t.time.pass(20_000);
  expect(t.see().at).toBe("in");
});

test("M4: an app that never listens still gets its search", async () => {
  const t = setUp({ last: null, blocked: false, unwatched: true });
  await t.connection.start();
  await t.time.pass(1000);
  expect(t.see()).toMatchObject({ search: "done", found: [{ id: A }] });
});

test("M7: System Settings that couldn't be opened isn't said to be open", async () => {
  const t = setUp({ last: last() });
  t.mac.opens = false;
  await t.connection.start();
  await t.time.pass(11_000);
  await t.connection.act({ do: "open-settings" });
  expect(t.mac.settings).toBe(1);
  expect(t.see().permission).toMatchObject({ state: "denied" });
});

test("main-window focus keeps PROMPT_MS, clears waiting steps, and probes on return even when the web view never fires focus", async () => {
  const t = setUp({ last: last() });
  // Main window is natively focused at launch; WKWebView falsely reports blur at mount and misses focus on return.
  t.connection.focus(true);
  await t.connection.act({ do: "look-away" });
  await t.connection.start();
  await t.time.pass(11_000);
  // PROMPT_MS (10s) applies, not QUESTION_MS (60s).
  expect(t.see()).toMatchObject({ at: "away", problem: "blocked", permission: { state: "denied" } });

  // Open System Settings, lose focus, then return natively without web-view "look".
  await t.connection.act({ do: "open-settings" });
  t.connection.focus(false);
  await t.time.pass(20_000);
  expect(t.see().permission).toMatchObject({ state: "waiting", waitsFor: "settings" });
  t.connection.focus(true);
  await t.time.pass(11_000);
  // Steps clear after PROMPT_MS back in the window instead of staying stuck in waiting.
  expect(t.see().permission).toMatchObject({ state: "denied" });

  // Turned on in System Settings on their own while away (sent=false): native focus probes immediately.
  t.connection.focus(false);
  t.mac.blocked = false;
  t.connection.focus(true);
  await t.time.pass(500);
  expect(t.see().at).toBe("in");
});
