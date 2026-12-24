import { useEffect, useId, useRef, type ReactNode } from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { IconButton } from "./Button.js";
import { useOnTop } from "./on-top.js";
import { useOutOfSight } from "./out-of-sight.js";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accessible dialog title. */
  title: string;
  /** Optional supporting sentence under the title. */
  description?: ReactNode;
  /** Optional footer row, usually the primary and cancel actions. */
  footer?: ReactNode;
  /** Close when the backdrop is clicked. Default true. */
  closeOnBackdrop?: boolean;
  /** Close on the Escape key. Default true. */
  closeOnEscape?: boolean;
  /** Hide the built-in close button in the header. */
  hideClose?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * A plain, non-destructive modal dialog (settings editors, details, forms).
 * ConfirmDialog remains the specialisation for irreversible actions.
 * Escape and a backdrop click close the dialog; focus moves inside on open.
 */
export function Dialog({
  open: wanted,
  onOpenChange,
  title,
  description,
  footer,
  closeOnBackdrop = true,
  closeOnEscape = true,
  hideClose = false,
  className,
  children,
}: DialogProps) {
  const open = !useOutOfSight() && wanted;
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onTop = useRef(useOnTop(open)).current;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // What lies over this one has taken the key, or takes it.
      if (e.key !== "Escape" || !closeOnEscape || e.defaultPrevented || !onTop()) return;
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeOnEscape, onOpenChange, onTop]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("button, a, input, select, textarea, [tabindex]")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="ck-dialog-layer" data-open="true">
      <div
        className="ck-dialog-backdrop"
        data-testid="dialog-backdrop"
        onClick={() => {
          if (closeOnBackdrop) onOpenChange(false);
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className={["ck-dialog", className].filter(Boolean).join(" ")}
        onKeyDown={(e) => {
          if (e.key === "Escape" && closeOnEscape) {
            e.preventDefault();
            e.stopPropagation();
            onOpenChange(false);
          }
        }}
      >
        <div className="ck-dialog__head">
          <div className="ck-dialog__head-text">
            <h2 id={titleId} className="ck-dialog__title">
              {title}
            </h2>
            {description ? (
              <div id={descId} className="ck-dialog__desc">
                {description}
              </div>
            ) : null}
          </div>
          {hideClose ? null : <IconButton label="Close" icon={Cancel01Icon} size="sm" onClick={() => onOpenChange(false)} />}
        </div>
        {children !== undefined && children !== null ? <div className="ck-dialog__body">{children}</div> : null}
        {footer ? <div className="ck-dialog__footer">{footer}</div> : null}
      </div>
    </div>
  );
}
