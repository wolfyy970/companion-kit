import { expect, test } from "bun:test";
import { createConnection, type LastServer, type OpenAction, type OpenView } from "../src/connection/index.js";
import type { Found } from "../src/discovery/index.js";
import { json, madeUpTime, memoryKeys, memoryStore, network, server, settle, type Answer } from "./made-up-network.js";

const sites = ["attic", "basil", "percy", "cellar"].map((name) => ({ name, id: `http://${name}.lan:4400`, key: `key-of-${name}` }));
type Site = (typeof sites)[number];
const check = async (ask: (path: string) => Promise<unknown>) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes);

/** A small generator, so that a run that goes wrong can be run again. */
function dice(seed: number) {
  let s = seed;
  const roll = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { roll, one: <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]! };
}

/** Every way for a server to be there, not to be there, and to talk nonsense. */
function moods(site: Site, time: ReturnType<typeof madeUpTime>, roll: () => number): Array<Answer | null> {
  const good = server([site.key], { name: "Notes" }); // They all call themselves the same.
  const later = (ms: number) => new Promise<void>((r) => void time.after(ms, r));
  return [
    good,
    good,
    good,
    null,
    server([`another-${site.name}`]),
    async (req, key) => (await later(roll() * 9000), good(req, key)),
    () => new Promise(() => {}),
    () => new Response("<h1>Welcome to the hotel</h1>", { headers: { "content-type": "text/html" } }),
    () => new Response(null, { status: 302, headers: { location: `${sites[Math.floor(roll() * sites.length)]!.id}/v1/notes` } }),
    () => json({ error: "broken" }, 503),
    () => json({ notes: "none" }),
    () => json(null, 403),
    () => new Response(new ReadableStream({ pull: () => Promise.reject(new Error("cut off")) })),
  ];
}

/** ATTACKS=40 tries that many, and longer ones. */
const attacks = Number(process.env.ATTACKS ?? 3);
const steps = process.env.ATTACKS ? 400 : 120;

for (let seed = 1; seed <= attacks; seed++) {
  test(`whatever the network and two windows do, a server gets its own key and nothing opens unchosen (${seed})`, async () => {
    const { roll, one } = dice(seed * 7919);
    const net = network();
    const time = madeUpTime();
    const { keys } = memoryKeys({ [sites[0]!.id]: sites[0]!.key });
    const saved: LastServer[] = [];
    const store = memoryStore({ server: { id: sites[0]!.id, name: "attic" } });
    const worked = new Set([sites[0]!.id]);
    const connection = createConnection({
      defaultPort: 4400,
      store: { load: store.load, save: (last) => (last && saved.push(structuredClone(last)), store.save(last)) },
      keys,
      check,
      time,
      fetch: async (url, init) => {
        const answer = await net.fetch(url, init);
        const site = sites.find((s) => url.startsWith(s.id))!;
        if (answer.ok && new Headers(init?.headers).get("authorization") === `Bearer ${site.key}`) worked.add(site.id);
        return answer;
      },
      search: async () => {
        if (roll() < 0.2) throw new Error("no network");
        const servers: Found[] = sites.filter((s) => net.at.has(s.id)).map((s) => ({ id: s.id, name: "Notes", origins: [s.id] }));
        return { servers: roll() < 0.5 ? servers : servers.reverse(), failed: roll() < 0.2 };
      },
    });

    /** The one the person last asked for. Only that may open. */
    let wanted: string | null = sites[0]!.id;
    let turn = 0;
    const wrong: string[] = [];
    let step = 0;
    const must = (holds: boolean, what: string) => void (holds || wrong.push(`step ${step}: ${what}`));
    const order = new Map<string, number>();
    const look = (view: OpenView) => {
      must(!JSON.stringify(view).includes("key-of-"), "a key is in the view");
      if (view.open && view.open.turn !== turn) {
        turn = view.open.turn;
        must(view.open.server.id === wanted, `${view.open.server.id} opened, not ${wanted}`);
        must(worked.has(view.open.server.id), `${view.open.server.id} opened without letting us in`);
      }
      must(view.at !== "in" || view.open !== null, "in, with nothing open");
      must(view.problem !== "taken-back" || view.open?.server.id !== view.server?.id, "still shown after its key was refused");
      // Servers that stay in the list stay in the same order.
      if (view.at === "choosing") {
        const places = view.found.map((f) => order.get(f.id)).filter((n) => n !== undefined);
        must(places.every((n, i) => i === 0 || n > places[i - 1]!), "the list changed its order");
      }
      order.clear();
      if (view.at === "choosing") view.found.forEach((f, i) => order.set(f.id, i));
    };
    connection.watch(look);
    void connection.start();

    let stale = connection.view(); // What the second window still shows.
    for (; step < steps; step++) {
      const site = one(sites);
      const mood = one(moods(site, time, roll));
      if (mood) net.at.set(site.id, mood);
      else net.at.delete(site.id);

      const seen = roll() < 0.3 ? stale : connection.view();
      const now = connection.view();
      const choices: OpenAction[] = [
        { do: "choose" },
        { do: "back" },
        { do: "again" },
        { do: "address", address: `${site.name}.lan` },
        ...seen.found.map((f) => ({ do: "connect" as const, server: f.id })),
        ...(seen.server ? [{ do: "key" as const, server: seen.server.id, key: sites.find((s) => s.id === seen.server!.id)!.key }] : []),
        ...(seen.server ? [{ do: "key" as const, server: seen.server.id, key: "mistyped" }] : []),
        ...(roll() < 0.05 ? [{ do: "sign-out" as const }] : []),
      ];
      const action = one(choices);
      // Often enough it goes well, so that there is something to lose.
      const about = action.do === "address" ? site.id : "server" in action ? action.server : null;
      if (about && roll() < 0.6) net.at.set(about, server([sites.find((s) => s.id === about)!.key], { name: "Notes" }));
      const last = store.last?.server?.id ?? null;
      if (action.do === "address") wanted = site.id;
      if (action.do === "connect" && now.at === "choosing" && now.found.some((f) => f.id === action.server)) wanted = action.server;
      if (action.do === "key" && now.at === "key" && now.server!.id === action.server) wanted = action.server;
      if (action.do === "again" && now.at === "away") wanted = last;
      if (action.do === "back" && last && (now.open || now.at === "choosing")) wanted = last;
      if (roll() < 0.6) stale = connection.view();
      void connection.act(action);
      if (roll() < 0.5) void connection.fetch("/v1/notes").then((r) => r.text()).catch(() => {});
      await (roll() < 0.4 ? settle() : time.pass(roll() * 20_000));
    }

    expect(wrong).toEqual([]);
    for (const site of sites) expect(net.sentTo(site.key).filter((id) => id !== site.id)).toEqual([]);
    for (const last of saved) expect(worked.has(last.server!.id)).toBe(true);
    // It came to something: servers were asked, and more than one was opened.
    expect(net.asked.length).toBeGreaterThan(steps / 4);
    expect(new Set(saved.map((last) => last.server!.id)).size).toBeGreaterThan(1);
    if (process.env.ATTACKS) console.log(`${seed}: ${net.asked.length} requests, ${saved.length} times open`);
    await connection.close();
    const { length } = net.asked;
    await time.pass(3_600_000);
    expect(net.asked.length).toBe(length);
  }, 60_000);
}

test("servers that come and go every second neither move the list nor fill it with the same one", async () => {
  const time = madeUpTime();
  let n = 0;
  const connection = createConnection({
    defaultPort: 4400,
    store: memoryStore(null),
    keys: memoryKeys().keys,
    check,
    time,
    fetch: network().fetch,
    search: async (_, heard) => {
      n++;
      const servers = sites.filter((_, i) => (n + i) % 2).map((s) => ({ id: s.id, name: s.name, origins: [s.id] }));
      for (const one of servers) heard([one]);
      return { servers, failed: false };
    },
  });
  let before: string[] = [];
  connection.watch(({ found }) => {
    const ids = found.map((f) => f.id);
    expect(ids.slice(0, before.length)).toEqual(before);
    before = ids;
  });
  await connection.start();
  await time.pass(600_000);
  expect(n).toBeGreaterThan(50);
  expect(before).toHaveLength(sites.length);
  await connection.close();
});
