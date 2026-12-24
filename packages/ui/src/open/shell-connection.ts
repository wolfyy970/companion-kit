import type { ShellConnection } from "../shell/types.js";
import type { Opening } from "./FirstScreen.js";
import type { OpenView } from "./types.js";
import { awayWords, problemWords } from "./words.js";

/**
 * What the shell says about the server, from what `createConnection` says. This is the only way from the one to the
 * other, so a server that is away is said in one place and in one way. An app adds what only it knows: `readOnly`,
 * `latencyMs`, and `lastReadAt` when it knows better than "when the server last answered".
 *
 * It never says `unauthorized`: once the key is refused there is no app to say it in, only `FirstScreen`.
 */
export function shellConnection({ app, view, onAction }: Opening): ShellConnection {
  const server = view?.open?.server;
  if (!view || !server) return { state: "unknown" };
  const away = view.at === "away";
  return {
    // A request that failed is no reason to say anything: the connection looks at the server first, and then says it.
    state: away ? "offline" : "live",
    serverLabel: server.name,
    ...(server.address !== server.name ? { address: server.address } : {}),
    unencrypted: canBeReadAlong(server.id),
    ...(view.answeredAt ? { lastReadAt: view.answeredAt } : {}),
    ...(away ? { problem: problemOf(view, app), trying: view.trying } : {}),
    onReconnect: () => onAction({ do: "again" }),
    onChangeServer: () => onAction({ do: "choose" }),
  };
}

/** Nothing for a server that only doesn't answer: the shell has the words for that. */
function problemOf(view: OpenView, app: string): string | undefined {
  switch (view.problem) {
    case "trouble":
      return `${awayWords(view, app).title}.`;
    case "keychain":
    case "way":
      return problemWords(view.problem, app, view.server, view.said);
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
