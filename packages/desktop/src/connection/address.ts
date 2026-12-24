import { isHostName, isNear } from "../discovery/lan-http.js";
import type { Problem, ServerView } from "./types.js";

/** What a person types, as the address requests go to: the scheme and the port may be left off. */
export function readAddress(typed: string, defaultPort: number): { id: string } | { problem: Problem } {
  const text = typed.trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(text)?.[0].toLowerCase();
  let url: URL;
  try {
    url = new URL(scheme ? text : `http://${text}`);
  } catch {
    return { problem: "address" };
  }
  if (!text || /\s/.test(text) || (scheme && scheme !== "http://" && scheme !== "https://") || url.username || url.password) return { problem: "address" };
  const near = isNear(url.hostname);
  if (!scheme) {
    const port = /:(\d+)$/.exec(text.split("/")[0]!)?.[1] ?? (near ? String(defaultPort) : "");
    url = new URL(`${near ? "http" : "https"}://${url.hostname}${port ? `:${port}` : ""}`);
  }
  if (url.protocol === "http:" && !near) return { problem: "plain-http" };
  return { id: url.origin };
}

/** A name to show: one line, not endless, and without marks that turn the text around it. */
export function cleanName(name: unknown): string {
  return typeof name === "string" ? name.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 60) : "";
}

/**
 * A server by its address alone. What is shown is where a key would go: the port when it isn't the usual one, and https.
 * This computer's own address is no more than that: a tunnel leads from it to a server elsewhere. "This Mac" is only
 * what the app runs here itself, as a way in.
 */
export function serverAt(id: string, defaultPort: number, name?: string): ServerView {
  const { hostname, port, protocol } = new URL(id);
  const secure = protocol === "https:";
  const usual = port === (secure ? "" : String(defaultPort));
  const first = isHostName(hostname) ? hostname.split(".")[0]! : hostname;
  return {
    id,
    name: cleanName(name) || first,
    address: `${secure ? "https://" : ""}${hostname}${usual ? "" : `:${port || 80}`}`,
  };
}

/** An address that can't be used, to be shown and corrected: without what it may carry, such as a password. */
export function unusedAddress(kept: string): string {
  return kept.trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)?(?:[^/?#\\]*@)?([^/?#\\]*).*$/is, "$1$2");
}
