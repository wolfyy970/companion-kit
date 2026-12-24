/**
 * @companion/ui/conversation: the shared conversation screens, a board and a
 * list of topics, and the conversation about one of them. They know nothing
 * about the app they are in: the host supplies topics, group labels, actions
 * and a ConversationAdapter. Import conversation.css (or @companion/ui/styles.css)
 * beside this module.
 */
export type {
  ConversationItem,
  EventItem,
  Group,
  GroupLabels,
  MessageItem,
  Topic,
  Touch,
  Who,
} from "./types.js";
export { GROUPS } from "./types.js";
export { TopicBoard, TopicList, type TopicsProps } from "./TopicBoard.js";
export { TopicPage, type TopicPageProps } from "./TopicPage.js";
export { ViewSwitch, type ConversationView } from "./ViewSwitch.js";
export { BackIcon, CheckIcon, PlusIcon } from "./icons.js";
export { ago, at, clock, dayDivider, dayLabel, fullStamp, localDay, parseWhen } from "../time.js";
export { hueOf, initials, initialsFor } from "./words.js";
export { createConversationAdapter, type ConversationAdapter, type CreateTopicInput } from "./adapter.js";
export { ConversationApp, type ConversationAppProps } from "./ConversationApp.js";
export { ConversationBoard, TopicActions, type ConversationBoardProps } from "./ConversationBoard.js";
