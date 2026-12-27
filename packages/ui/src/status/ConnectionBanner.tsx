import type { ReactNode } from "react";
import { Key01Icon, WifiOff01Icon } from "@hugeicons/core-free-icons";
import { stateWords, type ShellConnection } from "../shell/types.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { Button } from "../primitives/Button.js";
import { useWindowFocus } from "../open/window-focus.js";
import { When } from "../time.js";

export interface ConnectionBannerProps extends ShellConnection {
  onOpenSettings?: () => void;
}

function Strip({ icon, headline, children, actions }: { icon: IconSvgElement; headline: string; children?: ReactNode; actions: ReactNode }) {
  return (
    <div className="ck-banner">
      <Icon icon={icon} className="ck-banner__glyph" />
      <p className="ck-banner__text">
        <strong>{headline}</strong> {children}
      </p>
      <span className="ck-banner__actions">{actions}</span>
    </div>
  );
}

/**
 * What is wrong with the connection, when there is something to do about it. Nothing while
 * all is well, and nothing while the app tries again by itself: the foot of the sidebar says
 * that. It is the one place that says it: `AppShell` puts it there, in every app.
 */
export function ConnectionBanner({ state, secretLabel, serverLabel, lastReadAt, problem, trying, onOpenSystemSettings, onWindowFocus, onReconnect, onChangeServer, onOpenSettings }: ConnectionBannerProps) {
  useWindowFocus(onWindowFocus);
  const server = serverLabel ?? "the server";
  return (
    // Always there, so that a screen reader hears what comes into it.
    <div role="status">
      {state === "offline" ? (
        <Strip
          icon={WifiOff01Icon}
          headline={problem ?? `Can't reach ${server}.`}
          actions={
            <>
              {onOpenSystemSettings ? (
                <Button size="sm" onClick={onOpenSystemSettings}>
                  Open System Settings
                </Button>
              ) : onReconnect ? (
                <Button size="sm" pending={trying} onClick={onReconnect}>
                  Try again
                </Button>
              ) : null}
              {onChangeServer ? (
                <Button size="sm" variant="quiet" onClick={onChangeServer}>
                  Choose another
                </Button>
              ) : null}
            </>
          }
        >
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
        <Strip icon={Key01Icon} headline={`${stateWords(state, secretLabel)}.`} actions={onOpenSettings ? <Button size="sm" onClick={onOpenSettings}>Open Settings</Button> : null}>
          It no longer opens {server}.
        </Strip>
      ) : null}
    </div>
  );
}
