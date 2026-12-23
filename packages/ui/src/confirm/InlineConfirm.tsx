import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export interface InlineConfirmProps {
  /** Written to data-agent-confirm on the confirm pill. */
  actionId: string;
  /** The quiet trigger's words, e.g. "Claim". */
  label: ReactNode;
  /** The confirm pill's words, e.g. "Confirm claim". Defaults to the label. */
  confirmLabel?: ReactNode;
  onConfirm: () => void | Promise<void>;
  /** Optional cancel target beside the pill. */
  cancelLabel?: string;
  disabled?: boolean;
  /** How long the pill stays armed, in ms. Default 5000. */
  timeoutMs?: number;
  className?: string;
  pending?: boolean;
}

/**
 * Tier 2 confirmation: a two-tap, auto-expiring pill for fast, reversible
 * operational toggles (safe at 375px). The first tap arms it; a second tap
 * within five seconds confirms; otherwise it quietly resets.
 */
export function InlineConfirm({
  actionId,
  label,
  confirmLabel,
  onConfirm,
  cancelLabel = "Cancel",
  disabled = false,
  timeoutMs = 5000,
  className,
  pending = false,
}: InlineConfirmProps) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => clear, [clear]);

  const arm = () => {
    if (disabled || busy) return;
    setArmed(true);
    clear();
    timer.current = setTimeout(() => {
      setArmed(false);
      timer.current = null;
    }, timeoutMs);
  };

  const disarm = () => {
    clear();
    setArmed(false);
  };

  const confirm = async () => {
    if (busy || pending) return;
    disarm();
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  const rootClass = ["ck-inline-confirm", className].filter(Boolean).join(" ");
  const isBusy = busy || pending;

  if (!armed) {
    return (
      <span className={rootClass} data-armed="false">
        <button type="button" className="ck-btn ck-btn--quiet ck-inline-confirm__trigger" disabled={disabled} onClick={arm}>
          {label}
        </button>
      </span>
    );
  }

  return (
    <span className={rootClass} data-armed="true" role="group" aria-label="Confirm action">
      <button
        type="button"
        className="ck-btn ck-btn--inverted ck-inline-confirm__confirm"
        data-agent-confirm={actionId}
        disabled={isBusy}
        onClick={() => void confirm()}
      >
        {isBusy ? <span className="ck-spinner ck-spinner--sm" aria-hidden="true" /> : null}
        {confirmLabel ?? label}
      </button>
      <button type="button" className="ck-inline-confirm__cancel" onClick={disarm} disabled={isBusy}>
        {cancelLabel}
      </button>
      <span className="ck-inline-confirm__timer" aria-hidden="true" style={{ animationDuration: `${timeoutMs}ms` }} />
    </span>
  );
}
