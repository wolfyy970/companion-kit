import type { ConversationAdapter } from "./adapter.js";
import { ConversationBoard, type ConversationBoardProps } from "./ConversationBoard.js";

export type ConversationAppProps = Omit<ConversationBoardProps, "adapter"> & { adapter: ConversationAdapter };

/** Alias of ConversationBoard: the ready-made conversation screen for a ConversationAdapter. */
export function ConversationApp(props: ConversationAppProps) {
  return <ConversationBoard {...props} />;
}
