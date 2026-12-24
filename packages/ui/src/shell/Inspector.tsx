import { useEffect, useId, useRef } from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { IconButton } from "../primitives/Button.js";
import type { ShellInspector } from "./types.js";

/**
 * The pane on the right with the details of one thing, 380px wide, and the whole window
 * where that is narrow. The shell draws it from the app's facts and closes it on Esc.
 * While it is open the focus is in it, and afterwards where it was.
 */
export function Inspector({ title, subtitle, actions, content, onClose }: ShellInspector) {
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => before?.focus?.();
  }, []);

  return (
    <aside ref={ref} className="ck-inspector" aria-labelledby={titleId} tabIndex={-1}>
      <header className="ck-inspector__head">
        <div className="ck-inspector__titles">
          <h2 id={titleId} className="ck-inspector__title">
            {title}
          </h2>
          {subtitle ? <p className="ck-inspector__subtitle">{subtitle}</p> : null}
        </div>
        {actions ? <div className="ck-inspector__actions">{actions}</div> : null}
        <IconButton label="Close details" icon={Cancel01Icon} size="sm" onClick={onClose} />
      </header>
      <div className="ck-inspector__body">{content}</div>
    </aside>
  );
}
