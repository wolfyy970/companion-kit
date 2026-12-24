import type { Problem } from "./types.js";

/** How requests are sent. */
export type Send = (url: string, init?: RequestInit) => Promise<Response>;

/** Asks the server being tried for a path. JSON comes back as a value; anything else, or a 404, as null. */
export type Ask = (path: string) => Promise<unknown>;

/** Why a server can't be opened. "needs-key" is only ever the answer to a question without one. */
export class NotOpened extends Error {
  constructor(readonly why: Problem | "needs-key") {
    super(why);
  }
}

/** The full address of a path on one server. Refuses anything that would lead to another one. */
export function onServer(origin: string, path: string): string {
  const url = origin + path;
  if (!path.startsWith("/") || new URL(url).origin !== origin) throw new Error("Not a path on this server");
  return url;
}

/** Questions to one server, with one key or none. A redirect is never followed, so the key goes nowhere else. */
export function askServer(o: { send: Send; origin: string; authorization: string | null; signal: AbortSignal }): Ask {
  return async (path) => {
    const url = onServer(o.origin, path);
    let status: number;
    let text: string;
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (o.authorization) headers.authorization = o.authorization;
      const response = await o.send(url, { headers, redirect: "manual", signal: o.signal });
      status = response.status;
      text = await response.text();
    } catch {
      throw new NotOpened("no-answer");
    }
    if (status === 401) throw new NotOpened(o.authorization ? "wrong-key" : "needs-key");
    if (status === 403) throw new NotOpened(o.authorization ? "too-little" : "needs-key");
    if (status >= 500) throw new NotOpened("trouble");
    if (status < 200 || (status >= 300 && status < 400)) throw new NotOpened("not-it");
    if (status >= 400) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  };
}

/**
 * The rest of an answer, for as long as the server it came from is the one that is open. `heard` is called for each
 * part of it, and `broke` when it ends before its end.
 */
export function until(signal: AbortSignal, body: ReadableStream<Uint8Array>, on: { heard: () => void; broke: () => void }): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(to) {
        const { done, value } = await reader.read().catch((error: unknown) => {
          on.broke();
          throw error;
        });
        on.heard();
        if (signal.aborted) {
          void reader.cancel().catch(() => {});
          throw signal.reason;
        }
        if (done) to.close();
        else to.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}
