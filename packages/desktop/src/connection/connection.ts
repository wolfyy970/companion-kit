import { addressKind, isUnderAName, sayTheSame } from "../discovery/discovery.js";
import { fetchWithCurlFallback } from "../discovery/lan-fetch.js";
import { isLoopbackHost, isNear } from "../discovery/lan-http.js";
import type { Found, SearchResult } from "../discovery/types.js";
import { PROMPT_MS } from "../permissions/permission.js";
import type { PermissionView } from "../permissions/types.js";
import { lasting, realTime, type Time } from "../time.js";
import { readAddress, serverAt, unusedAddress } from "./address.js";
import { askServer, NotOpened, onServer, until, type Ask, type Send } from "./ask.js";
import { thisLocalNetwork, type LocalNetwork } from "./network.js";
import type { OpenAction, OpenView, Problem, Question, SavedServer, ServerView } from "./types.js";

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
    /** What it is called in the window and in the saved connections. "This Mac" when it says nothing. */
    name?: string;
  } | null>;
  close?: () => Promise<void> | void;
}

/** A server or a way in that worked before, as the list of saved connections keeps it. Never a key. */
export interface SavedConnection {
  /** A remote server at an address, or a way in by the way's own id. */
  kind: "server" | "way";
  /** The server's address, or the way's id. What actions name it by. */
  id: string;
  /** What it is called. Only a label, as in `ServerView`. */
  name: string;
}

/** What to go back to at the next launch: a server or a way in. It is only ever something that has worked. */
export interface LastServer {
  server?: { id: string; name: string };
  way?: string;
  /** When it last answered. */
  at?: string;
  /** Everything that worked before, in the order it was last used. Absent means only what is in `last`. */
  saved?: SavedConnection[];
}

/** What an app kept before it had this: the server, or the way in, that was open last, and the key it was open with. */
export interface Before {
  last: LastServer;
  key?: string | null;
}

export type ConnectionTime = Time;

export interface ConnectionOptions {
  /** The port when a person leaves it off. */
  defaultPort: number;
  /**
   * Where the last server and the saved connections are kept. Undefined when nothing ever was: then the app is asked
   * what it had `before`. `saved` goes with `last` when the store keeps it; absent, the saved connections live in
   * memory only.
   */
  store: { load(): LastServer | null | undefined; save(last: LastServer | null, saved?: readonly SavedConnection[]): void };
  keys: ConnectionKeys;
  before?: () => Promise<Before | null>;
  /**
   * True when this is the app's server and it lets us in. Ask for something it guards, and look at what comes back.
   * A refusal needs no word. "too-little" is for a server that says with a 200 that the key allows less than the app
   * needs. It is asked without a key first, so a server that wants none is never sent one.
   */
  check: (ask: Ask) => Promise<boolean | "too-little">;
  /** The kit's `discovery.search`. On a macOS refusal, discovery can offer a quick way to check again. */
  search: (hints: string[], heard: (servers: Found[]) => void, refused?: (probe: () => Promise<boolean>) => void) => Promise<SearchResult>;
  /** What the app can open by itself. */
  ways?: readonly Way[];
  /** The Authorization header for a key. Bearer unless the app says otherwise. */
  authorization?: (key: string) => string;
  fetch?: Send;
  time?: ConnectionTime;
  /** What macOS says about the local network, and what it opens. An app leaves this out: it is for tests. */
  localNetwork?: Partial<LocalNetwork>;
}

/** What is being opened: a server, or what a way in leads to. */
interface Target {
  server: ServerView;
  way?: Way | undefined;
}

/** A server and the key that goes with it, read once and never apart. */
interface Opened extends Target {
  /** The address it actually reads from; a way in may lead somewhere other than its id. */
  address: string;
  authorization: string | null;
  key: string | null;
  turn: number;
  over: AbortController;
  /** When anything last came from it, whatever it said. */
  heardAt: number;
  /** When an answer last had the server looked at: see `doubt`. */
  checkedAt: number;
  /** `takenAt` when it was opened: a refusal is about the key as it was then, and not one that was typed since. */
  taken: number;
  /** What was wrong when it last didn't answer. Null once it has answered since. */
  away: { problem: Problem; said?: string | undefined } | null;
}

/** One address on the list, with what it said itself. Once it is there it keeps its place. */
interface Row {
  server: Found;
  /** How many searches in a row didn't find it. */
  missed: number;
}

/** Where the person is. `server` and `problem` are always about each other. */
interface Now {
  at: OpenView["at"];
  server: ServerView | null;
  trying: boolean;
  problem: Problem | null;
  unused?: string | undefined;
  said?: string | undefined;
  question?: (Question & { id: number }) | undefined;
}

const ASK_FOR_MS = 5000;
/** How long a request may take before the server is looked at. */
const SLOW_AFTER_MS = 8000;
/** A server may answer one route with 401 or 503 for ever: between two looks at it there is at least this long. */
const CHECK_AGAIN_MS = 30_000;
/** When nothing came from the server for this long, it is asked whether it is still there. */
const QUIET_FOR_MS = 15_000;
/** What stands in front of a server says when that is gone. */
const GONE = [502, 503, 504];
/** An app that reads all the time shows that it does: this often at most, the windows hear when the server last answered. */
const SAY_ANSWERED_MS = 20_000;
const SEARCH_FOR_MS = 12_000;
/** The pause after a search: short while there is nothing to choose from. */
const SEARCH_AGAIN_MS = { empty: 3000, found: 8000 };
/** A refusal without the window's focus is taken for macOS's open question. This long at most, should nobody say that the focus is back. */
const QUESTION_MS = 60_000;
const PROBE_AGAIN_MS = { asking: 400, blocked: 1000 };
const AGAIN_AFTER_MS = [2000, 3000, 5000, 8000, 15_000];
/** The longest a saved connection's name may be. */
export const SAVED_NAME_MAX = 60;

/**
 * Finding, opening and coming back to an app's server. One state, and one turn number: everything the person does, and
 * every server tried, starts a new turn, and whatever belongs to an earlier one is called off and its answer dropped.
 */
export function createConnection(o: ConnectionOptions) {
  const time = o.time ?? realTime;
  const network: LocalNetwork = { ...thisLocalNetwork(), ...o.localNetwork };
  const send: Send = o.fetch ?? ((url, init) => fetchWithCurlFallback(url, ASK_FOR_MS, init));
  const authorization = o.authorization ?? ((key: string) => `Bearer ${key}`);

  let now: Now = { at: "opening", server: null, trying: false, problem: null };
  let opened: Opened | null = null;
  let last: LastServer | null = null;
  /** A key from before that the Keychain hasn't taken yet. Until it has, `before` is asked again at the next launch. */
  let held: { address: string; key: string } | null = null;
  let changing: Promise<unknown> = Promise.resolve();
  /** How many typed keys were taken for an address. A refusal is only about the key as it was when this was read. */
  const typedAt = new Map<string, number>();
  /** Saved connections, most recently used first. Each has worked at least once. Never a key. */
  let saved: SavedConnection[] = [];
  const watching = new Set<(view: OpenView) => void>();
  /** A window heard this once. An app that never has one is not one whose windows are closed. */
  let watched = false;
  let toldAt = -Infinity;
  let closed = false;

  let turn = 0;
  let calledOff = new AbortController();
  let offTimer = () => {};
  let offQuiet = () => {};
  /** How often in a row the server used last didn't answer. */
  let failures = 0;

  /** The way in that is being opened. */
  let entering: Way | undefined;
  let answered: (answer: { answer: string; text?: string }) => void = () => {};
  let questions = 0;
  const ways = o.ways ?? [];
  const withData = new Set<string>();

  let rows: Row[] = [];
  /** Whether a key is kept for an address, where that could be told. The Keychain isn't asked again at every search. */
  const keyed = new Map<string, boolean>();
  /** The server used last was open just now, so the first search is about to hear of it. */
  let expected = false;
  let search: OpenView["search"] = "looking";
  /** How long macOS has refused, even while the list still says "looking". */
  const refusal = lasting(time);
  let offSearch = () => {};
  let offProbe: (() => void) | undefined;
  /** Looks at the socket alone. There while that is what was refused, and not only Bonjour. */
  let probe: (() => Promise<boolean>) | undefined;
  /** macOS keeps the app from the network. It takes refusals for longer than its question may be open. */
  let blocked = false;
  /** The network was just turned on, while the person was choosing. */
  let allowed = false;
  /** Whether the window has the focus. Without a word about it, it has. */
  let focused = true;
  /** The host reports native window focus directly; once seen, web-view focus events are ignored. */
  let nativeFocus = false;

  function applyFocus(has: boolean): void {
    focused = has;
    back.over();
    if (!has) return;
    if (sent) back.seen();
    // Straight after macOS's question an Allow may not count yet, so that gets a moment.
    if (blocked) probeNow();
    else if (refusal.on()) probeNow(PROBE_AGAIN_MS.asking);
  }
  /** System Settings was opened for it. `sends` counts how often. */
  let sent = false;
  let sends = 0;
  /** How long the window has had the focus again since. */
  const back = lasting(time);
  /**
   * The server that didn't answer while macOS refused the network. With `waits`, nothing is said yet: it may be macOS's
   * question that is in the way. `from` is where the person is meanwhile.
   */
  let unheard: { target: Target; from: OpenView["at"]; waits: boolean } | undefined;

  /** Starts a new turn: the one before is over, with its requests, its timer and any answer still on its way. */
  function begin(next: Partial<Now>): number {
    calledOff.abort();
    offTimer();
    calledOff = new AbortController();
    turn++;
    entering = undefined;
    if (unheard) unheard.waits = false;
    become({ unused: undefined, said: undefined, question: undefined, ...next });
    return turn;
  }

  function become(next: Partial<Now>): void {
    const was = now.at;
    now = { ...now, ...next };
    if (unheard && unheard.target.server.id !== now.server?.id) unheard = undefined;
    if (now.at !== "choosing") {
      offSearch();
      allowed = false;
      if (now.at !== "away" && now.at !== "opening") stopProbing();
      else if (!unheard) pauseProbing(); // The next try of the server looks again.
    } else if (was !== "choosing") {
      if (search === "blocked" || blocked) search = blocked ? "blocked" : "looking";
      if (search !== "before") void look();
      void lookHere();
    }
    tell();
  }

  function tell(): void {
    if (closed) return;
    toldAt = time.now();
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
    const { unused, said, question, ...rest } = now;
    const usedLast = now.server && now.server.id === lastTarget()?.server.id;
    const permission = networkView();
    return {
      ...rest,
      ...(unused ? { unused } : {}),
      ...(said ? { said } : {}),
      ...(question ? { question } : {}),
      ...(permission ? { permission } : {}),
      ...(usedLast && last?.at ? { answeredAt: last.at } : {}),
      open: opened && { server: opened.server, turn: opened.turn },
      back: now.at === "key" || now.at === "asking" || (now.at === "choosing" && lastTarget() !== null),
      saved: saved.flatMap((entry) => {
        const view = savedView(entry);
        return view ? [view] : [];
      }),
      found: rows.map((row) => ({ ...listed(row), ...(row.missed > 1 ? { quiet: true as const } : {}) })),
      search,
      ways: ways.map(({ id, label, about, button }) =>
        withData.has(id) ? { id, label, about: "Open the data that is already here.", button: "Open" } : { id, label, about, button: button ?? "Set up" },
      ),
    };
  }

  /** Local Network, where there is something to say about it. */
  function networkView(): PermissionView | undefined {
    const is = (state: PermissionView["state"]): PermissionView => ({ id: "local-network", state, ...network.page, needsRestart: false });
    if (now.at === "choosing") {
      if (search === "before") return is("before");
      if (allowed) return is("granted");
    }
    if (!blocked || (now.at === "choosing" ? search !== "blocked" : now.at !== "away" || now.problem !== "blocked")) return undefined;
    return sent ? { ...is("waiting"), waitsFor: "settings", sent: sends } : is("denied");
  }

  const listed = ({ server }: Row): ServerView => serverAt(server.id, o.defaultPort, server.name);

  /** What a way in is called until it says otherwise, as it always was. */
  const wayName = (_way: Way): string => "This Mac";

  const wayTarget = (way: Way, name?: string): Target => ({ way, server: { id: way.id, name: name ?? wayName(way), address: name ?? wayName(way) } });

  /** A saved connection as the window sees it: its name, and for a remote server where it is. A way in's address is its name. */
  const savedView = (entry: SavedConnection): SavedServer | null => {
    if (entry.kind === "way") return { id: entry.id, name: entry.name, address: entry.name, kind: "way" };
    // An address that can't be used is nothing to show, and nothing to open: it stays in the store, and off the view.
    if ("problem" in readAddress(entry.id, o.defaultPort)) return null;
    return { ...serverAt(entry.id, o.defaultPort, entry.name), kind: "server" };
  };

  /** What in the window this target is, as a saved connection: its id is what actions name it by. */
  function savedEntryOf(target: Target): SavedConnection {
    if (target.way) return { kind: "way", id: target.way.id, name: target.server.name };
    return { kind: "server", id: target.server.id, name: serverAt(target.server.id, o.defaultPort, target.server.name).name };
  }

  /** What was open last, as something to open. */
  function lastTarget(): Target | null {
    if (last?.server) return { server: serverAt(last.server.id, o.defaultPort, last.server.name) };
    const way = last && ways.find((w) => w.id === last!.way);
    return way ? wayTarget(way, saved.find((entry) => entry.kind === "way" && entry.id === way.id)?.name) : null;
  }

  /** A saved connection as something to open. A way in that the app no longer has is nothing to open. */
  function savedTarget(entry: SavedConnection): Target | null {
    if (entry.kind === "way") {
      const way = ways.find((w) => w.id === entry.id);
      return way ? wayTarget(way, entry.name) : null;
    }
    const read = readAddress(entry.id, o.defaultPort);
    return "problem" in read ? null : { server: serverAt(read.id, o.defaultPort, entry.name) };
  }

  /** Takes a connection that worked to the front of the saved list. Never a key. */
  function keep(entry: SavedConnection): void {
    const same = (other: SavedConnection) => other.kind === entry.kind && other.id === entry.id;
    saved = [entry, ...saved.filter((other) => !same(other))];
  }

  /** Saves with the list; a store that only knows `last` keeps working with what it takes. */
  function keepSaved(): void {
    if (held) return;
    try {
      o.store.save(last, saved);
    } catch {
      /* The next change is another try. */
    }
  }

  /**
   * What the store kept before this connection: the saved list, and what was open last. A store that only ever kept
   * `last` still works: then the saved list starts with that one, once the store has something.
   */
  function loadKept(kept: LastServer | null, from: LastServer | null): void {
    if (kept) {
      const there = Array.isArray(kept.saved) ? kept.saved : null;
      if (there) {
        const seen = new Set<string>();
        saved = [];
        for (const entry of there) {
          if (!entry || typeof entry.id !== "string" || typeof entry.name !== "string") continue;
          const kind = entry.kind === "way" ? "way" : "server";
          const key = `${kind}\n${entry.id}`;
          if (seen.has(key) || !entry.name.trim()) continue;
          seen.add(key);
          saved.push({ kind, id: entry.id, name: entry.name });
        }
        return;
      }
    }
    // A store from before saved connections: what was open last is the one that worked.
    if (!from) return;
    if (from.server?.id && typeof from.server.name === "string" && from.server.name.trim()) saved = [{ kind: "server", id: from.server.id, name: from.server.name }];
    else {
      const way = typeof from.way === "string" ? ways.find((w) => w.id === from.way) : undefined;
      if (way) saved = [{ kind: "way", id: way.id, name: wayName(way) }];
    }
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

  function pauseProbing(): void {
    offProbe?.();
    offProbe = undefined;
    if (!blocked) refusal.over();
  }

  /** Nothing is known of a refusal any more. */
  function stopProbing(): void {
    blocked = false;
    sent = false;
    probe = undefined;
    pauseProbing();
  }

  /** It was refused again. Whether that is a No by now, and not macOS's question. One slow search isn't evidence of one. */
  function isNo(): boolean {
    return refusal.seen() >= (focused ? PROMPT_MS : QUESTION_MS);
  }

  /** Every window that listened is closed: nobody waits for the list, or for the switch in System Settings. */
  const unseen = () => watched && !watching.size;

  /** macOS said no, or nobody answered it. */
  function block(): void {
    blocked = true;
    allowed = false;
    if (now.at === "choosing") search = "blocked";
    if (unheard?.waits) {
      unheard.waits = false;
      return notNow(unheard.target, unheard.from, "blocked");
    }
    if (unheard && now.problem === "no-answer") {
      if (opened?.away && opened.server.id === unheard.target.server.id) opened.away = { problem: "blocked" };
      return become({ problem: "blocked" });
    }
    tell();
  }

  /** It was refused and isn't any more: go on at once, without waiting for an old browse, or letting it undo this. */
  function goOn(): void {
    const { target, waits } = unheard ?? {};
    const news = blocked;
    unheard = undefined;
    stopProbing();
    if (now.at === "choosing") {
      allowed = news;
      search = "looking";
      void look();
      if (target && waits) return void open(target, null, "choosing");
      return become(now.problem === "blocked" ? { problem: null } : {});
    }
    if (!target || (now.at !== "away" && now.at !== "opening")) return;
    if (!opened) return void open(target, null, "opening");
    if (opened.away) opened.away = { problem: "no-answer" };
    now.problem = "no-answer";
    void open(target, null, "away");
  }

  /**
   * It is still refused. The steps stay for who goes back and forth between the window and System Settings: they go once
   * the person stayed in the window.
   */
  function stillRefused(): void {
    if (!sent || !back.on() || back.seen() < PROMPT_MS) return;
    sent = false;
    tell();
  }

  /** Often while macOS may be asking, and once a second while somebody waits. Otherwise the next try of the server looks. */
  function probeDelay(): number | undefined {
    if (unseen() && (blocked || now.at === "choosing")) return undefined;
    if (!blocked) return PROBE_AGAIN_MS.asking;
    return now.at === "choosing" || sent ? PROBE_AGAIN_MS.blocked : undefined;
  }

  /** Checks just the socket: between searches, while a slow browse is still under way, and while a server is away. */
  function probeAgain(with_: () => Promise<boolean>, delay = probeDelay()): void {
    if (offProbe) return;
    probe = with_;
    if (!refusal.on()) refusal.seen();
    const check = async () => {
      const pending = offProbe;
      const still = await with_().catch(() => undefined);
      if (offProbe !== pending) return;
      if (still === false) return goOn();
      if (still) {
        if (!blocked && isNo()) block();
        else stillRefused();
      }
      if (offProbe !== pending) return;
      offProbe = undefined;
      const next = probeDelay();
      if (next !== undefined) offProbe = time.after(next, check);
    };
    if (delay !== undefined) offProbe = time.after(delay, check);
  }

  function probeNow(delay = 0): void {
    if (!probe) return; // Only Bonjour was refused: the search itself looks again.
    offProbe?.();
    offProbe = undefined;
    probeAgain(probe, delay);
  }

  /**
   * Why a server on the network gave no answer: it may be macOS, or no network. "refused" is macOS too, but its question
   * may still be open. "again": it was macOS until now, and the server is worth another try.
   */
  async function whyNoAnswer(address: string): Promise<"no-answer" | "no-network" | "blocked" | "refused" | "again"> {
    const { hostname } = new URL(address);
    if (isLoopbackHost(hostname)) return "no-answer";
    if (!network.online()) return "no-network";
    if (!network.asks) return "no-answer";
    const reaches = () => network.reaches(hostname).catch(() => false);
    // The look at the socket may make macOS ask, so a server that is elsewhere for certain doesn't lead to one.
    const near = isNear(hostname);
    if (!near && !(await reaches())) return "no-answer";
    if (await network.blocked().catch(() => false)) {
      if (near && !(await reaches())) return "no-answer";
      return blocked || isNo() ? "blocked" : "refused";
    }
    if (now.at === "choosing") return "no-answer"; // The search finds that out too, and says so.
    const was = blocked || refusal.on();
    stopProbing();
    return was ? "again" : "no-answer";
  }

  /** What to say about a server that gave no answer. When it was macOS, the network is watched. Null: nothing yet. */
  function fault(target: Target, why: "no-answer" | "no-network" | "blocked" | "refused", from: OpenView["at"]): Problem | null {
    unheard = undefined;
    if (why !== "refused" && why !== "blocked") return why;
    unheard = { target, from, waits: why === "refused" && (from === "opening" || from === "choosing") };
    if (why === "blocked") probe ??= network.blocked;
    else probeAgain(network.blocked);
    return unheard.waits ? null : why === "refused" ? "no-answer" : "blocked";
  }

  /**
   * Before the very first search: a server on this Mac itself. That is no use of the network, so macOS doesn't ask. Only
   * the usual port is tried, and only what takes the app in, or wants a key, is shown.
   */
  async function lookOnThisMac(): Promise<void> {
    const id = `http://localhost:${o.defaultPort}`;
    const { signal } = calledOff;
    const why = await lets(id, null, signal);
    if (signal.aborted || search !== "before" || (why && why !== "needs-key")) return;
    if (take([{ id, name: "", leadsTo: [] }])) become({});
  }

  /** Searches for as long as the person is choosing. It only ever changes the list. */
  async function look(): Promise<void> {
    if (closed || now.at !== "choosing" || unseen()) return;
    offSearch();
    let stale = false;
    let listening = true;
    let off = () => {};
    offSearch = () => {
      stale = true;
      off();
    };
    const refused = (with_: () => Promise<boolean>) => {
      if (!stale && listening) probeAgain(with_);
    };
    let latest: Found[] = [];
    const cut = (): SearchResult => ({ servers: latest, failed: true });
    const tooLong = new Promise<SearchResult>((end) => (off = time.after(SEARCH_FOR_MS, () => end(cut()))));
    const heard = (servers: Found[]) => {
      if (stale || !listening) return;
      latest = usable(servers);
      if (take(atOnce(latest, !expected))) become({});
    };
    const hints = last?.server ? [last.server.id] : [];
    const { servers: all, failed, blocked: denied } = await Promise.race([o.search(hints, heard, refused).catch(cut), tooLong]);
    off();
    listening = false;
    if (stale) return;
    const servers = usable(all);
    take(atOnce(servers, true));
    // A search that failed says nothing about who is there.
    if (!failed && !denied) for (const row of rows) row.missed = servers.some((s) => s.id === row.server.id) ? 0 : row.missed + 1;
    const rest = servers.filter((server) => !onTheList(server) && addressKind(server) > 0).sort((a, b) => addressKind(a) - addressKind(b));
    for (const server of rest) {
      const skip = await leftOut(server);
      if (stale) return;
      if (!skip) take([server]);
    }
    expected = false;
    if ((denied || failed) && !offProbe) {
      // An app that hands on only `hints` and `heard` never gets the quick look at the socket. So it is taken from here.
      const isSo = await network.blocked().catch(() => false);
      if (stale) return;
      if (isSo) probeAgain(network.blocked);
    }
    if (denied || (failed && offProbe)) {
      if (blocked) stillRefused();
      else if (isNo()) block();
      else search = "looking";
    } else {
      allowed ||= blocked;
      stopProbing();
      search = failed ? "failed" : "done";
    }
    // Bonjour alone can report PolicyDenied. Without a socket probe, retry the search itself.
    const pause = denied && !offProbe ? (blocked ? PROBE_AGAIN_MS.blocked : PROBE_AGAIN_MS.asking) : rows.length ? SEARCH_AGAIN_MS.found : SEARCH_AGAIN_MS.empty;
    off = time.after(pause, () => void look());
    if (!denied && !offProbe && unheard?.waits) return void open(unheard.target, null, "choosing"); // It got out, so the address is worth another try.
    tell();
  }

  const usable = (servers: Found[]) => servers.filter(({ id }) => "id" in readAddress(id, o.defaultPort));

  const isLast = (server: Found) => server.id === last?.server?.id;
  const onTheList = (server: Found) => rows.some((row) => row.server.id === server.id);

  /**
   * What may be shown before the search is over. A bare number waits: a name that leads to its server may still be heard
   * of. And so does a server that gives an id, while the one used last may be about to say the same.
   */
  function atOnce(servers: Found[], over: boolean): Found[] {
    const used = [...servers, ...present()].find(isLast);
    return servers.filter((server) => {
      if (isLast(server) || onTheList(server)) return true;
      if (addressKind(server) > 0 || (used && covers(used, server))) return false;
      return over || used !== undefined || server.serverId === undefined;
    });
  }

  /** The servers on the list that lately answered. */
  const present = () => rows.filter((row) => row.missed < 2).map((row) => row.server);

  /**
   * Whether one row stands for another address too: a name that leads there, or the one used last for all that say the
   * same id. Nothing stands for the one used last. An id alone is no reason, since anybody can say another's.
   */
  function covers(row: Found, server: Found): boolean {
    if (row.id === server.id || isLast(server)) return false;
    return (isLast(row) && sayTheSame(row, server)) || isUnderAName(server, [row]);
  }

  /**
   * Whether a number stays off the list because its server is there under a better address. Either the person knows that
   * one, by having used it last or by a key kept for it, and it gives the same id. Or it is a name that leads to the
   * number: then the number stays all the same if there is a key for it, or if nobody can tell.
   */
  async function leftOut(server: Found): Promise<boolean> {
    const others = present().filter((row) => row.id !== server.id);
    for (const row of others) {
      if (!sayTheSame(row, server)) continue;
      if (isLast(row) || (addressKind(row) < addressKind(server) && (await hasKey(row)) === true)) return true;
    }
    return others.some((row) => covers(row, server)) && (await hasKey(server)) === false;
  }

  /** Whether a key is kept for an address. Null when that can't be told, such as with a locked Keychain. */
  async function hasKey({ id }: Found): Promise<boolean | null> {
    const known = keyed.get(id);
    if (known !== undefined) return known;
    try {
      const has = (await keyFor(id)) !== null;
      keyed.set(id, has);
      return has;
    } catch {
      return null;
    }
  }

  /** Puts what was found on the list: new ones at the end, known ones where they are. True when something is new. */
  function take(servers: Found[]): boolean {
    let news = false;
    for (const server of servers) {
      const known = rows.find((row) => row.server.id === server.id);
      news ||= !known || known.server.name !== server.name || known.missed > 0;
      if (known) Object.assign(known, { server, missed: 0 });
      else rows.push({ server, missed: 0 });
    }
    return news;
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
  async function enter(way: Way, again: boolean, signal: AbortSignal): Promise<{ address: string; key: string | null; name?: string } | null> {
    entering = way;
    const show = (next: Partial<Now>) => {
      signal.throwIfAborted();
      become(next);
    };
    return way.open({
      existing: again || ((await way.has?.()) ?? false),
      signal,
      say: (said) => show({ said, problem: null }),
      ask: (question) =>
        new Promise((yes, no) => {
          show({ at: "asking", trying: false, said: undefined, problem: null, question: { ...question, id: ++questions } });
          answered = yes;
          signal.addEventListener("abort", () => no(signal.reason as Error));
        }),
    });
  }

  /**
   * Tries a server: without a key, and only if it wants one, with the one typed for it or kept for it. `from` is where
   * the person is meanwhile: with "in", what is open stays in use unless this says otherwise, and with "away" it says
   * what is wrong until the server has answered. What is tried `byItself` doesn't show until it comes to something.
   */
  async function open(target: Target, typed: string | null, from: OpenView["at"], byItself = false): Promise<void> {
    const { server, way } = target;
    /** Looking at what is open already, not an opening: it goes on with its turn. */
    const again = target === opened;
    const wrong = from === "away" ? (opened?.away ?? { problem: now.problem }) : { problem: null };
    const mine = begin({ at: from, server, trying: !byItself, ...wrong });
    const { signal } = calledOff;
    const over = () => mine !== turn;

    let address = server.id;
    let key = typed;
    let header: string | null = null;
    /** What the open server is called, when a way in says. */
    let named: string | undefined;
    if (way) {
      try {
        const place = await enter(way, last?.way === way.id, signal);
        if (over()) return void (await closeUnused(way));
        if (!place) return act({ do: "choose" });
        ({ address, key } = place);
        const name = typeof place.name === "string" ? place.name.trim().slice(0, SAVED_NAME_MAX) : "";
        if (name) named = name;
      } catch (error) {
        if (over()) return void (await closeUnused(way));
        return notNow(target, from, "way", error instanceof Error ? error.message : String(error));
      }
    }
    // A way in that says what it is called is shown by that name, here and wherever it is saved. Nothing else changes
    // the target: looking at what is open passes the same one again, and it must stay the same.
    const shown: ServerView = way ? wayTarget(way, named).server : server;
    if (way && named) target = { ...target, server: shown };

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
    if (why === "no-answer" && !way) {
      const reason = await whyNoAnswer(address);
      if (over()) return;
      if (reason === "again") return open(target, typed, from, byItself);
      why = fault(target, reason, from);
      if (!why) return; // Still trying: the probe says how it goes on.
    }
    if (why && why !== "needs-key") return notNow(target, from, why);

    if (typed && header) {
      if (held?.address === address) held = null; // This one is newer.
      typedAt.set(address, takenAt(address) + 1); // Before it is kept: a refusal of the one before may be on its way.
      const kept = await change(() => o.keys.set(address, typed)).catch(() => false);
      if (!kept) return over() ? undefined : become({ at: "key", trying: false, problem: "not-kept" });
    }
    await keepHeld();
    if (over()) return;
    // The same server with the same key: whatever was under way with it goes on. A look at what is open keeps its
    // turn. Anything else is an opening of its own, also of the same server (a switch): it starts a new turn, so the
    // app starts anew and nothing of the one before is carried over.
    if (opened?.address !== address || opened.key !== key || opened.way !== way) {
      const before = opened;
      forget();
      opened = { address, key, authorization: header, turn: mine, over: new AbortController(), checkedAt: -Infinity, taken: takenAt(address), away: null, heardAt: time.now(), ...target };
      if (before?.way && before.way !== way) void closeUnused(before.way);
    } else if (!again) {
      opened = { ...opened, ...target, turn: mine, over: calledOff, authorization: header };
    }
    opened.away = null;
    opened.heardAt = time.now();
    listenFor(opened);
    last = { ...(way ? { way: way.id } : { server: { id: shown.id, name: shown.name } }), at: stamp() };
    keep(savedEntryOf(target));
    if (search === "before") search = "looking";
    remember();
    become({ at: "in", trying: false, problem: null, said: undefined, question: undefined });
  }

  /** A key was turned down. Nothing is tried again until the person does something. */
  async function refused({ server }: Target, key: string, typed: boolean, why: "wrong-key" | "too-little"): Promise<void> {
    const taken = takenAt(server.id);
    if (opened?.server.id === server.id) forget();
    become({ at: "key", server, trying: false, problem: why === "wrong-key" && !typed ? "taken-back" : why });
    if (why === "wrong-key" && !typed) await drop(server.id, key, taken);
  }

  /** Only the next launch would miss it, so a disk that refuses stops nothing. */
  function remember(): void {
    keepSaved();
  }

  /** The key kept for an address, or else the one from before that couldn't be kept yet. */
  async function keyFor(address: string): Promise<string | null> {
    const before = held?.address === address ? held.key : null;
    try {
      return (await o.keys.get(address)) ?? before;
    } catch (error) {
      if (before) return before;
      throw error;
    }
  }

  /** Changes to the keys go one after the other, so that an older one never undoes a newer one. */
  function change<T>(run: () => Promise<T>): Promise<T> {
    const done = changing.then(run);
    changing = done.catch(() => {});
    return done;
  }

  /** Has the Keychain take the key from before, unless it has one for that address: that is newer. */
  async function keepHeld(): Promise<void> {
    const mine = held;
    if (!mine) return;
    const { address, key } = mine;
    const settled = await change(async () => held !== mine || (await o.keys.get(address)) !== null || o.keys.set(address, key)).catch(() => false);
    if (settled && held === mine) held = null;
  }

  const takenAt = (address: string) => typedAt.get(address) ?? 0;

  /**
   * Forgets a key that was turned down, unless one was typed since: that one worked, also when it is the same. `taken`
   * is `takenAt` from when it was turned down.
   */
  async function drop(id: string, key: string, taken: number): Promise<void> {
    if (held?.address === id && held.key === key) held = null;
    // What can't be deleted is refused again the next time.
    await change(async () => ((await o.keys.get(id)) === key && takenAt(id) === taken ? o.keys.delete(id) : undefined)).catch(() => {});
  }

  /**
   * A request was answered with 401, or with a word that the server is gone. That may be one route's own word, or
   * something in between: only the app's check says whether it is the key, or the server. One check stands for all that
   * come within CHECK_AGAIN_MS.
   */
  async function doubt(was: Opened): Promise<void> {
    // Either way: a clock that is set back must not put it off for long.
    if (opened !== was || Math.abs(time.now() - was.checkedAt) < CHECK_AGAIN_MS) return;
    was.checkedAt = time.now();
    const why = await lets(was.address, was.authorization, was.over.signal);
    if (opened !== was || !why) return;
    if (why === "wrong-key" || why === "needs-key") return turnedDown(was);
    was.away = { problem: why }; // For who comes back to it from choosing another.
    lookAgain(was);
  }

  /**
   * An app that asks nothing for a while, or only waits for what the server sends, wouldn't notice that it is gone. So
   * after a time without a word the server is asked. That is no reading: it says nothing about how old the page is.
   */
  function listenFor(was: Opened): void {
    offQuiet();
    const since = Math.abs(time.now() - was.heardAt);
    offQuiet = time.after(since < QUIET_FOR_MS ? QUIET_FOR_MS - since : QUIET_FOR_MS, () => void quiet(was));
  }

  async function quiet(was: Opened): Promise<void> {
    if (now.at === "in" && !now.trying && Math.abs(time.now() - was.heardAt) >= QUIET_FOR_MS) {
      const why = await lets(was.address, was.authorization, was.over.signal);
      if (opened !== was) return;
      if (!why) was.heardAt = time.now();
      else if (why === "wrong-key" || why === "needs-key") return turnedDown(was);
      else if (was.way) lookAgain(was); // The app may have to start it again.
      else {
        const reason = why === "no-answer" ? await whyNoAnswer(was.address) : null;
        if (opened !== was) return;
        if (now.at === "in" && !now.trying) {
          begin({ at: "in", server: was.server, trying: false, problem: null });
          notNow(was, "in", reason ? fault(was, reason === "again" ? "no-answer" : reason, "in")! : why);
        }
      }
    }
    if (opened === was) listenFor(was);
  }

  /** A request came to nothing. Whether it is the server or only that request is for a look at the server to say. */
  function lookAgain(was: Opened): void {
    if (opened === was && now.at === "in" && !now.trying) void open(was, null, "in");
  }

  /** The key of what is open doesn't work any more: it goes at once, whatever the person is doing. */
  async function turnedDown(was: Opened): Promise<void> {
    forget();
    const { taken } = was;
    const key = was.way ? null : was.key;
    if (now.at !== "in" && now.at !== "away") {
      become({});
      return key ? drop(was.address, key, taken) : undefined;
    }
    const mine = begin({ at: key ? "key" : "opening", server: was.server, trying: !key, problem: key ? "taken-back" : null });
    const kept = key ? await o.keys.get(was.address).catch(() => null) : null;
    if (!key || (kept && (kept !== key || takenAt(was.address) !== taken))) return mine === turn ? open(was, null, "opening") : undefined;
    await drop(was.address, key, taken);
  }

  /**
   * It didn't open for a reason that may pass. The server used last is tried again by itself. Another isn't, and
   * neither is what only a person can put right: a way in that the app couldn't open, or a locked Keychain.
   */
  function notNow(target: Target, from: OpenView["at"], why: Problem, said?: string): void {
    if (opened?.server.id === target.server.id) opened.away = { problem: why, said };
    if (from === "choosing" || from === "key") return become({ at: from, trying: false, problem: why, said, question: undefined });
    if (from === "in") remember(); // With the time it last answered.
    failures = from === "away" ? failures + 1 : 0;
    become({ at: "away", trying: false, problem: why, said, question: undefined });
    const wait = AGAIN_AFTER_MS[Math.min(failures, AGAIN_AFTER_MS.length - 1)]!;
    if (!target.way && why !== "keychain") offTimer = time.after(wait, () => void open(target, null, "away", true));
  }

  function forget(): void {
    offQuiet();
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
        const row = rows.find((r) => r.server.id === action.server);
        return row && now.at === "choosing" ? open({ server: listed(row) }, null, "choosing") : undefined;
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
        if (now.at !== "key" && now.at !== "choosing") {
          const there = present();
          rows = rows.filter((row) => there.includes(row.server) && !there.some((other) => covers(other, row.server)));
          keyed.clear();
          expected = now.at === "in" && last?.server !== undefined;
        }
        if (!rows.length && search !== "before") search = "looking";
        begin({ at: "choosing", server: null, trying: false, problem: null });
        if (search === "before") void lookOnThisMac();
        return;
      case "back": {
        const target = lastTarget();
        // From a key or a question, back to the list. From the list, back to what was open.
        if (!target || (!opened && now.at !== "choosing")) return act({ do: "choose" });
        return open(target, null, !opened ? "opening" : opened.away ? "away" : "in");
      }
      case "sign-out": {
        const was = opened;
        forget();
        last = held = null;
        remember();
        begin({ at: "choosing", server: null, trying: false, problem: null });
        if (was && !was.way) await change(() => o.keys.delete(was.address));
        if (was?.way) await closeUnused(was.way);
        return;
      }
      case "find":
        if (now.at !== "choosing" || search !== "before") return;
        search = "looking";
        rows = []; // The search says it better than `lookOnThisMac`.
        remember(); // From now on the search starts by itself.
        void look();
        return tell();
      case "look":
        if (!nativeFocus) applyFocus(true);
        return;
      case "look-away":
        if (!nativeFocus) applyFocus(false);
        return;
      case "open-settings":
        // What couldn't be opened isn't said to be open.
        if (!blocked || !(await network.openSettings()) || closed || !blocked) return;
        sent = true;
        sends++;
        back.over();
        tell();
        return probeNow();
      case "show-in-finder":
        back.over(); // They go on from Finder.
        return network.showInFinder();
      case "switch":
        return switchTo(action.id);
      case "rename":
        return rename(action.id, action.name);
      case "forget":
        return forgetSaved(action.id, action.deleteKey !== false);
    }
  }

  /** Opens a saved connection by its id, as a person asked. Nothing else ever switches. */
  async function switchTo(id: string): Promise<void> {
    const entry = saved.find((other) => other.id === id);
    if (!entry) return;
    const target = savedTarget(entry);
    // A way in that the app no longer has: it can't be opened, and it stays where it is.
    if (!target) return;
    const from = opened ? (opened.away ? "away" : "in") : now.at === "choosing" ? "choosing" : "opening";
    return open(target, null, from);
  }

  /** Gives a saved connection another name, in place: trimmed, not empty, and not too long. */
  function rename(id: string, name: string): void {
    const at = saved.findIndex((other) => other.id === id);
    const entry = at === -1 ? undefined : saved[at];
    const next = typeof name === "string" ? name.trim().slice(0, SAVED_NAME_MAX).trim() : "";
    if (!entry || !next || next === entry.name) return;
    saved = saved.map((other, i) => (i === at ? { ...other, name: next } : other));
    // What is open goes by the new name too, in the window and in what is kept as the last one.
    const named = (server: ServerView): ServerView => (entry.kind === "way" ? { ...server, name: next, address: next } : { ...server, name: next });
    const isOpen = opened?.server.id === entry.id;
    if (opened && isOpen) opened.server = named(opened.server);
    if (last?.server?.id === entry.id) last = { ...last, server: { id: entry.id, name: next } };
    remember();
    if (isOpen && now.at === "in" && now.server) become({ server: named(now.server) });
    else tell();
  }

  /** Removes a saved connection, and the key of that server only. Never another server's key. */
  async function forgetSaved(id: string, deleteKey: boolean): Promise<void> {
    const entry = saved.find((other) => other.id === id);
    if (!entry) return;
    saved = saved.filter((other) => other.id !== id);
    if (entry.kind === "server" && deleteKey) keyed.delete(entry.id);
    const was = opened && opened.server.id === id ? opened : null;
    if (was) {
      forget();
      // It was the last one too: what was open last is gone with it.
      if (last?.server?.id === id || last?.way === id) last = null;
      if (was.way) void closeUnused(was.way);
    } else if (last?.server?.id === id || (entry.kind === "way" && last?.way === id)) {
      // What was open last is gone now: the next launch asks the app, or opens what is next on the saved list.
      last = null;
    }
    remember();
    if (was) begin({ at: "choosing", server: null, trying: false, problem: null });
    else tell();
    if (entry.kind === "server" && deleteKey) {
      if (held?.address === entry.id) held = null;
      await change(() => o.keys.delete(entry.id)).catch(() => {});
    }
  }

  return {
    view,
    act,

    /** The main window got the focus, or lost it. Preferred over the web view's events, which macOS can miss. */
    focus(has: boolean): void {
      if (closed) return;
      nativeFocus = true;
      applyFocus(has);
    },

    /** Tells what is shown, now and at every change, until it is called off. */
    watch(watcher: (view: OpenView) => void): () => void {
      const again = unseen();
      watching.add(watcher);
      watched = true;
      watcher(view());
      if (again) {
        if (!nativeFocus) focused = true; // A new window. It says so itself when it hasn't.
        if (now.at === "choosing" && search !== "before") void look();
        if (blocked || refusal.on()) probeNow();
      }
      return () => {
        watching.delete(watcher);
        if (unseen()) offSearch();
      };
    },

    /** At launch. What was open last opens straight away; without it, the person chooses. */
    async start(): Promise<void> {
      const kept = o.store.load();
      const mine = turn;
      let unread = false;
      const before = kept === undefined ? ((await o.before?.().catch(() => void (unread = true))) ?? null) : null;
      if (mine !== turn || closed) return;
      const from = kept && (kept.server?.id || kept.way) ? kept : before?.last ?? null;
      loadKept(kept ?? null, kept === undefined && from ? from : null);
      if (from?.server?.id.trim()) {
        // Whoever kept it, it goes by the rule for one that is typed. It stays kept until something else has worked.
        const read = readAddress(from.server.id, o.defaultPort);
        if ("problem" in read) return void begin({ at: "choosing", server: null, trying: false, problem: read.problem, unused: unusedAddress(from.server.id) });
        last = { ...from, server: { ...from.server, id: read.id } };
        if (before?.key) {
          held = { address: read.id, key: before.key };
          await keepHeld();
          if (mine !== turn || closed) return;
        }
      } else if (from?.way) last = from;
      const target = lastTarget();
      // The very first search makes macOS ask, so it waits for a press.
      if (!target && kept === undefined && !before && !unread && network.asks) search = "before";
      return target ? open(target, null, "opening") : act({ do: "choose" });
    },

    /**
     * A request to the server that is open, with its key, sent once. The app gets the answer as it is, a 401 too. Once
     * another server is open, or the key is refused, it fails, and so does reading the rest of an answer that had begun.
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
      const off = time.after(SLOW_AFTER_MS, () => lookAgain(to));
      try {
        response = await send(url, { ...init, headers, redirect: "manual", signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal });
      } catch (error) {
        const left = init.signal?.aborted && (init.signal.reason as Error | undefined)?.name !== "TimeoutError";
        if (!left) lookAgain(to);
        throw error;
      } finally {
        off();
      }
      signal.throwIfAborted();
      const { status } = response;
      to.heardAt = time.now();
      // An answer that refuses, or says that something is wrong, isn't one that something was read from.
      if (response.ok || status === 304) {
        last!.at = stamp();
        if (Math.abs(time.now() - toldAt) >= SAY_ANSWERED_MS) tell();
      }
      if (status === 401 || GONE.includes(status)) void doubt(to);
      const on = {
        heard: () => void (to.heardAt = time.now()),
        // What the app itself broke off says nothing about the server.
        broke: () => void (init.signal?.aborted || lookAgain(to)),
      };
      return new Response(response.body && until(signal, response.body, on), { status, statusText: response.statusText, headers: response.headers });
    },

    /** The app is quitting: nothing goes on and nothing more is said. */
    async close(): Promise<void> {
      closed = true;
      begin({});
      offSearch();
      stopProbing();
      if (opened) remember(); // With the time it last answered. What was only taken over hasn't worked yet.
      forget();
      watching.clear();
      await Promise.all(ways.map((way) => way.close?.()));
    },
  };
}

export type Connection = ReturnType<typeof createConnection>;
