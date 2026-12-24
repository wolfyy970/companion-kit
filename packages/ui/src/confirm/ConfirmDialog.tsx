import { useEffect, useId, useState, type ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogContent } from "@ui-sdk/react/dialog";
import { Alert02Icon } from "@hugeicons/core-free-icons";
import { Icon } from "../primitives/Icon.js";
import { Button } from "../primitives/Button.js";
import { useOutOfSight } from "../primitives/out-of-sight.js";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Written to data-agent-confirm on the confirm button. */
  actionId: string;
  title: string;
  /** Plain sentence about what will happen. */
  description?: ReactNode;
  /** Label of the inverted confirm action. */
  confirmLabel: string;
  cancelLabel?: string;
  /** When set, the operator must type this exact text before the confirm button enables. */
  confirmText?: string;
  /** Destructive actions get the same inverted ink button; the words carry the weight. */
  tone?: "default" | "danger";
  /** Optional glyph override. */
  icon?: ReactNode;
  pending?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
}

/**
 * Tier 1 confirmation for irreversible or high-stakes actions.
 * Modal on desktop, bottom sheet at <= 680px (the CSS owns the shape).
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  actionId,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  confirmText,
  tone = "default",
  icon,
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const fieldId = useId();
  const outOfSight = useOutOfSight();

  useEffect(() => {
    if (open) setTyped("");
  }, [open]);

  const guardOk = !confirmText || typed === confirmText;

  const cancel = () => {
    // While a confirm is in flight the dialog is locked: no backdrop click, no Esc,
    // no Cancel. The action has already been dispatched and must settle first.
    if (pending) return;
    onCancel?.();
    onOpenChange(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };

  const confirm = async () => {
    if (!guardOk || pending) return;
    await onConfirm();
  };

  return (
    <Dialog open={open && !outOfSight} onOpenChange={handleOpenChange} modal dismissible={!pending} closeOnOutsidePress={!pending}>
      <DialogBackdrop className="ck-confirm-backdrop" data-pending={pending || undefined} />
      <DialogContent className="ck-confirm" data-tone={tone} data-confirm-action={actionId} data-pending={pending || undefined} onKeyDown={(e) => {
        // It is still there for a moment after it was closed, with the focus in it.
        if (e.key === "Escape" && open && !outOfSight) {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}>
        <div className="ck-confirm__head">
          <span className="ck-confirm__glyph" aria-hidden="true">
            {icon ?? <Icon icon={Alert02Icon} size={18} />}
          </span>
          <h2 className="ck-confirm__title">{title}</h2>
        </div>
        {description ? <div className="ck-confirm__desc">{description}</div> : null}
        {confirmText ? (
          <div className="ck-confirm__guard">
            <label htmlFor={fieldId} className="ck-field__label">
              Type <span className="ck-mono">{confirmText}</span> to confirm
            </label>
            <input
              id={fieldId}
              className="ck-input ck-mono"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              disabled={pending}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && guardOk) {
                  e.preventDefault();
                  void confirm();
                }
              }}
            />
          </div>
        ) : null}
        <div className="ck-confirm__actions">
          <Button variant="quiet" onClick={cancel} disabled={pending}>
            {cancelLabel}
          </Button>
          <Button
            variant="inverted"
            data-agent-confirm={actionId}
            disabled={!guardOk}
            pending={pending}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
