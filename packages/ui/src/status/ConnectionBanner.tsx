import type { ReactNode } from "react";
import { Key01Icon, ServerStack01Icon, WifiOff01Icon } from "@hugeicons/core-free-icons";
import { STATE_WORDS, type ShellConnection } from "../shell/types.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { Button } from "../primitives/Button.js";
import { When } from "../time.js";

export interface ConnectionBannerProps extends ShellConnection {
  onOpenSettings?: () => void;
}

function Strip({ icon, wrong = false, headline, children, actions }: { icon: IconSvgElement; wrong?: boolean; headline: string; children?: ReactNode; actions: ReactNode }) {
  return (
    <div className="ck-banner">
      <Icon icon={icon} className={wrong ? "ck-banner__glyph" : undefined} />
      <p className="ck-banner__text">
        <strong>{headline}</strong> {children}
      </p>
      <span className="ck-banner__actions">{actions}</span>
    </div>
  );
}

/**
 * What is wrong with the connection, when there is something to do about it, and the offer
 * of another server. Nothing while all is well, and nothing while the app tries again by
 * itself: the foot of the sidebar says that. `AppShell` puts it in its place.
 */
export function ConnectionBanner({ state, serverLabel, lastReadAt, onReconnect, offer, onOpenSettings }: ConnectionBannerProps) {
  const server = serverLabel ?? "the server";
  return (
    // Always there, so that a screen reader hears what comes into it.
    <div role="status">
      {state === "offline" ? (
        <Strip icon={WifiOff01Icon} wrong headline={`Can't reach ${server}.`} actions={onReconnect ? <Button size="sm" onClick={onReconnect}>Try again</Button> : null}>
          {lastReadAt ? (
            <>
              Last read <When iso={lastReadAt} />.
            </>
          ) : (
            "Nothing has been read yet."
          )}
        </Strip>
      ) : null}
      {state === "unauthorized" ? (
        <Strip icon={Key01Icon} wrong headline={`${STATE_WORDS.unauthorized}.`} actions={onOpenSettings ? <Button size="sm" onClick={onOpenSettings}>Open Settings</Button> : null}>
          It no longer opens {server}.
        </Strip>
      ) : null}
      {offer ? (
        <Strip
          icon={ServerStack01Icon}
          headline={`Found another server, ${offer.serverLabel}.`}
          actions={
            <>
              <Button size="sm" pending={offer.pending} onClick={offer.onSwitch}>
                Switch
              </Button>
              <Button size="sm" variant="quiet" disabled={offer.pending} onClick={offer.onKeep}>
                {serverLabel ? `Keep ${serverLabel}` : "Keep this one"}
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}
