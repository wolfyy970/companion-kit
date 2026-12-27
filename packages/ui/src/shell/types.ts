/**
 * The facts an app hands to the shell. The shell decides how they look, so there is
 * nothing here an app could lay out: words, numbers, icons from the one set, and what to do.
 */
import type { ReactNode } from "react";
import type { IconSvgElement } from "../primitives/Icon.js";

export type { IconSvgElement };

/**
 * Something that waits for the owner to act. Not a total: how many things there are stands
 * on the page. `todo` is what makes the difference, because a total has nothing to put there.
 */
export interface WaitingForOwner {
  count: number;
  /** What the owner has to do, as a verb: "review", "answer", "look at". Read as "3 to review". */
  todo: string;
  /** Something is wrong now. Without it, it can wait. */
  urgent?: boolean;
  /** Where those things are, if that is a place of its own, such as a review queue. The number is then pressed by itself. */
  leadsTo?: { href?: string; onSelect: () => void };
}

/** A place to go in the app. Three to five of them, in the order of Cmd+1 to 9. Settings isn't one: the shell adds it. */
export interface ShellPlace<Id extends string = string> {
  /** Any of the app's own ids. The type of those may have "settings" in it, and a place still can't be that. */
  id: Exclude<Id, "settings">;
  label: string;
  icon: IconSvgElement;
  waiting?: WaitingForOwner;
  /** Its address, if it has one, to open it in a new tab. A plain press only calls `onSelect`. */
  href?: string;
  testId?: string;
}

/** One thing that was picked, with its details beside the page. The shell draws the pane and closes it on Esc. */
export interface ShellInspector {
  title: string;
  subtitle?: string;
  /** Quiet buttons beside the title, such as a `CopyButton`. */
  actions?: ReactNode;
  content: ReactNode;
  onClose: () => void;
}

export interface ShellBrand {
  /** What people call the app. Always this, and never what is open in it. */
  name: string;
  /** The app's mark, 20px. A picture without a size, or with a larger one, is drawn at that. */
  mark: ReactNode;
  /** What is open, such as a product or a map, if there can be more than one. */
  open?: string;
}

/**
 * - `unknown`: nobody has answered yet, and nobody has failed to.
 * - `reconnecting`: the app tries again by itself. There is nothing for anybody to do.
 * - `offline`: it did not work. The app goes on trying, and goes on showing what it last read:
 *   the shell says how old that is, from `lastReadAt`.
 * - `unauthorized`: the server refused the access key, and the shell hides what was read with it. Only for an app in a
 *   browser: in a Mac app `FirstScreen` puts the screen for a new key in place of the whole app.
 */
export type ConnectionState = "live" | "reconnecting" | "offline" | "unauthorized" | "unknown";

/** A server or a way in that worked before, as the App Switcher shows it. Never a key. */
export interface ShellSaved {
  /** The server's address, or the way in's id. What `onSwitch` and `onForget` name it by. */
  id: string;
  /** What it is called: the app's name for it, or what the server called itself. */
  name: string;
  /** Where it is, when it is a remote server: its host, with the port when it isn't the usual one. */
  address?: string;
  /** A remote server or a way in that the app opens itself, such as data on this Mac. */
  kind?: "server" | "way";
}

/**
 * One thing a switcher switches to. A server, a way in, or anything else the app groups its work under, such as a
 * project. The shell only draws it: what a row is is the app's to say.
 */
export interface ShellSwitcherItem {
  id: string;
  name: string;
  /** A second line under the name: where it is, or what it is. */
  detail?: string;
  /** Which icon stands beside it: a server, a way in, a group of everything, or a plain thing. */
  kind?: "server" | "way" | "all" | "item";
  /** Optional custom icon for this row, overriding the default icon for `kind`. */
  icon?: IconSvgElement;
  /** A quiet count or word at the right of the row, such as how many wait there. */
  badge?: string;
  /** A hairline under this row, to set it apart from what follows. */
  dividerAfter?: boolean;
  /** Whether this row can be renamed when `switcher.onRename` is set. Defaults to true. */
  canRename?: boolean;
  /** Whether this row can be removed when `switcher.onForget` is set. Defaults to true. */
  canForget?: boolean;
}

export interface ShellSwitcherAction {
  id: string;
  label: string;
  detail?: string;
  icon?: IconSvgElement;
  onSelect: () => void;
}

/**
 * What the App Switcher switches between, when it isn't the connection's saved servers: a Mac app's saved connections
 * are filled in from `connection.saved` (see `ShellConnection`), and an app with a list of its own passes this.
 */
export interface ShellSwitcher {
  /** The heading of the menu: "Switch to", "Switch project". */
  label?: string;
  /** The id of the row that is open now. Two rows may have the same name; the id tells them apart. */
  activeId?: string;
  items: ReadonlyArray<ShellSwitcherItem>;
  onSelect: (id: string) => void;
  /** A row at the foot of the menu for one more: "Open another…". */
  onAdd?: () => void;
  addLabel?: string;
  addDetail?: string;
  /** Additional commands after the primary add action, also available in the command palette. */
  extraActions?: ReadonlyArray<ShellSwitcherAction>;
  onRename?: (id: string, name: string) => void;
  onForget?: (id: string) => void;
  /** What a row's forget button says it does: "Remove basil from saved connections". */
  forgetLabel?: (name: string) => string;
}

/**
 * Where the app reads from. The same object goes to `AppShell` and to `SettingsShell`. A Mac app gets it from
 * `shellConnection`, and an app in a browser makes it from what came of its own requests.
 */
export interface ShellConnection {
  state: ConnectionState;
  /** What was refused, as on FirstScreen. Defaults to "Access key". */
  secretLabel?: string;
  /** The server as a person knows it: "basil". It is on the bar when something is wrong, on hover, and in Settings. */
  serverLabel?: string;
  /** Which saved connection is the one that is open, by its id. Two saved connections can have the same name. */
  serverId?: string;
  /** The app may look and change nothing. */
  readOnly?: boolean;
  /** The last good read, ISO 8601: "Live, read just now". Absent, nothing has been read yet. */
  lastReadAt?: string;
  /** What is wrong while it is offline, in a sentence, if it is something else than that the server doesn't answer. */
  problem?: string;
  /** macOS keeps the app from the network, and this opens where it is allowed. It takes the place of trying again. */
  onOpenSystemSettings?: () => void;
  /** The window got the focus, or lost it. The strip over the page tells, so that a switch in System Settings is noticed. */
  onWindowFocus?: (has: boolean) => void;
  /** Try again now. */
  onReconnect?: () => void;
  /** Somebody pressed that, and it is under way. */
  trying?: boolean;
  /** Go and choose another server. Without it the app has only this one. */
  onChangeServer?: () => void;
  /**
   * Saved connections to switch between with one press, most recently used first. Absent or empty: no switcher, the
   * app has only this one.
   */
  saved?: ReadonlyArray<ShellSaved>;
  /** Open a saved connection, by its id. Only what a person does: nothing switches by itself. */
  onSwitch?: (id: string) => void;
  /** Give a saved connection another name. */
  onRename?: (id: string, name: string) => void;
  /** Forget a saved connection, and the key of that server only. */
  onForget?: (id: string) => void;
  /** Shown in Settings only. */
  address?: string;
  /** Shown in Settings only. */
  latencyMs?: number;
  /** What is sent could be read by others on the network. Shown in Settings only. */
  unencrypted?: boolean;
}

/** The words for each state, the same wherever it is shown. */
export const STATE_WORDS: Record<ConnectionState, string> = {
  live: "Live",
  reconnecting: "Reconnecting",
  offline: "Offline",
  unauthorized: "Access key refused",
  unknown: "Connecting",
};

export function stateWords(state: ConnectionState, secretLabel?: string): string {
  return state === "unauthorized" && secretLabel !== undefined ? `${secretLabel} refused` : STATE_WORDS[state];
}
