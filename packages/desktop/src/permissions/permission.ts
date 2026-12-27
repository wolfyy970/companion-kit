import { open as openFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { macOSBlocksTheNetwork } from "../discovery/local-network.js";
import { realTime, type Time } from "../time.js";
import { openSettings, settingsPage, showInFinder, thisMac, type Mac } from "./mac.js";
import type { PermissionAction, PermissionId, PermissionState, PermissionView } from "./types.js";

export interface PermissionOptions {
  id: PermissionId;
  /** The app as it stands in the list, e.g. "Notes Collector", and its .app. */
  subject: { name: string; path: string };
  /** Full Disk Access: files that prove it, one per part. */
  parts?: { id: string; label: string; file: string }[];
  /** Replaces the built-in check, e.g. a helper that reports its own access. */
  read?: () => Promise<PermissionState>;
  /**
   * The person was asked, or sent to System Settings, before: at an earlier launch, as the app remembers it. Then a no
   * is "denied" and not "before". For Local Network it also lets the check run at once: the first check is what makes
   * macOS ask.
   */
  asked?: boolean;
  /** Quits the app and opens it again. Without it, a restart is never offered. */
  restart?: () => void;
  time?: Time;
  mac?: Mac;
}

export interface Permission {
  view(): PermissionView;
  /** Tells how it is, now and at every change, until it is called off. While nobody listens, nothing is checked. */
  watch(tell: (view: PermissionView) => void): () => void;
  act(action: PermissionAction): Promise<void>;
  /** The app's window got the focus, or lost it. */
  focus(has: boolean): void;
  close(): void;
}

const CHECK_AGAIN_MS = 1000;
/** macOS gives the same refusal while its question is open as after a No. */
export const PROMPT_MS = 10_000;

type Reading = Pick<PermissionView, "parts"> & { state: PermissionState };

/** Opens a protected file, and only that: nothing in it is read. Null when there is no such file. */
async function canOpen(file: string): Promise<boolean | null> {
  try {
    await (await openFile(file, "r")).close();
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : false;
  }
}

/** Every Mac has this one, and only Full Disk Access opens it. */
const ALWAYS_PROTECTED = join(homedir(), "Library/Application Support/com.apple.TCC/TCC.db");

async function readFullDisk(parts: PermissionOptions["parts"] = []): Promise<Reading> {
  const all = () => canOpen(ALWAYS_PROTECTED).then((can) => can === true);
  if (!parts.length) return { state: (await all()) ? "granted" : "denied" };
  // A file that isn't there says nothing, such as that of an app that was never opened.
  const read = await Promise.all(parts.map(async ({ id, label, file }) => ({ id, label, on: (await canOpen(file)) ?? (await all()) })));
  const on = read.filter((part) => part.on).length;
  return { state: on === read.length ? "granted" : on ? "partly" : "denied", parts: read };
}

/**
 * One macOS permission: how it is, what can be done, and noticing by itself when that changes. It checks once a second
 * while it waits for the person and otherwise when the window gets the focus, and never opens System Settings unasked.
 */
export function createPermission(o: PermissionOptions): Permission {
  const time = o.time ?? realTime;
  const mac = o.mac ?? thisMac;
  const { addresses: _, ...page } = settingsPage(o.id, mac);
  const isNetwork = o.id === "local-network";

  let now: Reading & { waitsFor?: "answer" | "settings"; needsRestart?: boolean } = { state: isNetwork && !o.asked ? "before" : "checking" };
  const watching = new Set<(view: PermissionView) => void>();
  let closed = false;
  let offTimer: (() => void) | undefined;
  let checks = 0;
  /** When this wait began, or the first refusal of a check that isn't sure yet. */
  let since: number | undefined;
  let focused = true;
  /** The window got the focus again after System Settings was opened. */
  let returned = false;
  /** It worked, and the last check said no. A second one decides. */
  let doubted = false;
  /** How it was before System Settings was opened. */
  let before: Reading = now;

  const read = async (): Promise<Reading> => {
    if (o.read) return { state: await o.read() };
    if (isNetwork) return { state: (await macOSBlocksTheNetwork()) ? "denied" : "granted" };
    return readFullDisk(o.parts);
  };

  function view(): PermissionView {
    const { state, waitsFor, parts, needsRestart = false } = now;
    return { id: o.id, state, ...(waitsFor ? { waitsFor } : {}), ...page, subject: o.subject.name, ...(parts ? { parts } : {}), needsRestart };
  }

  function become(next: typeof now): void {
    if (next.state !== "waiting" && next.state !== "checking") since = undefined;
    const changed = JSON.stringify(next) !== JSON.stringify(now);
    now = next;
    if (!changed || closed) return;
    const so = view();
    for (const tell of watching) tell(so);
  }

  const goesOn = () => now.state === "waiting" || doubted || (now.state === "checking" && since !== undefined);

  /** The next check, if anything waits for one and somebody is there to hear of it. */
  function plan(): void {
    offTimer?.();
    offTimer = !closed && watching.size && goesOn() ? time.after(CHECK_AGAIN_MS, () => void check()) : undefined;
  }

  async function check(): Promise<void> {
    if (closed || (isNetwork && now.state === "before")) return; // Checking would make macOS ask.
    offTimer?.();
    offTimer = undefined;
    const mine = ++checks;
    const said = await read().catch(() => null);
    if (closed || mine !== checks) return;
    if (said && said.state !== "checking" && said.state !== "waiting") take(said);
    plan();
  }

  const same = (a: Reading, b: Reading) => a.state === b.state && JSON.stringify(a.parts) === JSON.stringify(b.parts);

  function take(said: Reading): void {
    const yes = said.state === "granted" || said.state === "partly";
    if (now.state === "waiting" && now.waitsFor === "settings" && (!yes || (said.state === "partly" && same(said, before)))) {
      // Nothing new. It is given up once the person is back, and has had the time to come back too early.
      const long = time.now() - since! >= PROMPT_MS;
      if (returned && (long || !isNetwork)) become(yes ? said : no(said));
      return;
    }
    if (yes) {
      doubted = false;
      return become(said);
    }
    switch (now.state) {
      case "granted":
      case "partly":
        if (doubted) become(no(said));
        doubted = !doubted;
        return;
      case "waiting":
        if (time.now() - since! >= PROMPT_MS && focused) become(no(said));
        return;
      case "checking":
        if (!isNetwork) return become({ ...said, state: o.asked ? "denied" : "before" });
        since ??= time.now(); // macOS may be asking right now.
        if (time.now() - since >= PROMPT_MS && focused) become(no(said));
    }
  }

  const no = ({ parts }: Reading): typeof now => ({
    state: "denied",
    ...(parts ? { parts } : {}),
    // A program that runs already may have to start again to get it. Only its own check can tell.
    ...(!isNetwork && !o.read && o.restart && now.waitsFor === "settings" ? { needsRestart: true } : {}),
  });

  function wait(waitsFor: "answer" | "settings"): Promise<void> {
    if (now.state !== "waiting") before = now;
    since = time.now();
    returned = doubted = false;
    become({ state: "waiting", waitsFor, ...(now.parts ? { parts: now.parts } : {}) });
    return check();
  }

  async function act(action: PermissionAction): Promise<void> {
    if (closed) return;
    switch (action.do) {
      case "ask":
        if (now.state !== "before") return; // macOS asks once.
        return isNetwork ? wait("answer") : act({ do: "open-settings" });
      case "open-settings":
        await Promise.all([openSettings(o.id, mac), wait("settings")]);
        return;
      case "show-in-finder":
        await showInFinder(o.subject.path, mac);
        return;
      case "restart":
        return o.restart?.();
      case "later":
        if (now.state !== "waiting") return;
        checks++; // An answer on its way is about the wait that is over.
        become(before.state === "partly" ? before : { state: "denied", ...(now.parts ? { parts: now.parts } : {}) });
        return plan();
    }
  }

  void check();

  return {
    view,
    act,
    watch(tell) {
      watching.add(tell);
      tell(view());
      if (!offTimer && goesOn()) plan();
      return () => {
        watching.delete(tell);
        if (!watching.size) plan();
      };
    },
    focus(has) {
      focused = has;
      if (!has) return;
      returned = true;
      void check();
    },
    close() {
      closed = true;
      plan();
      watching.clear();
    },
  };
}
