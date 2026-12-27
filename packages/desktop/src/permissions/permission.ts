import { open as openFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { macOSBlocksTheNetwork, onANetwork } from "../discovery/local-network.js";
import { lasting, realTime, type Time } from "../time.js";
import { isAtLeast, openSettings, settingsPage, showInFinder, thisMac, type Mac } from "./mac.js";
import type { PermissionAction, PermissionId, PermissionState, PermissionView } from "./types.js";

/** What a check found out. */
export type PermissionReading = Pick<PermissionView, "state" | "parts">;

export interface PermissionOptions {
  id: PermissionId;
  /** The app as it stands in the list, e.g. "Notes Collector", and its .app. */
  subject: { name: string; path: string };
  /** Full Disk Access: files that prove it, one per part. */
  parts?: { id: string; label: string; file: string }[];
  /** Replaces the built-in check, e.g. a helper that reports its own access. It can say how each part is too. */
  read?: () => Promise<PermissionState | PermissionReading>;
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

async function readFullDisk(parts: PermissionOptions["parts"] = []): Promise<PermissionReading> {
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

  let now: PermissionReading & { waitsFor?: "answer" | "settings"; sent?: number; needsRestart?: boolean } = { state: isNetwork && !o.asked ? "before" : "checking" };
  const watching = new Set<(view: PermissionView) => void>();
  let closed = false;
  let offTimer: (() => void) | undefined;
  let checks = 0;
  /** How long this wait has been, or a check that isn't sure yet was refused. */
  const waited = lasting(time);
  let focused = true;
  /** How long the window has had the focus again after System Settings was opened. */
  const back = lasting(time);
  /** How often System Settings was opened. */
  let sent = 0;
  /** It worked, and the last check said no. A second one decides. */
  let doubted = false;
  /** How it was before System Settings was opened. */
  let before: PermissionReading = now;

  /** Null when it can't be told now. */
  const read = async (): Promise<PermissionReading | null> => {
    if (o.read) {
      const said = await o.read();
      return typeof said === "string" ? { state: said } : said;
    }
    if (isNetwork) {
      if (mac.version && isAtLeast(mac, 15) && !(mac.onANetwork ?? onANetwork)()) return null; // There is nothing to try it on.
      return { state: (await macOSBlocksTheNetwork()) ? "denied" : "granted" };
    }
    return readFullDisk(o.parts);
  };

  function view(): PermissionView {
    const { state, waitsFor, sent, parts, needsRestart = false } = now;
    return { id: o.id, state, ...(waitsFor ? { waitsFor } : {}), ...(sent ? { sent } : {}), ...page, subject: o.subject.name, ...(parts ? { parts } : {}), needsRestart };
  }

  function become(next: typeof now): void {
    if (next.state !== "waiting" && next.state !== "checking") waited.over();
    const changed = JSON.stringify(next) !== JSON.stringify(now);
    now = next;
    if (!changed || closed) return;
    const so = view();
    for (const tell of watching) tell(so);
  }

  const goesOn = () => now.state === "waiting" || now.state === "checking" || doubted;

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

  const same = (a: PermissionReading, b: PermissionReading) => a.state === b.state && JSON.stringify(a.parts) === JSON.stringify(b.parts);

  function take(said: PermissionReading): void {
    const yes = said.state === "granted" || said.state === "partly";
    if (now.state === "waiting" && now.waitsFor === "settings" && (!yes || (said.state === "partly" && same(said, before)))) {
      // Nothing new. The steps stay for who goes back and forth: it is given up once they stayed in the window.
      if (back.on() && back.seen() >= PROMPT_MS) become(yes ? said : no(said));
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
        if (waited.seen() >= PROMPT_MS && focused) become(no(said));
        return;
      case "checking":
        if (!isNetwork) return become({ ...said, state: o.asked ? "denied" : "before" });
        if (waited.seen() >= PROMPT_MS && focused) become(no(said)); // macOS may be asking right now.
    }
  }

  const no = ({ parts }: PermissionReading): typeof now => ({
    state: "denied",
    ...(parts ? { parts } : {}),
    // A program that runs already may have to start again to get it. Only its own check can tell.
    ...(!isNetwork && !o.read && o.restart && now.waitsFor === "settings" ? { needsRestart: true } : {}),
  });

  function wait(waitsFor: "answer" | "settings"): Promise<void> {
    if (now.state !== "waiting") before = now;
    waited.over();
    waited.seen();
    back.over();
    doubted = false;
    if (waitsFor === "settings") sent++;
    become({ state: "waiting", waitsFor, ...(waitsFor === "settings" ? { sent } : {}), ...(now.parts ? { parts: now.parts } : {}) });
    return check();
  }

  async function act(action: PermissionAction): Promise<void> {
    if (closed) return;
    switch (action.do) {
      case "ask":
        if (now.state !== "before") return; // macOS asks once.
        return isNetwork ? wait("answer") : act({ do: "open-settings" });
      case "open-settings":
        // What couldn't be opened isn't said to be open.
        return (await openSettings(o.id, mac)) && !closed ? wait("settings") : undefined;
      case "show-in-finder":
        back.over(); // They go on from Finder.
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

  return {
    view,
    act,
    watch(tell) {
      watching.add(tell);
      tell(view());
      if (watching.size === 1) void check();
      return () => {
        watching.delete(tell);
        if (!watching.size) plan();
      };
    },
    focus(has) {
      focused = has;
      back.over();
      if (!has) return;
      if (now.waitsFor === "settings") back.seen();
      if (!watching.size) return;
      // Straight after macOS's question an Allow may not count yet, so that gets a moment.
      if (now.waitsFor === "answer" || now.state === "checking") plan();
      else void check();
    },
    close() {
      closed = true;
      plan();
      watching.clear();
    },
  };
}
