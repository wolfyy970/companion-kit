import type { ConnectionKeys, ConnectionOptions, LastServer } from "../src/connection/index.js";
import { createLanDiscovery } from "../src/discovery/index.js";

/** Made-up servers behind made-up names. Every request is written down, with the key it carried. */
export interface Asked {
  origin: string;
  path: string;
  key: string | null;
}

export type Answer = (req: Request, key: string | null) => Response | Promise<Response>;

export const json = (body: unknown, status = 200) => Response.json(body, { status });

/** A server that lets in whoever has one of `keys`; none means it wants no key. */
export function server(keys: string[] = [], o: { name?: string; readers?: string[]; serverId?: string } = {}): Answer {
  return (req, key) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/.well-known/notes.json") return json({ service: "notes", name: o.name ?? "Notes", version: 1, ...(o.serverId ? { serverId: o.serverId } : {}) });
    if (keys.length && !key) return json({ error: "no key" }, 401);
    if (key && o.readers?.includes(key)) return json({ error: "read only" }, 403);
    if (keys.length && !keys.includes(key!)) return json({ error: "bad key" }, 401);
    return json({ notes: [`from ${o.name ?? new URL(req.url).host}`] });
  };
}

export function network() {
  const at = new Map<string, Answer>();
  const asked: Asked[] = [];
  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const { origin, pathname } = new URL(url);
    const key = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? null;
    asked.push({ origin, path: pathname, key });
    const answer = at.get(origin);
    init.signal?.throwIfAborted();
    if (!answer) throw new Error("Unable to connect");
    const gone = new Promise<never>((_, no) => init.signal?.addEventListener("abort", () => no(init.signal!.reason)));
    return Promise.race([gone, Promise.resolve(answer(new Request(url, { ...init, signal: null } as RequestInit), key))]);
  };
  return {
    at,
    asked,
    fetch,
    /** Every address a key was sent to. */
    sentTo: (key: string) => [...new Set(asked.filter((a) => a.key === key).map((a) => a.origin))],
  };
}

/** The kit's own search on a made-up network. `numbers` is what the network says each name stands for. */
export function lan(net: Pick<ReturnType<typeof network>, "fetch">, hints: string[], numbers: Map<string, string>, o: { blocked?: () => Promise<boolean> } = {}) {
  return createLanDiscovery({
    service: "notes",
    defaultPort: 4400,
    hintUrls: hints,
    fetchImpl: net.fetch,
    resolveIpImpl: async (host) => numbers.get(host) ?? null,
    ownAddressesImpl: () => ["192.168.1.7"],
    bonjourImpl: async () => ({ urls: [], failed: false }),
    blockedImpl: o.blocked ?? (async () => false),
  });
}

/** macOS that has nothing against the app, unless a test says so, and never asks. */
export function madeUpMac(o: ConnectionOptions["localNetwork"] = {}): NonNullable<ConnectionOptions["localNetwork"]> {
  return { asks: false, online: () => true, blocked: async () => false, reaches: async () => true, openSettings: async () => true, showInFinder: async () => {}, ...o };
}

export function memoryKeys(start: Record<string, string> = {}) {
  const map = new Map(Object.entries(start));
  const keys: ConnectionKeys = {
    get: async (origin) => map.get(origin) ?? null,
    set: async (origin, key) => (map.set(origin, key), true),
    delete: async (origin) => void map.delete(origin),
  };
  return { map, keys };
}

export function memoryStore(start: LastServer | null | undefined) {
  const store = {
    last: start,
    load: () => store.last,
    save: (last: LastServer | null) => void (store.last = last),
  };
  return store;
}

/** Time that only moves when a test moves it. */
export function madeUpTime(start = Date.parse("2026-12-24T09:41:00Z")) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    after: (ms: number, run: () => void) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, run });
      return () => void timers.delete(id);
    },
    waiting: () => timers.size,
    /** The clock goes on, or back, and nothing runs meanwhile: a Mac that slept, or a clock that was set. */
    jump(ms: number) {
      now += ms;
      if (ms < 0) for (const timer of timers.values()) timer.at += ms;
    },
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        await settle();
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].run();
      }
      now = end;
      await settle();
    },
  };
}

/** Lets everything that can go on without waiting for time go on. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/** A promise that a test lets go of. */
export function gate() {
  let open!: () => void;
  const shut = new Promise<void>((r) => (open = r));
  return { shut, open };
}
