/**
 * What to do in System Settings, for the small window beside it: `createSettingsGuide` in @companion/desktop opens and
 * closes that. It fills its window.
 */
import type { ReactNode } from "react";
import { Button } from "../primitives/Button.js";
import type { PermissionAction, PermissionView } from "./types.js";
import { Line, Steps, Working, isDragged } from "./words.js";

export interface SettingsGuideProps {
  /** What people call the app. */
  app: string;
  /** The app as it stands in the list, and its icon. */
  subject: { name: string; icon: ReactNode };
  /** The state as it was last heard. Null until then. */
  view: PermissionView | null;
  onAction: (action: PermissionAction) => void;
}

export function SettingsGuide({ app, subject, view, onAction }: SettingsGuideProps) {
  const done = view?.state === "granted";
  return (
    <div className="ck-guide ck-root">
      <div className="ck-guide__drag electrobun-webkit-app-region-drag" />
      {view ? (
        <main className="ck-guide__body">
          <header className="ck-guide__head">
            <span className="ck-permission__mark" aria-hidden="true">
              {subject.icon}
            </span>
            <h1>{done ? view.pageName : view.id === "local-network" ? `Turn on ${view.pageName}` : `Add ${subject.name}`}</h1>
          </header>
          {done ? null : <Steps app={app} view={{ ...view, subject: subject.name }} />}
          <div role="status">{done ? <Line tone="ok">{view.pageName} is on.</Line> : <Working>Waiting for {view.pageName}…</Working>}</div>
          {isDragged(view) && !done ? (
            <Button size="sm" onClick={() => onAction({ do: "show-in-finder" })}>
              Show in Finder
            </Button>
          ) : null}
        </main>
      ) : null}
    </div>
  );
}
