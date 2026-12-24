import { fetchWithCurlFallback } from "../discovery/lan-fetch.js";
import type { Found, SearchResult } from "../discovery/types.js";
import { readAddress, serverAt } from "./address.js";
import { askServer, NotOpened, onServer, until, type Ask, type Send } from "./ask.js";
import type { OpenAction, OpenView, Problem, ServerView } from "./types.js";

/** The keys, each under the address it was entered for. */
export interface ConnectionKeys {
  /** Null when there is none. It fails when that can't be told, such as with a locked Keychain. */
  get(server: string): Promise<string | null>;
  /** False when it couldn't be kept. */
  set(server: string, key: string): Promise<boolean>;
  delete(server: string): Promise<void>;
}

/** What to go back to at the next launch. It is only ever something that has worked. */
export interface LastServer {
  server?: { id: string; name: string };
  /** When it last answered. */
  at?: string;
}

export interface ConnectionTime {
  now(): number;
  /** Runs something later. Gives back what calls it off. */
  after(ms: number, run: () => void): () => void;
}

export interface ConnectionOptions {
  /** The port when a person leaves it off. */
  defaultPort: number;
  store: { load(): LastServer | null; save(last: LastServer | null): void };
  keys: ConnectionKeys;
  /**
   * True when this is the app's server and it lets us in. Ask for something it guards, and look at what comes back.
   * It is asked without a key first, so a server that wants none is never sent one.
   */
  check: (ask: Ask) => Promise<boolean>;
  /** Looks on the network, and at the addresses given: `search` of the kit's discovery. */
  search: (hints: string[], heard: (servers: Found[]) => void) => Promise<SearchResult>;
  /** The Authorization header for a key. Bearer unless the app says otherwise. */
  authorization?: (key: string) => string;
  /** Called at every change. */
  onChange?: (view: OpenView) => void;
  fetch?: Send;
  time?: ConnectionTime;
}

/** A server and the key that goes with it, read once and never apart. */
interface Opened {
  server: ServerView;
  authorization: string | null;
  key: string | null;
  turn: number;
  over: AbortController;
}

/** One server in the list. Once it is there it keeps its place. */
interface Row {
  view: ServerView;
  origins: string[];
  /** How many searches in a row didn't find it. */
  missed: number;
}

/** Where the person is. `server` and `problem` are always about each other. */
interface Now {
  at: OpenView["at"];
  server: ServerView | null;
  trying: boolean;
  problem: Problem | null;
}

const ASK_FOR_MS = 5000;
const SEARCH_FOR_MS = 12_000;
/** The pause after a search: short while there is nothing to choose from. */
const SEARCH_AGAIN_MS = { empty: 3000, found: 8000 };
const AGAIN_AFTER_MS = [2000, 3000, 5000, 8000, 15_000];

const realTime: ConnectionTime = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Finding, opening and coming back to an app's server. One state, and one turn number: everything the person does, and
 * every server tried, starts a new turn, and whatever belongs to an earlier one is called off and its answer dropped.
 */
export function createConnection(o: ConnectionOptions) {
  const time = o.time ?? realTime;
  const send: Send = o.fetch ?? ((url, init) => fetchWithCurlFallback(url, ASK_FOR_MS, init));
  const authorization = o.authorization ?? ((key: string) => `Bearer ${key}`);

  let now: Now = { at: "opening", server: null, trying: false, problem: null };
  let opened: Opened | null = null;
  let last: LastServer | null = null;
  let closed = false;

  let turn = 0;
  let calledOff = new AbortController();
  let offTimer = () => {};
  /** How often in a row the server used last didn't answer. */
  let failures = 0;

  let rows: Row[] = [];
  let search: OpenView["search"] = "looking";
  let searching = false;
  let offSearch = () => {};

  /** Starts a new turn: the one before is over, with its requests, its timer and any answer still on its way. */
  function begin(next: Partial<Now>): number {
    calledOff.abort();
    offTimer();
    calledOff = new AbortController();
    turn++;
    become(next);
    return turn;
  }

  function become(next: Partial<Now>): void {
    const was = now.at;
    now = { ...now, ...next };
    if (now.at !== "choosing") offSearch();
    else if (was !== "choosing") void look();
    if (!closed) o.onChange?.(view());
  }

  function view(): OpenView {
    const about = now.server ?? null;
    return {
      ...now,
      ...(about && last?.server?.id === about.id && last.at ? { answeredAt: last.at } : {}),
      open: opened && { server: opened.server, turn: opened.turn },
      back: now.at === "key" || (now.at === "choosing" && last !== null),
      found: rows.map(({ view, missed }) => ({ ...view, ...(missed > 1 ? { quiet: true as const } : {}) })),
      search,
      ways: [],
    };
  }

  /** Searches for as long as the person is choosing. It only ever changes the list. */
  async function look(): Promise<void> {
    if (closed || searching || now.at !== "choosing") return;
    searching = true;
    let off = () => {};
    const tooLong = new Promise<SearchResult>((end) => (off = time.after(SEARCH_FOR_MS, () => end({ servers: [], failed: true }))));
    let listening = true;
    const heard = (servers: Found[]) => {
      if (listening && now.at === "choosing" && take(servers)) become({});
    };
    const hints = last?.server ? [last.server.id] : [];
    const { servers, failed } = await Promise.race([o.search(hints, heard).catch(() => ({ servers: [], failed: true })), tooLong]);
    off();
    listening = false;
    searching = false;
    if (closed || now.at !== "choosing") return;
    take(servers);
    // A search that failed says nothing about who is there.
    if (!failed) for (const row of rows) row.missed = servers.some((s) => overlap(s, row)) ? 0 : row.missed + 1;
    search = failed ? "failed" : "done";
    offSearch(); // The person may have left and come back meanwhile.
    offSearch = time.after(rows.length ? SEARCH_AGAIN_MS.found : SEARCH_AGAIN_MS.empty, () => void look());
    o.onChange?.(view());
  }

  const overlap = (a: { origins: string[] }, b: { origins: string[] }) => a.origins.some((id) => b.origins.includes(id));

  /** Puts what was found in the list: new ones at the end, known ones where they are. True when something is new. */
  function take(servers: Found[]): boolean {
    let news = false;
    for (const server of servers) {
      const origins = server.origins.filter((id) => id === last?.server?.id || "id" in readAddress(id, o.defaultPort));
      if (!origins.length) continue;
      const known = rows.find((row) => overlap({ origins }, row));
      const id = known?.view.id ?? (origins.includes(server.id) ? server.id : origins[0]!);
      const next = { view: serverAt(id, o.defaultPort, server.name || known?.view.name), origins: [...new Set([...(known?.origins ?? []), ...origins])], missed: 0 };
      news ||= !known || known.view.name !== next.view.name || known.missed > 0;
      if (known) Object.assign(known, next);
      else rows.push(next);
    }
    return news;
  }

  /** The address to open a server in the list by: the one that is in use, or that there is a key for, or its best. */
  async function addressOf(row: Row): Promise<string> {
    if (last?.server && row.origins.includes(last.server.id)) return last.server.id;
    for (const id of row.origins) if (await o.keys.get(id).catch(() => null)) return id;
    return row.view.id;
  }

  /** Asks one server whether it lets us in with this key. */
  async function lets(server: ServerView, header: string | null, signal: AbortSignal): Promise<Problem | "needs-key" | null> {
    const late = new AbortController();
    const off = time.after(ASK_FOR_MS, () => late.abort());
    try {
      const ask = askServer({ send, origin: server.id, authorization: header, signal: AbortSignal.any([signal, late.signal]) });
      return (await o.check(ask)) ? null : "not-it";
    } catch (error) {
      return error instanceof NotOpened ? error.why : "not-it"; // The app's check fell over what it was given.
    } finally {
      off();
    }
  }

  /**
   * Tries a server: without a key, and only if it wants one, with the one typed for it or kept for it. `from` is where
   * the person is meanwhile: with "in", what is open stays in use unless this says otherwise.
   */
  async function open(server: ServerView, typed: string | null, from: OpenView["at"]): Promise<void> {
    const mine = begin({ at: from, server, trying: true, ...(from === "away" ? {} : { problem: null }) });
    const { signal } = calledOff;
    const over = () => mine !== turn;

    let key: string | null = null;
    let header: string | null = null;
    let why = await lets(server, null, signal);
    if (over()) return;
    if (why === "needs-key") {
      try {
        key = typed ?? (await o.keys.get(server.id));
      } catch {
        return over() ? undefined : notNow(server, from, "keychain");
      }
      if (over()) return;
      if (!key) return become({ at: "key", trying: false, problem: null });
      try {
        header = authorization(key);
        new Headers({ authorization: header });
      } catch {
        return refused(server, key, typed !== null, "wrong-key"); // It can't even be written down, so it isn't a key.
      }
      why = await lets(server, header, signal);
      if (over()) return;
    }
    if (why === "wrong-key" || why === "too-little") return refused(server, key!, typed !== null, why);
    if (why && why !== "needs-key") return notNow(server, from, why);

    if (typed && !(await o.keys.set(server.id, typed))) return over() ? undefined : become({ at: "key", trying: false, problem: "not-kept" });
    if (over()) return;
    // The same server with the same key: whatever is under way with it goes on.
    if (opened?.server.id !== server.id || opened.key !== key) {
      forget();
      opened = { server, key, authorization: header, turn: mine, over: new AbortController() };
    }
    last = { server: { id: server.id, name: server.name }, at: stamp() };
    o.store.save(last);
    become({ at: "in", trying: false, problem: null });
  }

  /** A key was turned down. Nothing is tried again until the person does something. */
  async function refused(server: ServerView, key: string, typed: boolean, why: "wrong-key" | "too-little"): Promise<void> {
    if (opened?.server.id === server.id) forget();
    become({ at: "key", server, trying: false, problem: why === "wrong-key" && !typed ? "taken-back" : why });
    if (why === "wrong-key" && !typed) await drop(server.id, key);
  }

  /** Forgets a key that was turned down, unless another has been kept in its place since. */
  async function drop(id: string, key: string): Promise<void> {
    if ((await o.keys.get(id).catch(() => null)) === key) await o.keys.delete(id);
  }

  /** What is open answered a request with "401": it goes at once, whatever the person is doing. */
  async function turnedDown(was: Opened): Promise<void> {
    if (opened !== was) return;
    forget();
    if (now.at !== "in" && now.at !== "away") {
      become({});
      return was.key ? drop(was.server.id, was.key) : undefined;
    }
    const mine = begin({ at: "key", server: was.server, trying: false, problem: was.key ? "taken-back" : null });
    const kept = await o.keys.get(was.server.id).catch(() => null);
    if (kept && kept !== was.key) return mine === turn ? open(was.server, null, "opening") : undefined;
    if (was.key) await drop(was.server.id, was.key);
  }

  /** It didn't open for a reason that may pass. The server used last is tried again by itself; another isn't. */
  function notNow(server: ServerView, from: OpenView["at"], why: Problem): void {
    if (from === "choosing" || from === "key") return become({ trying: false, problem: why });
    if (now.at === "in") o.store.save(last); // With the time it last answered.
    failures = from === "away" ? failures + 1 : 0;
    become({ at: "away", trying: false, problem: why });
    const wait = AGAIN_AFTER_MS[Math.min(failures, AGAIN_AFTER_MS.length - 1)]!;
    offTimer = time.after(wait, () => void open(server, null, "away"));
  }

  function forget(): void {
    opened?.over.abort();
    opened = null;
  }

  const stamp = () => new Date(time.now()).toISOString();

  async function act(action: OpenAction): Promise<void> {
    if (closed) return;
    switch (action.do) {
      case "connect": {
        const row = rows.find((r) => r.view.id === action.server);
        if (!row || now.at !== "choosing") return;
        const mine = begin({ server: row.view, trying: true, problem: null });
        const id = await addressOf(row);
        return mine === turn ? open(serverAt(id, o.defaultPort, row.view.name), null, "choosing") : undefined;
      }
      case "address": {
        const read = readAddress(action.address, o.defaultPort);
        if ("problem" in read) return void begin({ at: "choosing", server: null, trying: false, problem: read.problem });
        return open(serverAt(read.id, o.defaultPort), null, "choosing");
      }
      case "key":
        if (now.at !== "key" || now.server?.id !== action.server || !action.key.trim()) return;
        return open(now.server, action.key.trim(), "key");
      case "again":
        return now.at === "away" && now.server ? open(now.server, null, "away") : undefined;
      case "choose":
        // Coming back from a key, the list is as it was. Otherwise it starts with what was there lately.
        if (now.at !== "key") rows = rows.filter((row) => row.missed < 2);
        if (!rows.length) search = "looking";
        return void begin({ at: "choosing", server: null, trying: false, problem: null });
      case "back":
        return last?.server && (opened || now.at === "choosing") ? open(serverAt(last.server.id, o.defaultPort, last.server.name), null, opened ? "in" : "opening") : act({ do: "choose" });
      case "sign-out": {
        const id = opened?.server.id;
        forget();
        last = null;
        o.store.save(null);
        begin({ at: "choosing", server: null, trying: false, problem: null });
        if (id) await o.keys.delete(id);
      }
    }
  }

  return {
    view,
    act,

    /** At launch. The server used last opens straight away; without one, the person chooses. */
    start(): void {
      last = o.store.load();
      if (last?.server) void open(serverAt(last.server.id, o.defaultPort, last.server.name), null, "opening");
      else void act({ do: "choose" });
    },

    /**
     * A request to the server that is open, with its key. Once another server is open, or the key is refused, it fails,
     * and so does reading the rest of an answer that had already begun.
     */
    async fetch(path: string, init: RequestInit = {}): Promise<Response> {
      const to = opened;
      if (!to) throw new Error("No server is open");
      const headers = new Headers(init.headers);
      headers.delete("authorization");
      if (to.authorization) headers.set("authorization", to.authorization);
      const { signal } = to.over;
      let response: Response;
      const url = onServer(to.server.id, path);
      try {
        response = await send(url, { ...init, headers, redirect: "manual", signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal });
      } catch (error) {
        // Whether it is the server or only this request is for a look at the server to say.
        if (opened === to && now.at === "in" && !now.trying) void open(to.server, null, "in");
        throw error;
      }
      signal.throwIfAborted();
      last!.at = stamp();
      if (response.status === 401) {
        void turnedDown(to);
        return new Response(null, { status: 401, headers: response.headers });
      }
      return new Response(response.body && until(signal, response.body), { status: response.status, statusText: response.statusText, headers: response.headers });
    },

    /** The app is quitting: nothing goes on and nothing more is said. */
    async close(): Promise<void> {
      closed = true;
      begin({});
      offSearch();
      if (last) o.store.save(last);
      forget();
    },
  };
}

export type Connection = ReturnType<typeof createConnection>;
