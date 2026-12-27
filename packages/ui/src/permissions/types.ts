/**
 * What the card and the guide are told about a macOS permission, and what they send back: plain data, over whatever
 * bridge the app has. The same shapes are in
 * @companion/desktop, src/permissions/types.ts, which makes them; its test/open-types.ts keeps the two equal.
 */

/** Only what works. Another permission gets its id with its code. */
export type PermissionId = "local-network" | "full-disk-access";

export type PermissionState =
  | "checking" // Not known yet. Draw nothing.
  | "before" // Never asked, as far as the app knows.
  | "waiting" // macOS is asking, or System Settings was opened: `waitsFor` says which.
  | "granted"
  | "partly" // Some of `parts` work: macOS 27.3 can allow single folders.
  | "denied"; // Refused, turned off, or never answered. macOS won't ask again.

export interface PermissionView {
  id: PermissionId;
  state: PermissionState;
  /** While waiting: for the answer to macOS's question, or for the switch in System Settings. */
  waitsFor?: "answer" | "settings";
  /** While waiting for System Settings: how often it was opened. A new number is a new press, and brings back a guide that was closed. */
  sent?: number;
  /** Where the button leads on this macOS: the page itself, or one page early. */
  opens: "page" | "privacy";
  /** What the page is called on this macOS. */
  pageName: string;
  /** How it gets into the list on this macOS. */
  add: "asks" | "drag" | "plus";
  /** What stands in the list, when that isn't the app itself. */
  subject?: string;
  parts?: { id: string; label: string; on: boolean }[];
  /** The person came back from System Settings and the check still says no: it may only need a restart. */
  needsRestart: boolean;
}

export type PermissionAction =
  | { do: "ask" }
  | { do: "open-settings" }
  | { do: "show-in-finder" }
  | { do: "restart" }
  /** Not now. Also when the person is done with the card: the app puts it away. */
  | { do: "later" };
