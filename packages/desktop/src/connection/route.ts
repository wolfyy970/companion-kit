import type { DesktopProxyRouteHandler } from "../host/proxy.js";
import type { Connection } from "./connection.js";
import type { OpenAction } from "./types.js";

/** Where a window behind `DesktopProxy` hears what to show, as server-sent events, and sends what the person does. */
export const CONNECTION_PATH = "/_desktop/connection";

/** The route for `customRoutes`. Each window that listens gets the view now and at every change. */
export function connectionRoute(connection: Pick<Connection, "watch" | "act">): DesktopProxyRouteHandler {
  return async (req) => {
    if (req.method === "GET") {
      let stop = () => {};
      const events = new ReadableStream<Uint8Array>({
        start(to) {
          const encoder = new TextEncoder();
          stop = connection.watch((view) => to.enqueue(encoder.encode(`data: ${JSON.stringify(view)}\n\n`)));
        },
        cancel: () => stop(),
      });
      return new Response(events, { headers: { "Content-Type": "text/event-stream" } });
    }
    // A page of the app always says where it is from; nothing else may act.
    if (req.method !== "POST" || !req.headers.get("origin")) return new Response(null, { status: 405 });
    const action = (await req.json().catch(() => null)) as OpenAction | null;
    if (typeof action?.do !== "string") return new Response(null, { status: 400 });
    // Not waited for: what comes of it is in the next view. Nothing comes of one that makes no sense.
    void connection.act(action).catch(() => {});
    return new Response(null, { status: 204 });
  };
}
