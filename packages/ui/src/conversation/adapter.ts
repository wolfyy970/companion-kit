/**
 * The transport-agnostic contract the conversation screens read.
 *
 * Every method is the host's to implement: Profile A (RPC), Profile B
 * (loopback HTTP) and an embedded host all supply the same shape. Nothing in
 * this module performs I/O itself.
 */
import type { GroupLabels, Topic } from "./types.js";

export interface CreateTopicInput {
  title: string;
  body: string;
  waitingFor?: string;
}

export interface ConversationAdapter {
  /** Names for the three groups, e.g. { first: "Needs you", working: "Agents on it", resolved: "Recently resolved" }. */
  groupLabels: GroupLabels;
  listTopics: () => Promise<Topic[]>;
  getTopic: (id: string) => Promise<Topic>;
  /** Open a new topic. Optional: without it the screens hide the compose action. */
  createTopic?: (input: CreateTopicInput) => Promise<Topic>;
  /** Add a plain-text reply. */
  reply?: (topicId: string, text: string) => Promise<void>;
  claim?: (topicId: string) => Promise<void>;
  resolve?: (topicId: string) => Promise<void>;
  /** Move a resolved topic back into the working group. */
  reopen?: (topicId: string, note?: string) => Promise<void>;
  /** Hand the topic to another owner, with an optional note. */
  handover?: (topicId: string, target: string, note?: string) => Promise<void>;
  /** Subscribe to change notifications (SSE or poll hook); returns an unsubscribe. Clean seam for future ACP push. */
  subscribe?: (onChange: () => void) => () => void;
}

/** Wrap a plain object, enforcing that only the optional capabilities present are exposed. */
export function createConversationAdapter(adapter: ConversationAdapter): ConversationAdapter {
  return { ...adapter };
}
