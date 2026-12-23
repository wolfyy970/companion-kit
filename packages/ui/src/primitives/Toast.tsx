import { useEffect, useState, type ReactNode } from "react";

export interface ToastItem {
  id: string;
  message: string;
  tone?: "neutral" | "ok" | "warn" | "danger";
  action?: { label: string; onClick: () => void };
  /** Auto-dismiss after this many ms. Default 4000. 0 keeps it until dismissed. */
  duration?: number;
}

export interface ToastRegionProps {
  toasts: ReadonlyArray<ToastItem>;
  onDismiss: (id: string) => void;
}

/** A bottom-center toast stack, polite live region. Never carries a status fill. */
export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  return (
    <div className="ck-toast-region" role="status" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastCard({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const ms = toast.duration ?? 4000;
    if (ms <= 0) return;
    const timer = setTimeout(() => onDismiss(toast.id), ms);
    return () => clearTimeout(timer);
  }, [toast.id, toast.duration, onDismiss]);
  return (
    <div className="ck-toast" data-tone={toast.tone ?? "neutral"}>
      <span className="ck-toast__msg">{toast.message}</span>
      {toast.action ? (
        <button
          type="button"
          className="ck-toast__action"
          onClick={() => {
            toast.action?.onClick();
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" className="ck-toast__close" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
        <span aria-hidden="true">&times;</span>
      </button>
    </div>
  );
}

/** Small helper for host apps: a queue with `push` and auto-expire ids. */
export function useToastQueue(): { toasts: ToastItem[]; push: (t: Omit<ToastItem, "id">) => string; dismiss: (id: string) => void } {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  let counter = 0;
  return {
    toasts,
    push(t) {
      const id = `toast-${Date.now()}-${counter++}`;
      setToasts((prev) => [...prev, { ...t, id }]);
      return id;
    },
    dismiss(id) {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
  };
}

export function Toast({ message, tone = "neutral", children }: { message: string; tone?: ToastItem["tone"]; children?: ReactNode }) {
  return (
    <div className="ck-toast" data-tone={tone}>
      <span className="ck-toast__msg">{message}</span>
      {children}
    </div>
  );
}
