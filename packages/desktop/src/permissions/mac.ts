import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import type { PermissionId, PermissionView } from "./types.js";

/** What there is of macOS here. Tests bring their own. */
export interface Mac {
  /** "27.0.1", or null when this isn't a Mac. */
  version: string | null;
  /** Runs `/usr/bin/open`. False when it couldn't open that. */
  open(args: string[]): Promise<boolean>;
  /** Whether it is on a network with others in it. This Mac's own addresses tell, unless a test does. */
  onANetwork?(): boolean;
}

function readVersion(): string | null {
  if (process.platform !== "darwin") return null;
  try {
    const said = readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8");
    return /<key>ProductVersion<\/key>\s*<string>([\d.]+)<\/string>/.exec(said)?.[1] ?? null;
  } catch {
    return null;
  }
}

export const thisMac: Mac = {
  version: readVersion(),
  open: (args) => new Promise((done) => (process.platform === "darwin" ? void execFile("/usr/bin/open", args, (error) => done(!error)) : done(false))),
};

/** Whether this macOS is at least that one. What isn't known counts as the newest. */
export function isAtLeast({ version }: Pick<Mac, "version">, major: number, minor = 0): boolean {
  if (!version) return true;
  const [a = 0, b = 0] = version.split(".").map(Number);
  return a > major || (a === major && b >= minor);
}

const PRIVACY = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension";
const PRIVACY_BEFORE = "x-apple.systempreferences:com.apple.preference.security";
/** Privacy & Security itself. */
const PRIVACY_PAGE = [PRIVACY, PRIVACY_BEFORE];

export interface SettingsPage extends Pick<PermissionView, "opens" | "pageName" | "add"> {
  /** To be tried in this order. */
  addresses: string[];
}

/**
 * Where a permission is in System Settings. macOS gives no sign when an address leads one page too far up, so what is
 * known about each version is written down here.
 */
export function settingsPage(id: PermissionId, mac: Pick<Mac, "version">): SettingsPage {
  switch (id) {
    case "local-network":
      // No address is known to open this page: macOS 27.0.1's own list has 28 pages, and not this one.
      return { opens: "privacy", pageName: "Local Network", add: isAtLeast(mac, 27, 2) ? "plus" : "asks", addresses: PRIVACY_PAGE };
    case "full-disk-access":
      // From 27.3 the address stops at Privacy & Security, and nothing can be dropped on the list.
      return isAtLeast(mac, 27, 3)
        ? { opens: "privacy", pageName: "Full Disk Access", add: "plus", addresses: PRIVACY_PAGE }
        : { opens: "page", pageName: "Full Disk Access", add: "drag", addresses: PRIVACY_PAGE.map((page) => `${page}?Privacy_AllFiles`) };
  }
}

/** Opens System Settings there. Only ever after a press. */
export async function openSettings(id: PermissionId, mac: Mac): Promise<boolean> {
  for (const address of settingsPage(id, mac).addresses) if (await mac.open([address])) return true;
  return false;
}

export const showInFinder = (path: string, mac: Mac): Promise<boolean> => mac.open(["-R", path]);

/** The .app this program runs from, if it does. */
export function runningApp(program = process.execPath): string | undefined {
  const end = program.indexOf(".app/");
  return end < 0 ? undefined : program.slice(0, end + 4);
}
