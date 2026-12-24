import { fetchWithCurlFallback } from "../discovery/lan-fetch.js";
import type { Found, SearchResult } from "../discovery/types.js";
import { readAddress, serverAt } from "./address.js";
import { askServer, NotOpened, onServer, until, type Ask, type Send } from "./ask.js";
import type { OpenAction, OpenView, Problem, Question, ServerView } from "./types.js";

/** The keys, each under the address it was entered for. */
export interface ConnectionKeys {
  /** Null when there is none. It fails when that can't be told, such as with a locked Keychain. */
  get(server: string): Promise<string | null>;
  /** False when it couldn't be kept. */
  set(server: string, key: string): Promise<boolean>;
  delete(server: string): Promise<void>;
}

/**
 * A way in that isn't a server on the network: the app opens something itself and says where it is. Its key is only
 * held in memory. The app is never asked to start data anew where there is some.
 */
export interface Way {
  id: string;
  /** "Use this Mac" */
  label: string;
  /** What that does, in one line. */
  about: string;
  /** On the button. "Set up" unless the app says otherwise. */
  button?: string;
  /** Whether there is data already. Then that is what is offered. */
  has?: () => Promise<boolean>;
  /**
   * Starts it, or gives back what is still running. Null when the person changed their mind. When it can't be done it
   * fails with a message for the person. `signal` says that they went another way.
   */
  open(o: { existing: boolean; ask: (question: Question) => Promise<{ answer: string; text?: string }>; say: (text: string) => void; signal: AbortSignal }): Promise<{
    address: string;
    key: string | null;
  } | null>;
  close?: () => Promise<void> | void;
}

/** What to go back to at the next launch: a server or a way in. It is only ever something that has worked. */
export interface LastServer {
  server?: { id: string; name: string };
  way?: string;
  /** When it last answered. */
  at?: string;
}

/** What an app kept before it had this: the server, or the way in, that was open last, and the key it was open with. */
export interface Before {
  last: LastServer;
  key?: string | null;
}

export interface ConnectionTime {
  now(): number;
  /** Runs something later. Gives back what calls it off. */
  after(ms: number, run: () => void): () => void;
}

export interface ConnectionOptions {
  /** The port when a person leaves it off. */
  defaultPort: number;
  /** Where the last server is kept. Undefined when nothing ever was: then the app is asked what it had `before`. */
  store: { load(): LastServer | null | undefined; save(last: LastServer | null): void };
  keys: ConnectionKeys;
  before?: () => Promise<Before | null>;
  /**
   * True when this is the app's server and it lets us in. Ask for something it guards, and look at what comes back.
   * A refusal needs no word. "too-little" is for a server that says with a 200 that the key allows less than the app
   * needs. It is asked without a key first, so a server that wants none is never sent one.
   */
  check: (ask: Ask) => Promise<boolean | "too-little">;
  /** Looks on the network, and at the addresses given: `search` of the kit's discovery. */
  search: (hints: string[], heard: (servers: Found[]) => void) => Promise<SearchResult>;
  /** What the app can open by itself. */
  ways?: readonly Way[];
  /** The Authorization header for a key. Bearer unless the app says otherwise. */
  authorization?: (key: string) => string;
  fetch?: Send;
  time?: ConnectionTime;
}

/** What is being opened: a server, or what a way in leads to. */
interface Target {
  server: ServerView;
  way?: Way | undefined;
}

/** A server and the key that goes with it, read once and never apart. */
interface Opened extends Target {
  address: string;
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
  said?: string | undefined;
  question?: (Question & { id: number }) | undefined;
}

const ASK_FOR_MS = 5000;
/** How long a request may take before the server is looked at. */
const SLOW_AFTER_MS = 8000;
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
  /** A key from before that the Keychain hasn't taken yet. Until it has, `before` is asked again at the next launch. */
  let held: { address: string; key: string } | null = null;
  const watching = new Set<(view: OpenView) => void>();
  let closed = false;

  let turn = 0;
  let calledOff = new AbortController();
  let offTimer = () => {};
  /** How often in a row the server used last didn't answer. */
  let failures = 0;

  /** The way in that is being opened. */
  let entering: Way | undefined;
  let answered: (answer: { answer: string; text?: string }) => void = () => {};
  let questions = 0;
  const ways = o.ways ?? [];
  const withData = new Set<string>();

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
    entering = undefined;
    become({ said: undefined, question: undefined, ...next });
    return turn;
  }

  function become(next: Partial<Now>): void {
    const was = now.at;
    now = { ...now, ...next };
    if (now.at !== "choosing") offSearch();
    else if (was !== "choosing") {
      void look();
      void lookHere();
    }
    tell();
  }

  function tell(): void {
    if (closed) return;
    const so = view();
    for (const watcher of watching) {
      try {
        watcher(so);
      } catch (error) {
        console.error("A window couldn't be told:", error); // The others still are.
      }
    }
  }

  function view(): OpenView {
    const { said, question, ...rest } = now;
    // In the list, a server is the row that was pressed, whichever of its addresses is being tried.
    if (now.at === "choosing" && now.server) rest.server = rows.find((r) => r.origins.includes(now.server!.id))?.view ?? now.server;
    const isLast = now.server && now.server.id === lastTarget()?.server.id;
    return {
      ...rest,
      ...(said ? { said } : {}),
      ...(question ? { question } : {}),
      ...(isLast && last?.at ? { answeredAt: last.at } : {}),
      open: opened && { server: opened.server, turn: opened.turn },
      back: now.at === "key" || now.at === "asking" || (now.at === "choosing" && lastTarget() !== null),
      found: rows.map(({ view, missed }) => ({ ...view, ...(missed > 1 ? { quiet: true as const } : {}) })),
      search,
      ways: ways.map(({ id, label, about, button }) =>
        withData.has(id) ? { id, label, about: "Open the data that is already here.", button: "Open" } : { id, label, about, button: button ?? "Set up" },
      ),
    };
  }

  const wayTarget = (way: Way): Target => ({ way, server: { id: way.id, name: "This Mac", address: "This Mac" } });

  /** What was open last, as something to open. */
  function lastTarget(): Target | null {
    if (last?.server) return { server: serverAt(last.server.id, o.defaultPort, last.server.name) };
    const way = last && ways.find((w) => w.id === last!.way);
    return way ? wayTarget(way) : null;
  }

  /** Which ways in have data already. */
  async function lookHere(): Promise<void> {
    for (const way of ways) {
      const has = (await way.has?.().catch(() => false)) ?? false;
      if (has === withData.has(way.id)) continue;
      if (has) withData.add(way.id);
      else withData.delete(way.id);
      become({});
    }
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
    tell();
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
    for (const id of row.origins) if (await keyFor(id).catch(() => null)) return id;
    return row.view.id;
  }

  /** Asks one server whether it lets us in with this key. */
  async function lets(origin: string, header: string | null, signal: AbortSignal): Promise<Problem | "needs-key" | null> {
    const late = new AbortController();
    const off = time.after(ASK_FOR_MS, () => late.abort());
    try {
      const ask = askServer({ send, origin, authorization: header, signal: AbortSignal.any([signal, late.signal]) });
      const answer = await o.check(ask);
      if (answer === "too-little") return header ? answer : "needs-key";
      return answer ? null : "not-it";
    } catch (error) {
      return error instanceof NotOpened ? error.why : "not-it"; // The app's check fell over what it was given.
    } finally {
      off();
    }
  }

  /** Opens a way in. It may say what it is doing, or have something to ask first. */
  async function enter(way: Way, again: boolean, signal: AbortSignal): Promise<{ address: string; key: string | null } | null> {
    entering = way;
    const show = (next: Partial<Now>) => {
      signal.throwIfAborted();
      become(next);
    };
    return way.open({
      existing: again || ((await way.has?.()) ?? false),
      signal,
      say: (said) => show({ said }),
      ask: (question) =>
        new Promise((yes, no) => {
          show({ at: "asking", trying: false, said: undefined, question: { ...question, id: ++questions } });
          answered = yes;
          signal.addEventListener("abort", () => no(signal.reason as Error));
        }),
    });
  }

  /**
   * Tries a server: without a key, and only if it wants one, with the one typed for it or kept for it. `from` is where
   * the person is meanwhile: with "in", what is open stays in use unless this says otherwise. What is tried `byItself`
   * doesn't show until it comes to something.
   */
  async function open(target: Target, typed: string | null, from: OpenView["at"], byItself = false): Promise<void> {
    const { server, way } = target;
    const mine = begin({ at: from, server, trying: !byItself, ...(from === "away" && !way ? {} : { problem: null }) });
    const { signal } = calledOff;
    const over = () => mine !== turn;

    let address = server.id;
    let key = typed;
    let header: string | null = null;
    if (way) {
      try {
        const place = await enter(way, last?.way === way.id, signal);
        if (over()) return void (await closeUnused(way));
        if (!place) return act({ do: "choose" });
        ({ address, key } = place);
      } catch (error) {
        if (over()) return void (await closeUnused(way));
        return notNow(target, from, "way", error instanceof Error ? error.message : String(error));
      }
    }

    let why = await lets(address, null, signal);
    if (over()) return;
    if (why === "needs-key") {
      try {
        if (!way) key ??= await keyFor(address);
      } catch {
        return over() ? undefined : notNow(target, from, "keychain");
      }
      if (over()) return;
      if (!key) return way ? notNow(target, from, "trouble") : become({ at: "key", trying: false, problem: null });
      try {
        header = authorization(key);
        new Headers({ authorization: header });
      } catch {
        return refused(target, key, typed !== null, "wrong-key"); // It can't even be written down, so it isn't a key.
      }
      why = await lets(address, header, signal);
      if (over()) return;
    } else key = null;
    if (why === "wrong-key" || why === "too-little") return way ? notNow(target, from, "trouble") : refused(target, key!, typed !== null, why);
    if (why && why !== "needs-key") return notNow(target, from, why);

    if (typed && header && !(await o.keys.set(address, typed).catch(() => false))) return over() ? undefined : become({ at: "key", trying: false, problem: "not-kept" });
    if (held && (await o.keys.set(held.address, held.key).catch(() => false))) held = null;
    if (over()) return;
    // The same server with the same key: whatever is under way with it goes on.
    if (opened?.address !== address || opened.key !== key) {
      const before = opened;
      forget();
      opened = { ...target, address, key, authorization: header, turn: mine, over: new AbortController() };
      if (before?.way) void closeUnused(before.way);
    }
    last = { ...(way ? { way: way.id } : { server: { id: server.id, name: server.name } }), at: stamp() };
    remember();
    become({ at: "in", trying: false, problem: null, said: undefined, question: undefined });
  }

  /** A key was turned down. Nothing is tried again until the person does something. */
  async function refused({ server }: Target, key: string, typed: boolean, why: "wrong-key" | "too-little"): Promise<void> {
    if (opened?.server.id === server.id) forget();
    become({ at: "key", server, trying: false, problem: why === "wrong-key" && !typed ? "taken-back" : why });
    if (why === "wrong-key" && !typed) await drop(server.id, key);
  }

  /** Only the next launch would miss it, so a disk that refuses stops nothing. */
  function remember(): void {
    if (held) return;
    try {
      o.store.save(last);
    } catch {
      /* The next change is another try. */
    }
  }

  const keyFor = async (address: string) => (held?.address === address ? held.key : o.keys.get(address));

  /** Forgets a key that was turned down, unless another has been kept in its place since. */
  async function drop(id: string, key: string): Promise<void> {
    if (held?.address === id) held = null;
    if ((await o.keys.get(id).catch(() => null)) === key) await o.keys.delete(id);
  }

  /** What is open answered a request with "401": it goes at once, whatever the person is doing. */
  async function turnedDown(was: Opened): Promise<void> {
    if (opened !== was) return;
    forget();
    const key = was.way ? null : was.key;
    if (now.at !== "in" && now.at !== "away") {
      become({});
      return key ? drop(was.address, key) : undefined;
    }
    const mine = begin({ at: key ? "key" : "opening", server: was.server, trying: !key, problem: key ? "taken-back" : null });
    const kept = key ? await o.keys.get(was.address).catch(() => null) : null;
    if (!key || (kept && kept !== key)) return mine === turn ? open(was, null, "opening") : undefined;
    await drop(was.address, key);
  }

  /**
   * It didn't open for a reason that may pass. The server used last is tried again by itself. Another isn't, and
   * neither is what only a person can put right: a way in that the app couldn't open, or a locked Keychain.
   */
  function notNow(target: Target, from: OpenView["at"], why: Problem, said?: string): void {
    if (from === "choosing" || from === "key") return become({ at: from, trying: false, problem: why, said, question: undefined });
    if (from === "in") remember(); // With the time it last answered.
    failures = from === "away" ? failures + 1 : 0;
    become({ at: "away", trying: false, problem: why, said, question: undefined });
    const wait = AGAIN_AFTER_MS[Math.min(failures, AGAIN_AFTER_MS.length - 1)]!;
    if (!target.way && why !== "keychain") offTimer = time.after(wait, () => void open(target, null, "away", true));
  }

  function forget(): void {
    opened?.over.abort();
    opened = null;
  }

  async function closeUnused(way: Way): Promise<void> {
    if (opened?.way !== way && entering !== way) await way.close?.();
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
        return mine === turn ? open({ server: serverAt(id, o.defaultPort, row.view.name) }, null, "choosing") : undefined;
      }
      case "address": {
        const read = readAddress(action.address, o.defaultPort);
        if ("problem" in read) return void begin({ at: "choosing", server: null, trying: false, problem: read.problem });
        return open({ server: serverAt(read.id, o.defaultPort) }, null, "choosing");
      }
      case "key":
        if (now.at !== "key" || now.server?.id !== action.server || !action.key.trim()) return;
        return open({ server: now.server }, action.key.trim(), "key");
      case "way": {
        const way = ways.find((w) => w.id === action.way);
        return way && open(wayTarget(way), null, "choosing");
      }
      case "answer":
        if (now.question?.id !== action.question || !now.question.answers.some((a) => a.id === action.answer)) return;
        become({ trying: true, question: undefined });
        return answered({ answer: action.answer, ...(action.text === undefined ? {} : { text: action.text }) });
      case "again": {
        const target = lastTarget();
        return now.at === "away" && target ? open(target, null, "away") : undefined;
      }
      case "choose":
        // Coming back from a key, the list is as it was. Otherwise it starts with what was there lately.
        if (now.at !== "key" && now.at !== "choosing") rows = rows.filter((row) => row.missed < 2);
        if (!rows.length) search = "looking";
        return void begin({ at: "choosing", server: null, trying: false, problem: null });
      case "back": {
        const target = lastTarget();
        // From a key or a question, back to the list. From the list, back to what was open.
        if (!target || (!opened && now.at !== "choosing")) return act({ do: "choose" });
        return open(target, null, opened ? "in" : "opening");
      }
      case "sign-out": {
        const was = opened;
        forget();
        last = held = null;
        remember();
        begin({ at: "choosing", server: null, trying: false, problem: null });
        if (was && !was.way) await o.keys.delete(was.address);
        if (was?.way) await closeUnused(was.way);
      }
    }
  }

  return {
    view,
    act,

    /** Tells what is shown, now and at every change, until it is called off. */
    watch(watcher: (view: OpenView) => void): () => void {
      watching.add(watcher);
      watcher(view());
      return () => void watching.delete(watcher);
    },

    /** At launch. What was open last opens straight away; without it, the person chooses. */
    async start(): Promise<void> {
      const kept = o.store.load();
      last = kept ?? null;
      if (kept === undefined) {
        const mine = turn;
        const before = (await o.before?.().catch(() => null)) ?? null;
        if (mine !== turn || closed) return;
        const { server } = before?.last ?? {};
        // An app may have kept more than the address, such as a slash at the end.
        if (server && URL.canParse(server.id)) last = { ...before!.last, server: { ...server, id: new URL(server.id).origin } };
        else if (before?.last.way) last = before.last;
        if (before?.key && last?.server) {
          held = { address: last.server.id, key: before.key };
          if (await o.keys.set(held.address, held.key).catch(() => false)) held = null;
          if (mine !== turn || closed) return;
        }
      }
      const target = lastTarget();
      return target ? open(target, null, "opening") : act({ do: "choose" });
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
      const url = onServer(to.address, path);
      // Whether it is the server or only this request is for a look at the server to say.
      const look = () => {
        if (opened === to && now.at === "in" && !now.trying) void open(to, null, "in");
      };
      const off = time.after(SLOW_AFTER_MS, look);
      try {
        response = await send(url, { ...init, headers, redirect: "manual", signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal });
      } catch (error) {
        const left = init.signal?.aborted && (init.signal.reason as Error | undefined)?.name !== "TimeoutError";
        if (!left) look();
        throw error;
      } finally {
        off();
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
      if (last) remember();
      forget();
      watching.clear();
      await Promise.all(ways.map((way) => way.close?.()));
    },
  };
}

export type Connection = ReturnType<typeof createConnection>;
