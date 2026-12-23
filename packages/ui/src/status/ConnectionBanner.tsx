import type { ReactNode } from "react";
import { Alert02Icon, CircleArrowReload01Icon, WifiDisconnected01Icon, WifiOff01Icon, WifiError01Icon } from "@hugeicons/core-free-icons";
import type { ConnectionState } from "../shell/types.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { Button } from "../primitives/Button.js";

export interface ConnectionBannerProps {
  state: ConnectionState;
  /** Last successful read, ISO 8601. Absent means no data has been read yet. */
  lastReadAt?: string;
  serverLabel?: string;
  /** Reconnect or retry. Omitted when there is nothing useful to retry. */
  onReconnect?: () => void;
  /** Open Settings (for the unauthorized case). */
  onOpenSettings?: () => void;
  /** Extra content, e.g. a switch offer. */
  children?: ReactNode;
  /** Now, for deterministic tests. */
  now?: Date;
}

interface Copy {
  headline: string;
  icon: IconSvgElement;
  /** Tone for the dot only. `live` alone may be green. */
  dot: "ok" | "warn" | "danger" | "neutral";
  detail: string;
}

function copyFor(state: ConnectionState, serverLabel: string | undefined, lastReadAt: string | undefined, hasRead: boolean): Copy {
  const server = serverLabel ? ` ${serverLabel}` : "";
  switch (state) {
    case "live":
      return {
        headline: "Live",
        icon: CircleArrowReload01Icon,
        dot: hasRead ? "ok" : "neutral",
        detail: lastReadAt ? `Reading${server}. Last read at ${lastReadAt}.` : `Connected to${server || " the server"}.`,
      };
    case "reconnecting":
      return {
        headline: "Reconnecting",
        icon: CircleArrowReload01Icon,
        dot: "warn",
        detail: lastReadAt
          ? `Lost contact with${server || " the server"}. Showing what was read at ${lastReadAt} while we try again.`
          : `Lost contact with${server || " the server"}. Nothing has been read yet.`,
      };
    case "offline":
      return {
        headline: "Offline",
        icon: WifiOff01Icon,
        dot: "danger",
        detail: lastReadAt
          ? `Not connected. Showing data read at ${lastReadAt}; it may be out of date.`
          : "Not connected, and nothing has been read yet. This view has no data.",
      };
    case "unauthorized":
      return {
        headline: "Sign in needed",
        icon: WifiError01Icon,
        dot: "danger",
        detail: "The key for this server was refused or has been revoked. Open Settings to use a current key.",
      };
    case "unknown":
    default:
      return {
        headline: "Status unknown",
        icon: Alert02Icon,
        dot: "neutral",
        detail: lastReadAt ? `No signal from${server || " the server"} yet. Last read at ${lastReadAt}.` : `No signal from${server || " the server"} yet. Nothing has been read.`,
      };
  }
}

/**
 * The honest connection strip. Never paints green on missing data: a `live`
 * state without a `lastReadAt` still says it has not read anything yet.
 */
export function ConnectionBanner({ state, lastReadAt, serverLabel, onReconnect, onOpenSettings, children, now }: ConnectionBannerProps) {
  // A `live` state with no read behind it is not a green light; treat it as unknown.
  const bannerState = state === "live" && !lastReadAt ? "unknown" : state;
  const copy = copyFor(bannerState, serverLabel, lastReadAt, Boolean(lastReadAt));
  return (
    <div className="ck-banner" role="status" data-state={bannerState} data-tone={copy.dot}>
      <span className="ck-banner__dot" data-tone={copy.dot} aria-hidden="true" />
      <span className="ck-banner__text">
        <strong className="ck-banner__headline">{copy.headline}</strong>
        <span className="ck-banner__detail">{copy.detail}</span>
      </span>
      {children}
      {children ? null : (
        <span className="ck-banner__actions">
          {state === "unauthorized" && onOpenSettings ? (
            <Button size="sm" variant="secondary" onClick={onOpenSettings}>
              Open Settings
            </Button>
          ) : null}
          {onReconnect && (state === "offline" || state === "reconnecting" || state === "unknown" || state === "unauthorized") ? (
            <Button size="sm" variant="secondary" icon={CircleArrowReload01Icon} onClick={onReconnect}>
              Reconnect
            </Button>
          ) : null}
          {now ? <span className="ck-visually-hidden">{now.toISOString()}</span> : null}
        </span>
      )}
      {bannerState === "unknown" ? <Icon icon={WifiDisconnected01Icon} size={14} className="ck-banner__glyph" /> : null}
    </div>
  );
}
