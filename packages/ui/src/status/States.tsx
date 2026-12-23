import type { ReactNode } from "react";
import { Alert02Icon, ArrowRight01Icon, CircleArrowReload01Icon, InformationCircleIcon, Search01Icon, LockPasswordIcon } from "@hugeicons/core-free-icons";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { Button, ButtonProps } from "../primitives/Button.js";
import { CopyButton } from "../primitives/CopyButton.js";

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: IconSvgElement;
  /** Primary action, e.g. "Add a server" or "Create the first item". */
  action?: { label: string; onClick: () => void; icon?: IconSvgElement };
  /** Secondary quiet action. */
  secondary?: { label: string; onClick: () => void };
  children?: ReactNode;
  className?: string;
}

/** Quiet empty state: a glyph on --color-well, one sentence, one action. */
export function EmptyState({ title, description, icon = Search01Icon, action, secondary, children, className }: EmptyStateProps) {
  return (
    <div className={["ck-state", className].filter(Boolean).join(" ")} data-kind="empty" role="status">
      <span className="ck-state__glyph" aria-hidden="true">
        <Icon icon={icon} size={20} />
      </span>
      <h2 className="ck-state__title">{title}</h2>
      {description ? <p className="ck-state__desc">{description}</p> : null}
      {children}
      {(action || secondary) && (
        <div className="ck-state__actions">
          {action ? (
            <Button variant="primary" icon={action.icon} onClick={action.onClick}>
              {action.label}
            </Button>
          ) : null}
          {secondary ? (
            <Button variant="quiet" onClick={secondary.onClick}>
              {secondary.label}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export interface ErrorStateProps {
  title?: string;
  /** What went wrong, in plain words. */
  description?: string;
  /** Technical line, shown in mono under a quiet label. Never a stack trace. */
  detail?: string;
  onRetry?: () => void;
  retryLabel?: string;
  onOpenSettings?: () => void;
  children?: ReactNode;
  className?: string;
}

/** An error with one clear next step. Status color appears only in the glyph. */
export function ErrorState({ title = "Something went wrong", description, detail, onRetry, retryLabel = "Try again", onOpenSettings, children, className }: ErrorStateProps) {
  return (
    <div className={["ck-state", className].filter(Boolean).join(" ")} data-kind="error" role="alert">
      <span className="ck-state__glyph ck-state__glyph--danger" aria-hidden="true">
        <Icon icon={Alert02Icon} size={20} />
      </span>
      <h2 className="ck-state__title">{title}</h2>
      {description ? <p className="ck-state__desc">{description}</p> : null}
      {detail ? <code className="ck-state__detail ck-mono">{detail}</code> : null}
      {children}
      {(onRetry || onOpenSettings) && (
        <div className="ck-state__actions">
          {onRetry ? (
            <Button variant="secondary" icon={CircleArrowReload01Icon} onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}
          {onOpenSettings ? (
            <Button variant="quiet" onClick={onOpenSettings}>
              Open Settings
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export interface RecoveryStateProps {
  /** What was lost or out of date. */
  title: string;
  description?: string;
  /** The moment of the last good read, already formatted. */
  lastReadAt?: string;
  onReconnect?: () => void;
  onOpenSettings?: () => void;
  children?: ReactNode;
  className?: string;
}

/**
 * The recovery panel: shown in place of stale content when the app cannot
 * prove its data is current. Never pretends the last read is live.
 */
export function RecoveryState({ title, description, lastReadAt, onReconnect, onOpenSettings, children, className }: RecoveryStateProps) {
  return (
    <div className={["ck-state", className].filter(Boolean).join(" ")} data-kind="recovery" role="status">
      <span className="ck-state__glyph ck-state__glyph--warn" aria-hidden="true">
        <Icon icon={InformationCircleIcon} size={20} />
      </span>
      <h2 className="ck-state__title">{title}</h2>
      {description ? <p className="ck-state__desc">{description}</p> : null}
      {lastReadAt ? (
        <p className="ck-state__meta">
          Last good read <span className="ck-mono">{lastReadAt}</span>
        </p>
      ) : (
        <p className="ck-state__meta">No read has succeeded yet.</p>
      )}
      {children}
      {(onReconnect || onOpenSettings) && (
        <div className="ck-state__actions">
          {onReconnect ? (
            <Button variant="primary" icon={CircleArrowReload01Icon} onClick={onReconnect}>
              Reconnect
            </Button>
          ) : null}
          {onOpenSettings ? (
            <Button variant="quiet" onClick={onOpenSettings}>
              Open Settings
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export interface OneTimeTokenRevealProps {
  /** The secret shown exactly once. */
  token: string;
  /** What the token is for, e.g. "Read and write key". */
  label: string;
  /** Returns the clipped/scoped key for copying; defaults to `token`. */
  onCopy?: (token: string) => void | Promise<void>;
  onDismiss?: () => void;
  className?: string;
}

/**
 * Shows a one-time token a single time with copy affordances and an explicit
 * warning that it cannot be recovered after leaving.
 */
export function OneTimeTokenReveal({ token, label, onCopy, onDismiss, className }: OneTimeTokenRevealProps) {
  return (
    <div className={["ck-token-reveal", className].filter(Boolean).join(" ")} role="region" aria-label={`${label} (shown once)`}>
      <div className="ck-token-reveal__head">
        <span className="ck-token-reveal__glyph" aria-hidden="true">
          <Icon icon={LockPasswordIcon} size={16} />
        </span>
        <div>
          <strong className="ck-token-reveal__label">{label}</strong>
          <p className="ck-token-reveal__warn">Copy this now. It will not be shown again after you leave this screen.</p>
        </div>
      </div>
      <div className="ck-token-reveal__row">
        <code className="ck-token-reveal__value ck-mono" data-testid="one-time-token">
          {token}
        </code>
        <CopyButton value={token} onCopy={onCopy} label="Copy key" copiedLabel="Copied" />
      </div>
      {onDismiss ? (
        <Button variant="quiet" size="sm" iconRight={ArrowRight01Icon} onClick={onDismiss} className="ck-token-reveal__dismiss">
          I have saved it
        </Button>
      ) : null}
    </div>
  );
}

export function infoTone(action: Omit<ButtonProps, "children">, children: ReactNode) {
  return (
    <Button {...action} variant={action.variant ?? "secondary"}>
      {children}
    </Button>
  );
}
