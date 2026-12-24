import { useEffect, useRef, type ReactNode } from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { IconButton } from "../primitives/Button.js";

export interface InspectorDrawerProps {
  title: string;
  subtitle?: string;
  open: boolean;
  onClose: () => void;
  /** Quiet actions in the header, e.g. a CopyButton or a menu trigger. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * The standard 380px right-hand detail pane. Esc closes it (the shell also
 * listens, but the pane handles its own focus first). On phones it becomes a
 * full-height sheet over the content.
 */
export function InspectorDrawer({ title, subtitle, open, onClose, actions, children, className }: InspectorDrawerProps) {
  const ref = useRef<HTMLElement>(null);
  const titleId = `ck-inspector-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    ref.current?.addEventListener("keydown", onKey);
    return () => {
      ref.current?.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div className="ck-inspector-backdrop" onClick={onClose} />
      <aside
        ref={ref}
        className={["ck-inspector", className].filter(Boolean).join(" ")}
        role="complementary"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="ck-inspector__head">
          <div className="ck-inspector__titles">
            <h2 id={titleId} className="ck-inspector__title">
              {title}
            </h2>
            {subtitle ? <p className="ck-inspector__subtitle">{subtitle}</p> : null}
          </div>
          {actions ? <div className="ck-inspector__actions">{actions}</div> : null}
          <IconButton label="Close inspector" icon={Cancel01Icon} size="sm" onClick={onClose} />
        </header>
        <div className="ck-inspector__body">{children}</div>
      </aside>
    </>
  );
}
