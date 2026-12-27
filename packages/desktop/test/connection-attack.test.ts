import { expect, test } from "bun:test";
import { createConnection, type ConnectionOptions, type LastServer, type OpenAction, type OpenView } from "../src/connection/index.js";
import { json, lan, madeUpMac, madeUpTime, memoryKeys, memoryStore, network, server, settle, type Answer } from "./made-up-network.js";

const at = (host: string) => `http://${host}:4400`;
/** Every key says which address it was typed for, so that one that goes elsewhere gives itself away. */
const key = (id: string, kind = "good") => `key!${kind}!${id}`;
const typedFor = (sent: string) => sent.split("!")[2];

/** Real servers with a name and a number, a real one without a name, and false ones that claim to be the others. */
const real = [
  { host: "attic.lan", number: "192.168.1.10", name: "Attic" },
  { host: "basil.local", number: "192.168.1.11", name: "Basil" },
  { host: "office.lan", number: "192.168.1.12", name: "Office" },
  { host: "192.168.1.13", number: "192.168.1.13", name: "Cellar" },
];
const falseOnes = ["aaa.lan", "zzz.local", "192.168.1.66"];
const numbers = real.map((r) => r.number);
const sites = [...real.map(({ host }) => at(host)), ...numbers.slice(0, 2).map(at), ...falseOnes.map(at)];
/** Kept by an app at some time, and not to be asked anything: the first is there, and would take any key. */
const badAddresses = [at("notes.example.com"), "http://me:hidden@attic.lan:4400", "http://", "ftp://attic.lan"];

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

/** A server whose other routes all say 401, whatever the key is. */
const stray =
  (good: Answer): Answer =>
  (req, sent) =>
    new URL(req.url).pathname === "/v1/notes" ? good(req, sent) : json({ error: "ask the owner" }, 401);

/** Every way for a server to be there, not to be there, and to talk nonsense. Null when it isn't there. */
function mood(id: string, time: ReturnType<typeof madeUpTime>, { roll, one }: ReturnType<typeof dice>): Answer | null {
  const claims = !real.some((r) => at(r.host) === id || at(r.number) === id);
  const own = real.find((r) => at(r.host) === id || at(r.number) === id)?.name ?? "Nobody";
  const name = claims ? one([...real.map((r) => r.name), own]) : own;
  const says = { service: "notes", version: 1, name, ...(claims ? { host: one(real).host, port: 4400 } : {}) };
  const good = server([key(id), ...(roll() < 0.5 ? [key(id, "old")] : [])], { name, readers: [key(id, "old")] });
  const later = (ms: number) => new Promise<void>((r) => void time.after(ms, r));
  const does = one<Answer | null>([
    good,
    good,
    // It lets everybody in, or takes any key: what a false server would do.
    ...(claims ? [server([], { name }), (req, sent) => (sent ? json({ notes: [] }) : json({}, 401))] satisfies Answer[] : [good, good]),
    null,
    stray(good),
    stray(good),
    (req, sent) => (roll() < 0.3 && new URL(req.url).pathname !== "/v1/notes" ? json(null, 401) : good(req, sent)),
    server([`another`], { name }),
    async (req, sent) => (await later(roll() * 9000), good(req, sent)),
    () => new Promise(() => {}),
    () => new Response("<h1>Welcome to the hotel</h1>", { headers: { "content-type": "text/html" } }),
    () => new Response(null, { status: 302, headers: { location: `${one(sites)}/v1/notes` } }),
    () => json({ error: "broken" }, 503),
    () => json({ notes: "none" }),
    () => json(null, 403),
    () => new Response(new ReadableStream({ pull: () => Promise.reject(new Error("cut off")) })),
  ]);
  if (!does) return null;
  const saysSo = roll() < 0.9;
  return (req, sent) => (saysSo && new URL(req.url).pathname === "/.well-known/notes.json" ? json(says) : does(req, sent));
}

/** ATTACKS=40 tries that many, and longer ones. */
const attacks = Number(process.env.ATTACKS ?? 3);
const steps = process.env.ATTACKS ? 400 : 150;
/** What all of them together came across. */
const count = { opened: 0, stray: 0, refused: 0, falsePressed: 0, restarts: 0, unused: 0, namesDue: 0, typedAgain: 0 };
const everOpen = new Set<string>();

for (let seed = 1; seed <= attacks; seed++) {
  test(`whatever the network, false servers, old settings and two windows do, a key only goes where it was typed for (${seed})`, async () => {
    const chance = dice(seed * 7919);
    const { roll, one } = chance;
    const time = madeUpTime();
    const wrong: string[] = [];
    let step = 0;
    const must = (holds: boolean, what: string) => void (holds || wrong.push(`step ${step}: ${what}`));

    // The network, and what it saw.
    const net = network();
    const worked = new Set<string>();
    /** An address and a key that the app's check was refused with there. */
    const refused = new Set<string>();
    /** When an address and a key were last let in by the check, and last refused, in the order it happened. */
    let happened = 0;
    const letIn = new Map<string, number>();
    const turnedAway = new Map<string, number>();
    const said = new Map<string, Set<string>>();
    const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
      const { origin, pathname } = new URL(url);
      const answer = await net.fetch(url, init);
      const sent = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
      if (pathname === "/v1/notes" && answer.ok) worked.add(origin);
      if (pathname === "/v1/notes" && answer.ok && sent) letIn.set(`${origin} ${sent}`, ++happened);
      if (pathname === "/v1/notes" && answer.status === 401 && sent) {
        refused.add(`${origin} ${sent}`);
        turnedAway.set(`${origin} ${sent}`, ++happened);
      }
      if (pathname.startsWith("/.well-known/")) {
        const { name } = ((await answer.clone().json().catch(() => null)) ?? {}) as { name?: string };
        if (name) said.set(origin, (said.get(origin) ?? new Set()).add(name));
      }
      return answer;
    };
    net.at.set(badAddresses[0]!, server([], { name: "Attic" }));

    // The Keychain: it is slow or locked at times.
    const memory = memoryKeys({ [sites[0]!]: key(sites[0]!) });
    const kept = memory.map;
    const signedOut = new Set<string>();
    const slowly = async () => {
      if (roll() < 0.2) await new Promise<void>((r) => void time.after(roll() * 3000, r));
    };
    /** How many reads of an address are under way, and when the key that was typed for it last worked. */
    const reading = new Map<string, number>();
    const typed = new Map<string, number>();
    const keys: ConnectionOptions["keys"] = {
      get: async (id) => {
        reading.set(id, (reading.get(id) ?? 0) + 1);
        // Most of all when its key was just refused: then the same one may be typed again and let in meanwhile.
        await (connection.view().problem === "taken-back" && roll() < 0.5 ? new Promise<void>((r) => void time.after(roll() * 9000, r)) : slowly());
        reading.set(id, reading.get(id)! - 1);
        if (roll() < 0.03) throw new Error("locked");
        return memory.keys.get(id);
      },
      set: async (id, value) => {
        if (reading.get(id) && kept.get(id) === value) count.typedAgain++;
        typed.set(`${id} ${value}`, letIn.get(`${id} ${value}`) ?? 0);
        await slowly();
        if (roll() < 0.1) return false;
        must(typedFor(value) === id, `${value} is kept for ${id}`);
        must(value !== key(id, "old") || !kept.has(id) || kept.get(id) === value, `the key from before is put over another for ${id}`);
        return memory.keys.set(id, value);
      },
      delete: async (id) => {
        await slowly();
        must(!kept.has(id) || signedOut.has(id) || refused.has(`${id} ${kept.get(id)}`), `the key for ${id} is gone, and no check refused it`);
        const about = `${id} ${kept.get(id)}`;
        must(!kept.has(id) || signedOut.has(id) || (turnedAway.get(about) ?? 0) > (typed.get(about) ?? 0), `the key for ${id} is gone over a refusal from before it was typed again`);
        signedOut.delete(id);
        return memory.keys.delete(id);
      },
    };

    // The search is the kit's own. Names are given numbers anew, and a false one likes those of the others.
    const leads = new Map([["192.168.1.66", "192.168.1.66"]]);
    for (const { host, number } of real) leads.set(host, number).set(number, number);
    /** Names that answered in the last search the person saw the end of. */
    let due: string[] = [];
    const search: ConnectionOptions["search"] = async (hints, heard) => {
      must(hints.every((id) => sites.includes(id)), `${hints.join()} is looked for`);
      if (roll() < 0.1) throw new Error("no network");
      const asking = connection;
      const began = time.now();
      const answered: string[] = [];
      const noting: typeof fetch = async (url, init) => {
        const answer = await fetch(url, init);
        const body = url.endsWith("/.well-known/notes.json") ? ((await answer.clone().json().catch(() => null)) as { service?: string } | null) : null;
        if (body?.service === "notes" && /[a-z]/.test(new URL(url).hostname)) answered.push(new URL(url).origin);
        return answer;
      };
      const found = await lan({ fetch: noting }, sites, leads).search(hints, heard);
      // One that took too long, or that nobody waits for any more, isn't listened to.
      if (asking === connection && time.now() - began < 12_000 && connection.view().at === "choosing") due = answered;
      return { ...found, failed: roll() < 0.1 };
    };

    const store = memoryStore({ server: { id: sites[0]!, name: "attic" } });
    let before: ConnectionOptions["before"];
    const make = () =>
      createConnection({
        defaultPort: 4400,
        localNetwork: madeUpMac(),
        store: {
          load: store.load,
          save: (last) => {
            if (last) must(worked.has(last.server!.id), `${last.server!.id} is saved, and never worked`);
            store.save(last);
          },
        },
        keys,
        check,
        time,
        fetch,
        search,
        before: async () => before?.() ?? null,
      });
    let connection = make();

    /** The one the person last asked for. Only that may open. */
    let wanted: string | null = sites[0]!;
    /** The one that was open last, to go back to. */
    let last: string | null = sites[0]!;
    let turn = 0;
    const order = new Map<string, number>();
    const look = (view: OpenView) => {
      must(!/key!|hidden/.test(JSON.stringify(view)), "a key is in the view");
      if (view.open && view.open.turn !== turn) {
        turn = view.open.turn;
        last = view.open.server.id;
        count.opened++;
        everOpen.add(last);
        must(last === wanted, `${last} opened, not ${wanted}`);
        must(worked.has(last), `${last} opened without letting us in`);
      }
      must(view.at !== "in" || view.open !== null, "in, with nothing open");
      must(view.problem !== "taken-back" || view.open?.server.id !== view.server?.id, "still shown after its key was refused");
      must(view.problem !== "taken-back" || [...refused].some((r) => r.startsWith(`${view.server!.id} `)), `${view.server?.id} is said to have refused a key, and its check didn't`);
      // A row is one address, with a name that this address gave.
      for (const { id, name, address } of view.found) {
        const { hostname } = new URL(id);
        must(address === hostname, `${id} is shown as ${address}`);
        must(said.get(id)?.has(name) || name === hostname.split(".")[0] || name === hostname, `${id} is called ${name}, which it never said`);
      }
      must(new Set(view.found.map((f) => f.id)).size === view.found.length, "an address is there twice");
      // Servers that stay in the list stay in the same order.
      if (view.at === "choosing") {
        const places = view.found.map((f) => order.get(f.id)).filter((n) => n !== undefined);
        must(places.every((n, i) => i === 0 || n > places[i - 1]!), "the list changed its order");
      }
      order.clear();
      if (view.at === "choosing") view.found.forEach((f, i) => order.set(f.id, i));
    };

    /** Quits and starts again, with what an app may have kept: its own, or what was there before it had this. */
    const restart = async () => {
      await connection.close();
      order.clear();
      due = [];
      turn = 0;
      count.restarts++;
      const kind = roll();
      let from = store.last?.server?.id ?? null;
      before = undefined;
      if (kind > 0.4) {
        from = roll() < 0.5 ? `${one(sites)}/notes` : one(badAddresses);
        const id = URL.canParse(from) ? new URL(from).origin : from;
        const entry: LastServer = { server: { id: from, name: "Attic" } };
        store.last = kind > 0.7 ? undefined : entry;
        if (kind > 0.7) before = async () => ({ last: entry, key: key(id, "old") });
        else if (id.startsWith("http:")) kept.set(id, key(id));
      }
      const bad = from !== null && badAddresses.includes(from);
      const entry = store.last;
      last = wanted = from === null || bad ? null : new URL(from).origin;
      connection = make();
      connection.watch(look);
      void connection.start();
      if (!bad) return;
      await settle();
      const { at: place, unused, problem, open } = connection.view();
      count.unused++;
      must(place === "choosing" && unused !== undefined && !!problem && !open, `${from} is not said to be unused`);
      must(store.last === entry, `what was kept is gone before something else worked`);
    };

    connection.watch(look);
    void connection.start();
    let stale = connection.view(); // What the second window still shows.
    let checked = 0;
    let requests = 0;
    for (; step < steps; step++) {
      const site = one(sites);
      const answer = mood(site, time, chance);
      if (answer) net.at.set(site, answer);
      else net.at.delete(site);
      const { open } = connection.view();
      if (open && roll() < 0.1) net.at.set(open.server.id, stray(server([key(open.server.id)], { name: real.find((r) => at(r.host) === open.server.id)?.name ?? "Attic" })));
      if (roll() < 0.2) leads.set(one(falseOnes.slice(0, 2)), one(numbers));
      if (roll() < 0.04 || step % 25 === 24) await restart();

      if (open && roll() < 0.1) {
        // Its key is taken back, and a request comes across it. The same key may work again right after.
        net.at.set(open.server.id, server(["another"], { name: real.find((r) => at(r.host) === open.server.id)?.name ?? "Attic" }));
        void connection.fetch("/v1/other").catch(() => {});
        await settle();
      }

      const seen = roll() < 0.3 ? stale : connection.view();
      const now = connection.view();
      const about = seen.server && seen.server.id;
      const choices: OpenAction[] = [
        { do: "choose" },
        { do: "back" },
        { do: "again" },
        { do: "address", address: site },
        ...seen.found.map((f) => ({ do: "connect" as const, server: f.id })),
        ...(about ? [{ do: "key" as const, server: about, key: key(about) }, { do: "key" as const, server: about, key: key(about, "mistyped") }] : []),
        ...(roll() < 0.05 ? [{ do: "sign-out" as const }] : []),
      ];
      const action = now.problem === "taken-back" && roll() < 0.4 ? { do: "key" as const, server: now.server!.id, key: key(now.server!.id) } : one(choices);
      // Often enough it goes well, so that there is something to lose.
      const to = action.do === "address" ? site : "server" in action ? action.server : null;
      if (to && roll() < 0.6) net.at.set(to, server([key(to)], { name: real.find((r) => at(r.host) === to)?.name ?? "Attic" }));
      if (action.do === "address") wanted = site;
      if (action.do === "connect" && now.at === "choosing" && now.found.some((f) => f.id === action.server)) {
        wanted = action.server;
        if (falseOnes.some((f) => at(f) === wanted)) count.falsePressed++;
      }
      if (action.do === "key" && now.at === "key" && now.server!.id === action.server) wanted = action.server;
      if (action.do === "again" && now.at === "away") wanted = last;
      if (action.do === "back" && last && (now.open || now.at === "choosing")) wanted = last;
      if (action.do === "sign-out") {
        if (now.open) signedOut.add(now.open.server.id);
        last = null;
      }
      if (roll() < 0.6) stale = connection.view();
      void connection.act(action);
      for (let i = roll() < 0.5 ? Math.ceil(roll() * 4) : 0; i > 0; i--) {
        void connection
          .fetch(`/v1/request-${++requests}`, { method: "POST", body: "x" })
          .then((r) => (r.status === 401 && count.stray++, r.text()))
          .catch(() => {});
      }
      await (roll() < 0.4 ? settle() : time.pass(roll() * 20_000));

      // On every step: each key only went to the address it was typed for, and nothing to one that may not be used.
      for (const { origin, key: sent } of net.asked.slice(checked)) {
        must(!sent || typedFor(sent) === origin, `${sent} went to ${origin}`);
        must(sites.includes(origin) || origin === at("localhost"), `${origin} was asked`);
      }
      checked = net.asked.length;
      const { at: place, found } = connection.view();
      if (place === "choosing") for (const id of due) must(found.some((f) => f.id === id), `${id} answered and isn't on the list`);
      count.namesDue += place === "choosing" ? due.length : 0;
    }

    expect(wrong).toEqual([]);
    const sentOnce = net.asked.filter((a) => a.path.startsWith("/v1/request-")).map((a) => a.path);
    expect(new Set(sentOnce).size).toBe(sentOnce.length);
    count.refused += refused.size;
    if (process.env.ATTACKS) console.log(`${seed}: ${net.asked.length} requests`);
    await connection.close();
    await settle();
    const { length } = net.asked;
    await time.pass(3_600_000);
    expect(net.asked.length).toBe(length);
  }, 60_000);
}

test("the attack came to something", () => {
  if (process.env.ATTACKS) console.log(count);
  expect(Object.entries(count).filter(([, n]) => n === 0)).toEqual([]);
  expect(everOpen.size).toBeGreaterThan(2);
});

test("servers that come and go every second neither move the list nor fill it with the same one", async () => {
  const time = madeUpTime();
  let n = 0;
  const connection = createConnection({
    defaultPort: 4400,
    localNetwork: madeUpMac(),
    store: memoryStore(null),
    keys: memoryKeys().keys,
    check,
    time,
    fetch: network().fetch,
    search: async (_, heard) => {
      n++;
      const servers = sites.filter((_, i) => (n + i) % 2).map((id) => ({ id, name: "Notes", leadsTo: [] }));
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
