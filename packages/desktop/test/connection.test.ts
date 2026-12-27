import { expect, test } from "bun:test";
import { createConnection, type ConnectionOptions, type LastServer, type Question, type Way } from "../src/connection/index.js";
import type { Found } from "../src/discovery/index.js";
import { gate, json, madeUpMac, madeUpTime, memoryKeys, memoryStore, network, server, settle, type Answer } from "./made-up-network.js";

const A = "http://attic.local:4400";
const B = "http://basil.lan:4400";
const last = (id = A): LastServer => ({ server: { id, name: "Attic" }, at: "2026-12-24T09:41:00.000Z" });

function setUp(o: { last?: LastServer | null; keys?: Record<string, string> } & Partial<Omit<ConnectionOptions, "keys">> = {}) {
  const net = network();
  const time = madeUpTime();
  const store = memoryStore("last" in o ? o.last : null);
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
    localNetwork: madeUpMac(more.localNetwork),
  };
  const connection = createConnection(options);
  return { net, time, store, keys: map, options, connection, see: () => connection.view() };
}

test("the server used last opens at once, with its key, and without a search", async () => {
  let searches = 0;
  const t = setUp({ last: last(), keys: { [A]: "key-a" }, search: async () => (searches++, { servers: [], failed: false }) });
  t.net.at.set(A, server(["key-a"]));
  t.connection.start();
  expect(t.see()).toMatchObject({ at: "opening", trying: true, server: { id: A, name: "Attic", address: "attic.local" } });
  await settle();
  expect(t.see()).toMatchObject({ at: "in", trying: false, open: { server: { id: A } } });
  expect(searches).toBe(0);
  expect(await (await t.connection.fetch("/v1/notes")).json()).toEqual({ notes: ["from attic.local:4400"] });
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
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", server: { name: "Attic" }, answeredAt: "2026-12-24T09:41:00.000Z", open: null });
  // It goes on trying without a sign of it: a button that comes and goes can't be pressed.
  const seen = new Set<boolean>();
  t.connection.watch((v) => seen.add(v.trying));
  await t.time.pass(60_000);
  expect([...seen]).toEqual([false]);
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

test("going back to a server that was away says that it is away until it has answered", async () => {
  const t = await openedOnA();
  const { open } = t.see();
  t.net.at.set(A, () => json({}, 503));
  await t.connection.fetch("/v1/notes").catch(() => {});
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "trouble", open });
  await t.connection.act({ do: "choose" });
  const slow = gate();
  t.net.at.set(A, async (req, key) => (await slow.shut, server(["key-a"])(req, key)));
  const seen: string[] = [];
  const off = t.connection.watch((v) => seen.push(`${v.at} ${v.problem} ${v.trying}`));
  seen.length = 0;
  const back = t.connection.act({ do: "back" });
  await settle();
  expect(seen).toEqual(["away trouble true"]);
  slow.open();
  await back;
  expect(seen.at(-1)).toBe("in null false");
  off();
  // And once it has answered, nothing is left of that.
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "back" });
  await settle();
  expect(t.see()).toMatchObject({ at: "in", problem: null });
  // Opened again is a turn of its own: the app under it starts anew.
  expect(t.see()).toMatchObject({ at: "in", trying: false, open: { server: open?.server } });
  expect(t.see().open?.turn).not.toBe(open?.turn);
});

test("a server that was heard to be away while another was chosen isn't said to be live after Back", async () => {
  const t = await openedOnA();
  await t.connection.act({ do: "choose" });
  t.net.at.delete(A);
  await t.connection.act({ do: "address", address: A });
  expect(t.see()).toMatchObject({ at: "choosing", problem: "no-answer" });
  void t.connection.act({ do: "back" });
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", trying: true });
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", trying: false });
});

test("a way in that was away has its own words back after Back, until it says something new", async () => {
  let broken = false;
  const say = gate();
  const way: Way = {
    id: "mac",
    label: "Use this Mac",
    about: "",
    open: async (o) => {
      if (!broken) return { address: A, key: "key-a" };
      if (said++) {
        await say.shut;
        o.say("Starting…");
      }
      throw new Error("The disk is full.");
    },
  };
  let said = 0;
  const t = setUp({ ways: [way] });
  t.net.at.set(A, server(["key-a"]));
  t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  expect(t.see().at).toBe("in");
  broken = true;
  t.net.at.delete(A);
  await t.connection.fetch("/v1/notes").catch(() => {});
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "way", said: "The disk is full." });
  await t.connection.act({ do: "choose" });
  const back = t.connection.act({ do: "back" });
  await settle();
  expect(t.see()).toMatchObject({ at: "away", trying: true, problem: "way", said: "The disk is full." });
  const seen: unknown[] = [];
  t.connection.watch((v) => v.said === "Starting…" && seen.push(v.problem));
  say.open();
  await back;
  expect(seen).toEqual([null]); // What it is doing isn't what went wrong.
});

test("only an answer with something in it counts as read", async () => {
  const t = await openedOnA();
  const good = server(["key-a"]);
  const statuses: Record<string, number> = { "/401": 401, "/403": 403, "/404": 404, "/500": 500, "/502": 502, "/503": 503, "/200": 200, "/304": 304 };
  t.net.at.set(A, (req, key) => {
    const status = statuses[new URL(req.url).pathname];
    return status ? new Response(null, { status }) : good(req, key);
  });
  for (const path of Object.keys(statuses)) {
    await t.time.pass(60_000);
    const before = t.see().answeredAt;
    expect((await t.connection.fetch(path)).status).toBe(statuses[path]!);
    // Read before the look at the server that some of them lead to: that one does read something.
    const after = t.see().answeredAt;
    expect([path, after === before]).toEqual([path, statuses[path]! > 304]);
    await settle();
  }
});

test("what stands in front of the server says that it is gone: it is looked at, and one route that says so costs little", async () => {
  for (const status of [502, 503, 504]) {
    const t = await openedOnA();
    const { open } = t.see();
    t.net.at.set(A, () => json({}, status));
    expect((await t.connection.fetch("/v1/notes")).status).toBe(status);
    await settle();
    expect(t.see()).toMatchObject({ at: "away", problem: "trouble", open });
  }
  const t = await openedOnA();
  const good = server(["key-a"]);
  t.net.at.set(A, (req, key) => (new URL(req.url).pathname === "/v1/busy" ? json({}, 503) : good(req, key)));
  const seen = new Set<string>();
  t.connection.watch((v) => seen.add(`${v.at} ${v.trying}`));
  for (let i = 0; i < 20; i++) await t.connection.fetch("/v1/busy");
  await settle();
  expect(checks(t)).toBe(2); // When it opened, and one look for all of them.
  expect([...seen]).toEqual(["in false"]);
});

test("the windows hear when the server last answered, and not at every request", async () => {
  const t = await openedOnA();
  const heard: Array<string | undefined> = [];
  t.connection.watch((v) => heard.push(v.answeredAt));
  for (let i = 0; i < 10; i++) {
    await t.time.pass(5000);
    await t.connection.fetch("/v1/notes");
  }
  expect(heard).toEqual(["2026-12-24T09:41:00.000Z", "2026-12-24T09:41:20.000Z", "2026-12-24T09:41:40.000Z"]);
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

/** How often the server on A was asked what the app checks, with this key. */
const checks = (t: ReturnType<typeof setUp>, key = "key-a") => t.net.asked.filter((a) => a.origin === A && a.path === "/v1/notes" && a.key === key).length;

/** A server whose one route says 401 whatever the key is. */
const stray =
  (keys = ["key-a"]): Answer =>
  (req, key) =>
    new URL(req.url).pathname === "/v1/stray" ? json({ error: "ask the owner" }, 401) : server(keys)(req, key);

test("a key that was taken back is forgotten once the check refuses it, and is not tried again", async () => {
  const t = await openedOnA();
  t.net.at.set(A, server(["another"]));
  const answer = await t.connection.fetch("/v1/other");
  expect(answer.status).toBe(401);
  await settle();
  expect(checks(t)).toBe(2); // When it opened, and now.
  expect(t.see()).toMatchObject({ at: "key", problem: "taken-back", open: null, server: { id: A } });
  expect(t.keys.has(A)).toBe(false);
  const asked = t.net.asked.length;
  await t.time.pass(600_000);
  expect(t.net.asked.length).toBe(asked);
  await expect(t.connection.fetch("/v1/notes")).rejects.toThrow();
});

test("an old refusal cannot erase the same key accepted again while the read is pending", async () => {
  const t = await openedOnA();
  const slow = gate();
  const { get } = t.options.keys;
  let held = false;
  t.options.keys.get = async (id) => {
    // Hold only turnedDown's read after the failed check, not any later read by drop.
    if (id === A && !held && checks(t) === 2) {
      held = true;
      await slow.shut;
    }
    return get(id);
  };

  t.net.at.set(A, server(["another"]));
  expect((await t.connection.fetch("/v1/other")).status).toBe(401);
  await settle();
  expect(checks(t)).toBe(2);
  expect(held).toBe(true);
  expect(t.see()).toMatchObject({ at: "key", problem: "taken-back", open: null, server: { id: A } });

  t.net.at.set(A, server(["key-a"]));
  await t.connection.act({ do: "key", server: A, key: "key-a" });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  const { open } = t.see();
  slow.open();
  await settle();
  expect(t.see()).toMatchObject({ at: "in", open });
  const saved = t.keys.get(A);
  await t.connection.close();
  const next = createConnection(t.options);
  await next.start();
  expect({ saved, at: next.view().at, server: next.view().open?.server.id }).toEqual({ saved: "key-a", at: "in", server: A });
});

test("an old refusal cannot erase the same key typed again while the check behind it was under way", async () => {
  const t = await openedOnA();
  const slow = gate();
  const good = server(["key-a"]);
  let first = true;
  t.net.at.set(A, async (req, key) => {
    if (new URL(req.url).pathname === "/v1/stray") return json({}, 401);
    if (key !== "key-a" || !first) return good(req, key);
    first = false;
    await slow.shut;
    return json({}, 401);
  });
  await t.connection.fetch("/v1/stray");
  await settle();
  // Meanwhile the entry is gone from the Keychain, and the person types the same key again. It works.
  t.keys.delete(A);
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: A });
  await t.connection.act({ do: "key", server: A, key: "key-a" });
  expect(t.see().at).toBe("in");
  slow.open();
  await settle();
  expect(t.keys.get(A)).toBe("key-a");
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
});

test("one stray 401 reaches the app as it is, is not sent again, and costs no key", async () => {
  const t = await openedOnA();
  t.net.at.set(A, stray());
  const { open } = t.see();
  const answer = await t.connection.fetch("/v1/stray", { method: "POST", body: "x" });
  expect([answer.status, await answer.json()]).toEqual([401, { error: "ask the owner" }]);
  await settle();
  expect(t.net.asked.filter((a) => a.path === "/v1/stray")).toHaveLength(1);
  expect(checks(t)).toBe(2);
  expect(t.see()).toMatchObject({ at: "in", open, problem: null, trying: false });
  expect(t.keys.get(A)).toBe("key-a");
  await t.connection.close();
  const next = createConnection(t.options);
  await next.start();
  expect(next.view().at).toBe("in");
});

test("a 401 whose check gets no answer, or trouble, costs no key: the server is away until it answers", async () => {
  const fails: Array<[Answer, string]> = [
    [() => Promise.reject(new Error("reset")), "no-answer"],
    [() => json({}, 503), "trouble"],
    [() => new Response("<h1>Hotel</h1>"), "not-it"],
  ];
  for (const [fail, problem] of fails) {
    const t = await openedOnA();
    const { open } = t.see();
    t.net.at.set(A, (req, key) => (new URL(req.url).pathname === "/v1/stray" ? json({}, 401) : fail(req, key)));
    await t.connection.fetch("/v1/stray");
    await settle();
    expect(t.see()).toMatchObject({ at: "away", problem, open });
    expect(t.keys.get(A)).toBe("key-a");
    t.net.at.set(A, server(["key-a"]));
    await t.time.pass(20_000);
    expect(t.see()).toMatchObject({ at: "in", open });
  }
});

test("many 401s at once lead to one check", async () => {
  const t = await openedOnA();
  const slow = gate();
  t.net.at.set(A, async (req, key) => {
    if (new URL(req.url).pathname === "/v1/notes") await slow.shut;
    return stray()(req, key);
  });
  await Promise.all(Array.from({ length: 50 }, () => t.connection.fetch("/v1/stray")));
  slow.open();
  await t.time.pass(4000);
  expect(checks(t)).toBe(2);
  expect(t.see().at).toBe("in");
});

test("a route that says 401 forever leads to a check now and then, and a key taken back meanwhile is still noticed", async () => {
  const t = await openedOnA();
  t.net.at.set(A, stray());
  for (let second = 0; second < 300; second++) {
    await t.connection.fetch("/v1/stray");
    await t.time.pass(1000);
  }
  expect(checks(t) - 1).toBeGreaterThan(1);
  expect(checks(t) - 1).toBeLessThanOrEqual(10);
  expect(t.see().at).toBe("in");
  t.net.at.set(A, stray(["another"]));
  for (let second = 0; second < 31 && t.see().at === "in"; second++) {
    await t.connection.fetch("/v1/stray").catch(() => {});
    await t.time.pass(1000);
  }
  expect(t.see()).toMatchObject({ at: "key", problem: "taken-back", open: null });
}, 30_000);

test("a stray 401 in the background doesn't disturb what the person is choosing", async () => {
  const t = await openedOnA();
  t.net.at.set(A, stray());
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: B });
  const before = t.see();
  await t.connection.fetch("/v1/stray");
  await settle();
  expect(t.see()).toEqual(before);
  expect(before).toMatchObject({ at: "choosing", problem: "no-answer", open: { server: { id: A } } });
});

test("a check that belongs to a session that has ended says nothing about the next one", async () => {
  const t = await openedOnA();
  const slow = gate();
  t.net.at.set(A, async (req, key) => {
    if (new URL(req.url).pathname === "/v1/stray") return json({}, 401);
    if (key === "key-a") await slow.shut;
    return server(["newer"])(req, key);
  });
  t.net.at.set(B, server());
  await t.connection.fetch("/v1/stray");
  await settle();
  expect(checks(t)).toBe(2);
  await t.connection.act({ do: "address", address: B });
  t.keys.set(A, "newer");
  await t.connection.act({ do: "address", address: A });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  slow.open();
  await settle();
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  expect(t.keys.get(A)).toBe("newer");
});

test("a server that wanted no key and now does is asked about", async () => {
  const t = setUp({ last: last() });
  t.net.at.set(A, server());
  await t.connection.start();
  expect(t.see().at).toBe("in");
  t.net.at.set(A, server(["key-a"]));
  expect((await t.connection.fetch("/v1/notes")).status).toBe(401);
  await settle();
  expect(t.see()).toMatchObject({ at: "key", server: { id: A }, problem: null, open: null });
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
  const t = setUp();
  t.connection.watch((v) => seen.push(v.at));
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

const C = "http://office.lan:4400";
const found = (id: string, name = ""): Found => ({ id, name, leadsTo: [] });

/** A network whose search a test answers, one search at a time. */
function searchable() {
  const s = {
    servers: [] as Found[],
    failed: false,
    count: 0,
    held: null as Promise<void> | null,
    hints: [] as string[],
    search: async (hints: string[], heard: (servers: Found[]) => void) => {
      s.count++;
      s.hints = hints;
      heard(s.servers.slice(0, 1));
      await s.held;
      return { servers: s.servers, failed: s.failed };
    },
  };
  return s;
}

test("the list keeps its order while servers come and go", async () => {
  const s = searchable();
  const t = setUp({ search: s.search });
  s.servers = [found(A, "attic"), found(B, "basil")];
  t.connection.start();
  await settle();
  const ids = () => t.see().found.map((f) => f.id);
  expect(ids()).toEqual([A, B]);
  expect(t.see().search).toBe("done");
  // One goes, one comes in before it, and one changes its name.
  s.servers = [found(C, "office"), found(B, "basil 2")];
  for (let i = 0; i < 3; i++) await t.time.pass(10_000);
  expect(t.see().found).toEqual([
    { id: A, name: "attic", address: "attic.local", quiet: true },
    { id: B, name: "basil 2", address: "basil.lan" },
    { id: C, name: "office", address: "office.lan" },
  ]);
  s.servers = [found(A, "attic")];
  await t.time.pass(10_000);
  expect(t.see().found[0]).toEqual({ id: A, name: "attic", address: "attic.local" });
  // Seen anew, the list holds only what is there.
  s.servers = [found(B, "basil")];
  for (let i = 0; i < 3; i++) await t.time.pass(10_000);
  await t.connection.act({ do: "choose" });
  expect(ids()).toEqual([A, B, C]);
  t.net.at.set(B, server());
  await t.connection.act({ do: "connect", server: B });
  await t.connection.act({ do: "choose" });
  expect(ids()).toEqual([B]);
});

test("a search that fails is not one that finds nothing, and takes nothing away", async () => {
  const s = searchable();
  const t = setUp({ search: s.search });
  s.failed = true;
  t.connection.start();
  await settle();
  expect(t.see()).toMatchObject({ search: "failed", found: [] });
  s.failed = false;
  await t.time.pass(4000);
  expect(t.see()).toMatchObject({ search: "done", found: [] });
  s.servers = [found(A)];
  await t.time.pass(4000);
  s.servers = [];
  s.failed = true;
  await t.time.pass(60_000);
  expect(t.see()).toMatchObject({ search: "failed", found: [{ id: A }] });
  expect(t.see().found[0]!.quiet).toBeUndefined();
  const broken = setUp({ search: () => Promise.reject(new Error("no network")) });
  broken.connection.start();
  await settle();
  expect(broken.see().search).toBe("failed");
});

test("a search that never ends counts as failed, and doesn't stop the next one", async () => {
  const s = searchable();
  s.held = new Promise(() => {});
  const t = setUp({ search: s.search });
  t.connection.start();
  await t.time.pass(30_000);
  expect(t.see().search).toBe("failed");
  s.held = null;
  s.servers = [found(A)];
  await t.time.pass(30_000);
  expect(t.see()).toMatchObject({ search: "done", found: [{ id: A }] });
});

test("nothing is searched for while a server is open, and a search still under way doesn't disturb it", async () => {
  const s = searchable();
  const slow = gate();
  s.held = slow.shut;
  s.servers = [found(A), found(B)];
  const t = setUp({ search: s.search });
  t.net.at.set(A, server());
  t.connection.start();
  await settle();
  expect(t.see().found).toHaveLength(1);
  await t.connection.act({ do: "connect", server: A });
  s.failed = true;
  s.servers = [];
  slow.open();
  await settle();
  await t.time.pass(120_000);
  expect(t.see()).toMatchObject({ at: "in", problem: null, open: { server: { id: A } } });
  expect(s.count).toBe(1);
});

test("the server used last is looked for where it was", async () => {
  const s = searchable();
  const t = setUp({ last: last(), search: s.search });
  t.connection.start();
  await settle();
  expect(s.count).toBe(0);
  await t.connection.act({ do: "choose" });
  expect(s.hints).toEqual([A]);
});

test("another server that offers itself under the same name gets nothing of the one that is away", async () => {
  const s = searchable();
  const t = await openedOnA({ search: s.search });
  t.net.at.delete(A);
  t.net.at.set(B, server(["key-b"], { name: "Attic" }));
  s.servers = [found(B, "Attic")];
  await expect(t.connection.fetch("/v1/notes")).rejects.toThrow();
  await t.time.pass(600_000);
  expect(t.see()).toMatchObject({ at: "away", server: { id: A }, open: { server: { id: A } } });
  await t.connection.act({ do: "choose" });
  await t.time.pass(60_000);
  expect(t.see().at).toBe("choosing");
  await t.connection.act({ do: "connect", server: B });
  // It is asked about as a server nobody has a key for, and A is still the one that is open.
  expect(t.see()).toMatchObject({ at: "key", server: { id: B, name: "Attic", address: "basil.lan" }, open: { server: { id: A } } });
  expect(t.see().answeredAt).toBeUndefined();
  expect(t.net.sentTo("key-a")).toEqual([A]);
  await t.connection.act({ do: "key", server: B, key: "key-b" });
  expect(t.see().open!.server.id).toBe(B);
  expect(t.net.sentTo("key-b")).toEqual([B]);
});

test("a server that isn't in the list can't be pressed", async () => {
  const s = searchable();
  const t = setUp({ search: s.search });
  t.net.at.set(B, server());
  t.connection.start();
  await settle();
  await t.connection.act({ do: "connect", server: B });
  expect(t.see()).toMatchObject({ at: "choosing", trying: false });
  expect(t.net.asked).toEqual([]);
});

test("plain http outside the network isn't listed", async () => {
  const s = searchable();
  s.servers = [found("http://notes.example.com:4400", "ours"), found("https://safe.example.com", "safe")];
  const t = setUp({ search: s.search });
  await t.connection.start();
  await settle();
  expect(t.see().found).toEqual([{ id: "https://safe.example.com", name: "safe", address: "https://safe.example.com" }]);
});

test("a server used last over plain http outside the network is asked nothing, and is said to be why", async () => {
  const out = "http://notes.example.com:4400";
  const s = searchable();
  s.servers = [found(out, "ours")];
  const t = setUp({ last: last(out), keys: { [out]: "key-out" }, search: s.search });
  t.net.at.set(out, server(["key-out"]));
  t.net.at.set("https://notes.example.com", server(["key-new"]));
  await t.connection.start();
  await t.time.pass(60_000);
  expect(t.see()).toMatchObject({ at: "choosing", server: null, problem: "plain-http", unused: out, back: false, found: [] });
  expect(s.hints).toEqual([]);
  expect(t.net.asked).toEqual([]);
  // Nothing is lost until something else has worked, and that is only opened with a key of its own.
  await t.connection.act({ do: "address", address: "https://notes.example.com" });
  expect(t.see()).toMatchObject({ at: "key", server: { id: "https://notes.example.com" }, problem: null });
  expect(t.see().unused).toBeUndefined();
  expect([t.store.last, t.keys.get(out)]).toEqual([last(out), "key-out"]);
  await t.connection.act({ do: "key", server: "https://notes.example.com", key: "key-new" });
  expect(t.store.last?.server?.id).toBe("https://notes.example.com");
  expect(t.net.sentTo("key-out")).toEqual([]);
  expect(t.net.asked.some((a) => a.origin === out)).toBe(false);
});

test("the address that isn't used is shown without what it carried", async () => {
  const t = setUp({ last: last("http://me:secret@attic.local:4400") });
  await t.connection.start();
  expect(t.see()).toMatchObject({ at: "choosing", problem: "address" });
  expect(JSON.stringify(t.see())).not.toContain("secret");
});

const HERE = "http://127.0.0.1:4777";

/** Data on this Mac, with a server of its own that a test starts and stops. */
function thisMac(net: ReturnType<typeof network>, o: { has?: boolean } = {}) {
  const mac = { has: o.has ?? false, runs: 0, opened: [] as boolean[], closed: 0, asks: null as Question | null, fails: "", secret: "made-here" };
  const way: Way = {
    id: "mac",
    label: "Use this Mac",
    about: "Keep notes on this Mac.",
    has: async () => mac.has,
    open: async ({ existing, ask, say }) => {
      mac.opened.push(existing);
      say("Starting.");
      if (mac.asks && (await ask(mac.asks)).answer === "no") return null;
      if (mac.fails) throw new Error(mac.fails);
      mac.has = true;
      mac.runs++;
      net.at.set(HERE, server([mac.secret]));
      return { address: HERE, key: mac.secret };
    },
    close: async () => {
      mac.closed++;
      net.at.delete(HERE);
    },
  };
  return { mac, way };
}

function setUpHere(o: Parameters<typeof setUp>[0] & { has?: boolean } = {}) {
  const ways: Way[] = [];
  const { has, ...more } = o;
  const t = setUp({ ways, ...more });
  const { mac, way } = thisMac(t.net, { has: has ?? false });
  ways.push(way);
  return { ...t, mac };
}

test("this Mac can be used, and is what opens at the next launch", async () => {
  const t = setUpHere();
  t.connection.start();
  await settle();
  expect(t.see().ways).toEqual([{ id: "mac", label: "Use this Mac", about: "Keep notes on this Mac.", button: "Set up" }]);
  await t.connection.act({ do: "way", way: "mac" });
  expect(t.see()).toMatchObject({ at: "in", open: { server: { name: "This Mac" } } });
  expect(t.store.last).toMatchObject({ way: "mac" });
  expect(t.keys.size).toBe(0);
  expect((await t.connection.fetch("/v1/notes")).ok).toBe(true);
  await t.connection.close();
  expect(t.mac.closed).toBe(1);

  const next = setUpHere({ last: t.store.last, has: true });
  next.connection.start();
  expect(next.see()).toMatchObject({ at: "opening", server: { name: "This Mac" } });
  await settle();
  expect(next.see().at).toBe("in");
  expect(next.mac.opened).toEqual([true]);
});

test("data that is already on this Mac is offered, and never started anew", async () => {
  const t = setUpHere({ has: true });
  t.connection.start();
  await settle();
  expect(t.see().ways).toEqual([{ id: "mac", label: "Use this Mac", about: "Open the data that is already here.", button: "Open" }]);
  await t.connection.act({ do: "way", way: "mac" });
  expect(t.mac.opened).toEqual([true]);
  // It came to be after the list was drawn: what counts is what is there when it is pressed.
  const late = setUpHere();
  late.connection.start();
  await settle();
  late.mac.has = true;
  await late.connection.act({ do: "way", way: "mac" });
  expect(late.mac.opened).toEqual([true]);
});

test("a way in can ask first, and only its own question is answered", async () => {
  const t = setUpHere();
  t.mac.asks = { text: "Keep a copy?", answers: [{ id: "yes", label: "Keep it" }, { id: "no", label: "Leave" }] };
  t.connection.start();
  await settle();
  void t.connection.act({ do: "way", way: "mac" });
  await settle();
  const first = t.see().question!;
  expect(t.see()).toMatchObject({ at: "asking", trying: false, back: true, question: { text: "Keep a copy?" } });
  await t.connection.act({ do: "answer", question: first.id, answer: "no" });
  await settle();
  expect(t.see()).toMatchObject({ at: "choosing", problem: null, trying: false });
  void t.connection.act({ do: "way", way: "mac" });
  await settle();
  // A window that still shows the question before.
  await t.connection.act({ do: "answer", question: first.id, answer: "yes" });
  expect(t.see().at).toBe("asking");
  await t.connection.act({ do: "answer", question: t.see().question!.id, answer: "yes" });
  await settle();
  expect(t.see().at).toBe("in");
});

test("a way in that fails says why in the app's words, and isn't tried again by itself", async () => {
  const t = setUpHere({ last: { way: "mac" }, has: true });
  t.mac.fails = "The disk is full.";
  t.connection.start();
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "way", said: "The disk is full." });
  await t.time.pass(600_000);
  expect(t.mac.opened).toHaveLength(1);
  t.mac.fails = "";
  await t.connection.act({ do: "again" });
  expect(t.see()).toMatchObject({ at: "in", problem: null });
  expect(t.see().said).toBeUndefined();
});

test("the server on this Mac is started again when it stopped, and closed once another works", async () => {
  const t = setUpHere();
  t.connection.start();
  await t.connection.act({ do: "way", way: "mac" });
  t.net.at.delete(HERE);
  t.mac.secret = "made-again";
  await expect(t.connection.fetch("/v1/notes")).rejects.toThrow();
  await settle();
  expect(t.see().at).toBe("in");
  expect(t.mac.runs).toBe(2);
  await t.connection.act({ do: "choose" });
  await t.connection.act({ do: "address", address: B });
  expect(t.mac.closed).toBe(0);
  t.net.at.set(B, server());
  await t.connection.act({ do: "address", address: B });
  expect(t.see().open!.server.id).toBe(B);
  expect(t.mac.closed).toBe(1);
  expect(t.net.sentTo("made-again")).toEqual([HERE]);
});

test("going another way while this Mac starts closes it again", async () => {
  const t = setUpHere();
  t.mac.asks = { text: "Sure?", answers: [{ id: "yes", label: "Yes" }] };
  t.net.at.set(B, server());
  t.connection.start();
  await settle();
  const starting = t.connection.act({ do: "way", way: "mac" });
  await settle();
  await t.connection.act({ do: "back" });
  expect(t.see().at).toBe("choosing");
  await t.connection.act({ do: "address", address: B });
  await starting;
  expect(t.see().open!.server.id).toBe(B);
  expect(t.mac.runs).toBe(0);
  expect(t.mac.closed).toBeGreaterThan(0);
});

test("someone who is signed in today stays signed in, once and for that server only", async () => {
  let asked = 0;
  const before = async () => (asked++, { last: { server: { id: A, name: "" } }, key: "key-a" });
  const t = setUp({ last: undefined, before });
  t.net.at.set(A, server(["key-a"]));
  t.net.at.set(B, server(["key-b"]));
  await t.connection.start();
  expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A, name: "attic" } } });
  expect(t.keys.get(A)).toBe("key-a");
  await t.connection.act({ do: "address", address: B });
  await t.connection.act({ do: "key", server: B, key: "key-b" });
  // The next launch doesn't ask what was before: the old key can't become B's.
  const next = createConnection({ ...t.options, before });
  await next.start();
  expect(asked).toBe(1);
  expect(next.view().open!.server.id).toBe(B);
  expect(t.net.sentTo("key-a")).toEqual([A]);
  await next.act({ do: "sign-out" });
  const later = createConnection({ ...t.options, before });
  await later.start();
  expect([later.view().at, asked]).toEqual(["choosing", 1]);
});

test("an address from before counts as it is, and one that is none is left out", async () => {
  const slash = setUp({ last: undefined, before: async () => ({ last: { server: { id: `${A}/`, name: "" } }, key: "key-a" }) });
  slash.net.at.set(A, server(["key-a"]));
  await slash.connection.start();
  expect(slash.see().open!.server.id).toBe(A);
  for (const last of [{ server: { id: "", name: "" } }, { way: "gone" }]) {
    const none = setUp({ last: undefined, before: async () => ({ last, key: "key-a" }) });
    await none.connection.start();
    expect(none.see()).toMatchObject({ at: "choosing", back: false });
  }
});

test("a kept address may have a slash or a path at the end", async () => {
  for (const id of [`${A}/`, `${A}/notes/?all=1`]) {
    const t = setUp({ last: last(id), keys: { [A]: "key-a" } });
    t.net.at.set(A, server(["key-a"]));
    await t.connection.start();
    expect(t.see()).toMatchObject({ at: "in", open: { server: { id: A } } });
  }
});

test("a key from before never replaces one that is kept already", async () => {
  // The settings couldn't be saved, so what was before is asked for again.
  const t = setUp({ last: undefined, keys: { [A]: "key-a" }, before: async () => ({ last: { server: { id: A, name: "" } }, key: "old" }) });
  t.net.at.set(A, server(["key-a", "old"]));
  await t.connection.start();
  expect(t.see().at).toBe("in");
  expect(t.keys.get(A)).toBe("key-a");
  expect(t.net.sentTo("old")).toEqual([]);
});

test("a Keychain that is slow with the key from before doesn't put it over a newer one", async () => {
  const slow = gate();
  const t = setUp({ last: undefined, before: async () => ({ last: { server: { id: A, name: "" } }, key: "old" }) });
  const { keys } = t.options;
  const c = createConnection({ ...t.options, keys: { ...keys, set: async (id, key) => (key === "old" && (await slow.shut), keys.set(id, key)) } });
  t.net.at.set(A, server(["key-a"]));
  void c.start();
  await settle();
  // The person doesn't wait for it: the old key is refused, and another one is typed.
  void c.act({ do: "address", address: A });
  await settle();
  expect(c.view()).toMatchObject({ at: "key", server: { id: A } });
  const typing = c.act({ do: "key", server: A, key: "key-a" });
  await settle();
  slow.open();
  await typing;
  await settle();
  expect(c.view().at).toBe("in");
  expect(t.keys.get(A)).toBe("key-a");
});

test("a server that is away at the first launch still has its key from before", async () => {
  const before = async () => ({ last: { server: { id: A, name: "" } }, key: "key-a" });
  const t = setUp({ last: undefined, before });
  await t.connection.start();
  expect(t.see()).toMatchObject({ at: "away", server: { id: A } });
  t.net.at.set(A, server(["key-a"]));
  await t.time.pass(20_000);
  expect(t.see().at).toBe("in");
});

test("what was before is asked for until something has worked, also after quitting while its server is away", async () => {
  let key: string | null = null;
  const before = async () => ({ last: { server: { id: A, name: "" } }, key });
  const t = setUp({ last: undefined, before });
  await t.connection.start();
  expect(t.see().at).toBe("away");
  await t.connection.close();
  expect(t.store.last).toBeUndefined();
  // The app couldn't read its old key the first time.
  key = "key-a";
  t.net.at.set(A, server(["key-a"]));
  const next = createConnection({ ...t.options, before });
  await next.start();
  expect(next.view().at).toBe("in");
  await next.close();
  expect(t.store.last).toMatchObject({ server: { id: A } });
});

test("a key from before that the Keychain won't take is used, and tried again at the next launch", async () => {
  const before = async () => ({ last: { server: { id: A, name: "" } }, key: "key-a" });
  const t = setUp({ last: undefined, before });
  let locked = true;
  const { keys } = t.options;
  const picky = { ...keys, set: async (id: string, key: string) => !locked && keys.set(id, key) };
  t.net.at.set(A, server(["key-a"]));
  const c = createConnection({ ...t.options, keys: picky });
  await c.start();
  expect(c.view().at).toBe("in");
  expect(t.store.last).toBeUndefined();
  locked = false;
  const next = createConnection({ ...t.options, keys: picky });
  await next.start();
  expect(next.view().at).toBe("in");
  expect(t.keys.get(A)).toBe("key-a");
  expect(t.store.last).toMatchObject({ server: { id: A } });
});

test("a disk that refuses doesn't keep a server from opening", async () => {
  const t = setUp({ store: { load: () => null, save: () => { throw new Error("full"); } } });
  t.net.at.set(A, server());
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  expect(t.see().at).toBe("in");
});

test("a request that takes long has the server looked at, and goes on when that answers", async () => {
  const t = await openedOnA();
  const slow = gate();
  const good = server(["key-a"]);
  t.net.at.set(A, async (req, key) => (new URL(req.url).pathname === "/v1/slow" ? (await slow.shut, json("done")) : good(req, key)));
  const asked = t.connection.fetch("/v1/slow");
  await t.time.pass(20_000);
  expect(t.see()).toMatchObject({ at: "in", trying: false });
  slow.open();
  expect(await (await asked).json()).toBe("done");
  // A server that takes a request and never says anything.
  t.net.at.set(A, () => new Promise(() => {}));
  void t.connection.fetch("/v1/notes").catch(() => {});
  await t.time.pass(20_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", open: { server: { id: A } } });
});

test("a server that goes while the app asks nothing is noticed, and how old the page is stays true", async () => {
  const t = await openedOnA();
  const { open, answeredAt } = t.see();
  const before = t.net.asked.length;
  await t.time.pass(5 * 60_000);
  expect(t.see()).toMatchObject({ at: "in", answeredAt }); // It was asked whether it is there. Nothing was read.
  const asked = t.net.asked.length - before;
  expect(asked).toBeGreaterThan(5);
  expect(asked).toBeLessThan(25);
  t.net.at.delete(A);
  await t.time.pass(20_000);
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer", open, answeredAt });
  t.net.at.set(A, server(["key-a"]));
  await t.time.pass(20_000);
  expect(t.see()).toMatchObject({ at: "in", open });
  // The time counts from the last word, whenever that was.
  await t.time.pass(1000);
  await t.connection.fetch("/v1/notes");
  t.net.at.delete(A);
  await t.time.pass(16_000);
  expect(t.see().at).toBe("away");
  t.net.at.set(A, server(["key-a"]));
  await t.time.pass(20_000);
  expect(t.see().at).toBe("in");
  // One that takes the question and says nothing, as one does whose computer sleeps.
  t.net.at.set(A, () => new Promise(() => {}));
  await t.time.pass(25_000);
  expect(t.see().at).toBe("away");
});

test("a key that is taken back while the app asks nothing is noticed too", async () => {
  const t = await openedOnA();
  t.net.at.set(A, server(["key-new"]));
  await t.time.pass(20_000);
  expect(t.see()).toMatchObject({ at: "key", problem: "taken-back", open: null });
});

test("a server that is heard isn't asked whether it is there, and one whose answer breaks off is looked at", async () => {
  const t = await openedOnA();
  const good = server(["key-a"]);
  let to!: ReadableStreamDefaultController<Uint8Array>;
  t.net.at.set(A, (req, key) => (new URL(req.url).pathname === "/v1/events" ? new Response(new ReadableStream<Uint8Array>({ start: (c) => void (to = c) })) : good(req, key)));
  const events = (await t.connection.fetch("/v1/events")).body!.getReader();
  const count = t.net.asked.length;
  for (let i = 0; i < 12; i += 1) {
    to.enqueue(new TextEncoder().encode("."));
    await events.read();
    await t.time.pass(10_000);
  }
  expect(t.net.asked.length).toBe(count);
  t.net.at.delete(A);
  to.error(new Error("The socket was closed"));
  await expect(events.read()).rejects.toThrow();
  await settle();
  expect(t.see()).toMatchObject({ at: "away", problem: "no-answer" });
});

test("a request the app itself gave up on says nothing about the server", async () => {
  const t = await openedOnA();
  const over = new AbortController();
  const good = server(["key-a"]);
  t.net.at.set(A, (req, key) => (new URL(req.url).pathname === "/v1/slow" ? new Promise(() => {}) : good(req, key)));
  const asked = t.connection.fetch("/v1/slow", { signal: over.signal }).catch(() => "left");
  const count = t.net.asked.length;
  over.abort();
  expect(await asked).toBe("left");
  await settle();
  expect(t.net.asked.length).toBe(count);
  expect(t.see().at).toBe("in");
});

test("a server may say with a 200 that a key allows too little", async () => {
  const t = setUp({ check: async (ask) => { const me = (await ask("/v1/me")) as { access?: string } | null; return me?.access === "owner" || (me?.access ? "too-little" : false); } });
  t.net.at.set(A, (_, key) => (key ? json({ access: key === "mine" ? "owner" : "read" }) : json({}, 401)));
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  await t.connection.act({ do: "key", server: A, key: "theirs" });
  expect(t.see()).toMatchObject({ at: "key", problem: "too-little" });
  expect(t.keys.size).toBe(0);
  await t.connection.act({ do: "key", server: A, key: "mine" });
  expect(t.see().at).toBe("in");
});

test("a locked Keychain isn't knocked at again and again", async () => {
  let knocks = 0;
  const t = setUp({ last: last() });
  const c = createConnection({ ...t.options, keys: { ...t.options.keys, get: async () => { knocks++; throw new Error("locked"); } } });
  t.net.at.set(A, server(["key-a"]));
  await c.start();
  await t.time.pass(600_000);
  expect([c.view().problem, knocks]).toEqual(["keychain", 1]);
});

test("what can't be sent as a key is a wrong one, and is not sent", async () => {
  const t = setUp();
  t.net.at.set(A, server(["key-a"]));
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  for (const key of ["\u043a\u043b\u044e\u0447", "two\nlines"]) {
    await t.connection.act({ do: "key", server: A, key });
    expect(t.see()).toMatchObject({ at: "key", problem: "wrong-key" });
  }
  expect(t.net.asked.filter((a) => a.key).map((a) => a.key)).toEqual([]);
});

test("a window that can't be told doesn't keep the others from hearing", async () => {
  const t = setUp();
  const quiet = console.error;
  console.error = () => {};
  const seen: string[] = [];
  let first = true;
  t.connection.watch(() => {
    if (!first) throw new Error("closed");
    first = false;
  });
  t.connection.watch((v) => seen.push(v.at));
  t.net.at.set(A, server());
  await t.connection.start();
  await t.connection.act({ do: "address", address: A });
  console.error = quiet;
  expect(seen.at(-1)).toBe("in");
});

test("a kept key that is refused at launch, or allows too little, is asked for and not tried again", async () => {
  for (const [accepts, problem, stays] of [[server(["another"]), "taken-back", false], [server(["another"], { readers: ["key-a"] }), "too-little", true]] as const) {
    const t = setUp({ last: last(), keys: { [A]: "key-a" } });
    t.net.at.set(A, accepts);
    await t.connection.start();
    expect(t.see()).toMatchObject({ at: "key", server: { id: A }, problem, trying: false });
    // One that is right is kept: it may be allowed more by the next launch.
    expect(t.keys.has(A)).toBe(stays);
    const asked = t.net.asked.length;
    await t.time.pass(600_000);
    expect(t.net.asked.length).toBe(asked);
    expect(t.net.asked.filter((a) => a.key === "key-a")).toHaveLength(1);
  }
});
