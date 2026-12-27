/**
 * One macOS permission, in every state it can be in: what the app needs it for, what is wrong, and the one thing to do.
 * It draws what `createPermission` in @companion/desktop says. `FirstScreen` has it for Local Network by itself.
 */
import { useId, type ReactNode } from "react";
import { Button } from "../primitives/Button.js";
import type { PermissionAction, PermissionView } from "./types.js";
import { contentOf, type About, type CardContent, type PermissionWords } from "./words.js";

export interface PermissionCardProps {
  /** What people call the app. */
  app: string;
  mark: ReactNode;
  /** The state as it was last heard. Null until then. */
  view: PermissionView | null;
  /** With `later` the person is done with the card: put it away. */
  onAction: (action: PermissionAction) => void;
  /** Why, and what works without it. The kit has these for Local Network. */
  words?: PermissionWords;
}

export function PermissionCard({ app, mark, view, onAction, words }: PermissionCardProps) {
  const title = useId();
  const content = view && contentOf({ app, view, words });
  if (!content) return null;
  return (
    <section className="ck-permission" data-state={view.state} aria-labelledby={title}>
      <header className="ck-permission__head">
        <span className="ck-permission__mark" aria-hidden="true">
          {mark}
        </span>
        {/* Read out when it changes: it does so by itself, while the person is in System Settings. */}
        <h2 id={title} aria-live="polite">
          {content.title}
        </h2>
      </header>
      <PermissionBody content={content} onAction={onAction} />
    </section>
  );
}

/** What is under the title, for a screen that has a title of its own. `more` stands after the buttons. */
export function PermissionBody({ content, onAction, more }: { content: CardContent; onAction: PermissionCardProps["onAction"]; more?: ReactNode }) {
  return (
    <div className="ck-permission__body">
      {content.text}
      {content.buttons.length || more ? (
        <div className="ck-permission__buttons">
          {/* By their place, so that the focus stays on the one that was pressed when its words change. */}
          {content.buttons.map(({ label, action, main }, i) => (
            <Button key={i} variant={main ? "primary" : "secondary"} onClick={() => onAction(action)}>
              {label}
            </Button>
          ))}
          {more}
        </div>
      ) : null}
    </div>
  );
}

/** The same without a frame of its own, in the middle of another screen. */
export function PermissionInset({ onAction, ...about }: About & Pick<PermissionCardProps, "onAction">) {
  const content = contentOf(about);
  if (!content) return null;
  return (
    <div className="ck-permission ck-permission--inset" data-state={about.view.state}>
      <h3>{content.title}</h3>
      <PermissionBody content={content} onAction={onAction} />
    </div>
  );
}
