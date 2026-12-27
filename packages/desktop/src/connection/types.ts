/**
 * What the first screen is told and what it sends back: plain data, so it can go over any bridge.
 * `@companion/ui` has the same shapes in src/open/types.ts; packages/desktop/test/open-types.ts keeps them equal.
 * A key is never part of the view.
 */

import type { PermissionView } from "../permissions/types.js";

/** A server as a person sees it. `id` is its address, or a way in, and is what an action names. */
export interface ServerView {
  id: string;
  /** What it calls itself, or the first part of its address. Only a label. */
  name: string;
  /** Where a key for it would go: its host, the port when it isn't the usual one, and https when it is. */
  address: string;
}

export interface FoundServer extends ServerView {
  /** It was found before, and didn't answer the last searches. It keeps its place. */
  quiet?: true;
}

/**
 * A server or a way in that worked before, kept to come back to with one press. The secret is never part of it: a
 * remote server's key stays in the Keychain, under its address, and a way in's key is only ever held in memory.
 */
export interface SavedServer extends ServerView {
  /** A remote server (its id is an address) or a way in (its id is the way's). */
  kind: "server" | "way";
}

/** A way in that the app opens itself, such as data on this Mac. */
export interface WayView {
  id: string;
  label: string;
  about: string;
  button: string;
}

export type Problem =
  | "address" // What was typed is not an address.
  | "plain-http" // Plain http to somewhere outside the network.
  | "no-answer"
  | "blocked" // macOS keeps the app from the network, so it can't tell whether the server answers.
  | "no-network" // This Mac isn't on one.
  | "not-it" // Something else answers there.
  | "trouble" // It answers that something is wrong with it.
  | "wrong-key"
  | "too-little" // The key is right, and doesn't allow enough.
  | "taken-back" // The key that used to work is refused.
  | "keychain" // The Keychain didn't give the key.
  | "not-kept" // The Keychain didn't take the key.
  | "way"; // A way in failed; `said` has the app's words.

/** Something a way in has to ask first. */
export interface Question {
  title?: string;
  text: string;
  facts?: ReadonlyArray<readonly [name: string, value: string]>;
  /** The label of a box to type into. */
  field?: string;
  /** The first is the main one. */
  answers: ReadonlyArray<{ id: string; label: string }>;
}

export interface OpenView {
  /**
   * opening: at launch, the server used last. choosing: the list. key: `server` wants one.
   * asking: a way in has a question. away: `server` doesn't answer, and is tried again. in: it is open.
   */
  at: "opening" | "choosing" | "key" | "asking" | "away" | "in";
  /** The one all of this is about. While choosing: the one that was pressed, if any. */
  server: ServerView | null;
  /** The server is being asked right now. */
  trying: boolean;
  /** Why the last try didn't work. */
  problem: Problem | null;
  /** An address kept from before that `problem` keeps from being opened. It is there to be corrected. */
  unused?: string;
  /** The words of a way in: what it is doing, or with the problem "way" what went wrong. */
  said?: string;
  /** Asked by a way in. Its number is what an answer names. */
  question?: Question & { id: number };
  /** When `server` last answered, ISO 8601. While it is open this may be 20 seconds behind. */
  answeredAt?: string;
  /** Whose things are on the screen. They stay while it is away or another is chosen, and go when its key does. */
  open: { server: ServerView; turn: number } | null;
  /** There is something to go back to. */
  back: boolean;
  /**
   * Saved connections, most recently used first, and never two with the same id. The one that is open is the first.
   * Each is something that has worked, so it can be switched to later. Null or absent means none is kept.
   */
  saved?: SavedServer[];
  /** What is on the network. The order never changes while it is shown. */
  found: FoundServer[];
  /**
   * "blocked": macOS doesn't let the app use the local network. The person has to allow it in System Settings.
   * "before": nobody ever searched. The first search makes macOS ask, so it starts with "find".
   */
  search: "before" | "looking" | "done" | "failed" | "blocked";
  /** macOS's Local Network, while there is something to say about it: on the list, or with the problem "blocked". */
  permission?: PermissionView;
  ways: WayView[];
}

/** What a person can do. Each names what it is for, so a stale window can't act on something else. */
export type OpenAction =
  | { do: "connect"; server: string }
  | { do: "address"; address: string }
  | { do: "key"; server: string; key: string }
  | { do: "way"; way: string }
  | { do: "answer"; question: number; answer: string; text?: string }
  | { do: "again" }
  /** Starts the very first search. */
  | { do: "find" }
  /** The window got the focus: macOS may have been told something else meanwhile. */
  | { do: "look" }
  /** The window lost the focus. It may be macOS's own question that has it, so nothing is blamed on macOS yet. */
  | { do: "look-away" }
  /** Opens System Settings where Local Network is turned on. */
  | { do: "open-settings" }
  | { do: "show-in-finder" }
  | { do: "choose" }
  | { do: "back" }
  | { do: "sign-out" }
  /** Opens a saved connection by its id, with a new turn. Only what a person does: nothing switches by itself. */
  | { do: "switch"; id: string }
  /** Gives a saved connection another name, trimmed and not too long. */
  | { do: "rename"; id: string; name: string }
  /** Removes a saved connection. A remote server's key goes with it unless `deleteKey` is false. */
  | { do: "forget"; id: string; deleteKey?: boolean };
