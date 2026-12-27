import { Key01Icon, RefreshIcon, ViewIcon, WifiOff01Icon } from "@hugeicons/core-free-icons";
import { stateWords, type ConnectionState, type ShellConnection } from "../shell/types.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { StatusDot } from "../primitives/StatusBits.js";
import { When } from "../time.js";

const STATE_ICON: Record<Exclude<ConnectionState, "live">, IconSvgElement> = {
  reconnecting: RefreshIcon,
  offline: WifiOff01Icon,
  unauthorized: Key01Icon,
  unknown: RefreshIcon,
};

export interface ServerStateProps {
  connection: ShellConnection;
  /** Only the sign, where there is no room for the words. They are read out, and shown on hover. */
  iconOnly?: boolean;
}

/**
 * How it is with the server, in one line: "Live, read just now". A dot while all is well, and otherwise a glyph with a
 * shape of its own. `AppShell` puts it under the app's name, and an app has no use for it elsewhere.
 */
export function ServerState({ connection: { state, secretLabel, serverLabel, readOnly, lastReadAt }, iconOnly = false }: ServerStateProps) {
  const live = state === "live";
  const words = `${stateWords(state, secretLabel)}${live && readOnly ? ", read only" : ""}`;
  const icon = live ? (readOnly ? ViewIcon : null) : STATE_ICON[state];
  return (
    <span className="ck-server" data-state={state} title={serverLabel ? `${words}: ${serverLabel}` : words}>
      <span className="ck-server__sign">{icon ? <Icon icon={icon} size={14} /> : <StatusDot tone="ok" />}</span>
      <span className={iconOnly ? "ck-visually-hidden" : "ck-server__words"}>
        {words}
        {lastReadAt && state !== "unauthorized" && !(live && readOnly) ? (
          <>
            , read <When iso={lastReadAt} />
          </>
        ) : null}
      </span>
    </span>
  );
}
