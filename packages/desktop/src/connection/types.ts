/**
 * What the first screen is told and what it sends back: plain data, so it can go over any bridge.
 * `@companion/ui` has the same shapes in src/open/types.ts; packages/desktop/test/open-types.ts keeps them equal.
 * A key is never part of the view.
 */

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
  /** What is on the network. The order never changes while it is shown. */
  found: FoundServer[];
  /** "blocked": macOS doesn't let the app use the local network. The person has to allow it in System Settings. */
  search: "looking" | "done" | "failed" | "blocked";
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
  | { do: "choose" }
  | { do: "back" }
  | { do: "sign-out" };
