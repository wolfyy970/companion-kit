/**
 * The one shape the conversation screens read.
 *
 * A topic is one thing that wants a resolution: a problem, a request, a
 * question. Its state is the group it sits in. The app decides the group and
 * names the three groups, so this module never names an app.
 *
 * Every time is an ISO 8601 string, shown in the reader's own time zone.
 */

/** Waiting on someone, being worked on, or settled. */
export type Group = "first" | "working" | "resolved";

export const GROUPS: readonly Group[] = ["first", "working", "resolved"];

export type GroupLabels = Record<Group, string>;

/** Someone who writes, owns or touches a topic. `system` is the app itself. */
export interface Who {
  name: string;
  kind: "agent" | "person" | "system";
}

/** One thing someone did to the topic. */
export interface Touch extends Who {
  /** What they did: "picked it up", "asked you". */
  action: string;
  at: string;
}

/** A quiet line between messages. */
export interface EventItem {
  type: "event";
  ev: "opened" | "claimed" | "resolved" | "note";
  at: string;
  /** Who did it, written in front of the text. */
  by?: string;
  text: string;
}

/** A message. Plain text: line breaks are kept and nothing in it is ever rendered as HTML. */
export interface MessageItem {
  type: "message";
  by: Who;
  at: string;
  /** Always shown. */
  text: string;
  /** Further paragraphs, opened in place by "Show the rest". */
  rest?: string[];
  /** Marked as what the reader is asked to do. */
  ask?: boolean;
}

export type ConversationItem = MessageItem | EventItem;

export interface Topic {
  id: string;
  title: string;
  /** One or two sentences under the title. */
  gist?: string;
  group: Group;
  /** Who has it. Without one the screens say who it waits for, or "Nobody yet". */
  owner?: Who & { note?: string };
  /** Whose it is to pick up, while nobody has it. */
  waitingFor?: string;
  /** What the reader is asked to do, shown on the card in place of the gist. */
  ask?: string;
  /** Everything anyone did, in any order. */
  people: Touch[];
  /** The latest activity: the time on the card. */
  lastAt: string;
  /** How a resolved topic was settled: "Settled by", "Closed by". */
  settledBy?: Who & { prefix: string };

  // Only the topic page reads these.
  meta?: string;
  items?: ConversationItem[];
  /** The line above the reply box. */
  status?: { tone: "working" | "waiting" | "ok"; who?: Who; text: string };
  /** The raw reading, behind one quiet disclosure. */
  raw?: string;
}
