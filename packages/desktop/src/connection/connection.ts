import { fetchWithCurlFallback } from "../discovery/lan-fetch.js";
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
  /** What is on the network. */
  search: () => Promise<{ servers: ServerView[]; failed: boolean }>;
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

/** Where the person is. `server` and `problem` are always about each other. */
interface Now {
  at: OpenView["at"];
  server: ServerView | null;
  trying: boolean;
  problem: Problem | null;
}

const ASK_FOR_MS = 5000;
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

  let now: Now = { at: "choosing", server: null, trying: false, problem: null };
  let opened: Opened | null = null;
  let last: LastServer | null = null;
  let closed = false;

  let turn = 0;
  let calledOff = new AbortController();
  let offTimer = () => {};
  /** How often in a row the server used last didn't answer. */
  let failures = 0;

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
    now = { ...now, ...next };
    if (!closed) o.onChange?.(view());
  }

  function view(): OpenView {
    const about = now.server ?? null;
    return {
      ...now,
      ...(about && last?.server?.id === about.id && last.at ? { answeredAt: last.at } : {}),
      open: opened && { server: opened.server, turn: opened.turn },
      back: now.at === "key" || (now.at === "choosing" && last !== null),
      found: [],
      search: "looking",
      ways: [],
    };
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
      if (last) o.store.save(last);
      forget();
    },
  };
}

export type Connection = ReturnType<typeof createConnection>;
