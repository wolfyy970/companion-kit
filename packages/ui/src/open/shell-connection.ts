import type { ShellConnection, ShellSaved } from "../shell/types.js";
import type { Opening } from "./FirstScreen.js";
import { turnOnWords } from "../permissions/words.js";
import type { OpenView } from "./types.js";
import { DEFAULT_SECRET_LABEL, awayWords } from "./words.js";

/**
 * What the shell says about the server, from what `createConnection` says. This is the only way from the one to the
 * other, so a server that is away is said in one place and in one way. An app adds what only it knows: `readOnly`,
 * `latencyMs`, and `lastReadAt` when it knows better than "when the server last answered".
 *
 * It never says `unauthorized`: once the key is refused there is no app to say it in, only `FirstScreen`.
 */
export function shellConnection({ app, view, onAction, secretLabel }: Opening): ShellConnection {
  const server = view?.open?.server;
  if (!view || !server) return { state: "unknown" };
  const away = view.at === "away";
  const saved = savedOf(view);
  return {
    // A request that failed is no reason to say anything: the connection looks at the server first, and then says it.
    state: away ? "offline" : "live",
    ...(secretLabel !== undefined ? { secretLabel } : {}),
    serverLabel: server.name,
    serverId: server.id,
    ...(server.address !== server.name ? { address: server.address } : {}),
    unencrypted: canBeReadAlong(server.id),
    ...(view.answeredAt ? { lastReadAt: view.answeredAt } : {}),
    ...(away ? { problem: problemOf(view, app, secretLabel), trying: view.trying } : {}),
    ...(saved.length ? { saved, onSwitch: (id: string) => onAction({ do: "switch", id }), onRename: (id: string, name: string) => onAction({ do: "rename", id, name }), onForget: (id: string) => onAction({ do: "forget", id }) } : {}),
    ...(away && view.problem === "blocked" ? { onOpenSystemSettings: () => onAction({ do: "open-settings" }) } : {}),
    onWindowFocus: (has) => onAction({ do: has ? "look" : "look-away" }),
    onReconnect: () => onAction({ do: "again" }),
    onChangeServer: () => onAction({ do: "choose" }),
  };
}

/** What the switcher shows: what the connection keeps, and nothing of a way in's address that only repeats its name. */
function savedOf(view: OpenView): ShellSaved[] {
  return (view.saved ?? []).map((entry) => ({
    id: entry.id,
    name: entry.name,
    ...(entry.kind === "way" ? { kind: "way" as const } : { kind: "server" as const }),
    ...(entry.address && entry.address !== entry.name ? { address: entry.address } : {}),
  }));
}

/** Nothing for a server that only doesn't answer: the shell has the words for that. */
function problemOf(view: OpenView, app: string, secretLabel = DEFAULT_SECRET_LABEL): string | undefined {
  switch (view.problem) {
    case "blocked":
      if (view.permission?.state === "waiting") return turnOnWords(app);
      return `${awayWords(view, app, secretLabel).title}.`;
    case "no-network":
      return "This Mac isn't on a network.";
    case "trouble":
      return `${awayWords(view, app, secretLabel).title}.`;
    case "keychain":
    case "way":
      return awayWords(view, app, secretLabel).text;
    default:
      return undefined;
  }
}

/** Plain http to another computer. A way in has an id that is no address: it is on this one. */
function canBeReadAlong(id: string): boolean {
  if (!id.startsWith("http://")) return false;
  const { hostname } = new URL(id);
  return !(hostname === "localhost" || hostname === "[::1]" || hostname.startsWith("127."));
}
