import { isLoopbackHost, isRfc1918Host } from "../discovery/lan-http.js";
import type { Problem, ServerView } from "./types.js";

const NEAR_NAME = /^[^.]+$|\.(local|lan|home|internal|home\.arpa|ts\.net)$/;
const NEAR_NUMBER = /^169\.254\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const NEAR_V6 = /^\[(f[cd]|fe[89ab])/;

/** On this computer, this network or the person's own private one: the only places for plain http. */
export function isNear(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (isLoopbackHost(host) || isRfc1918Host(host)) return true;
  if (/^\d+(\.\d+){3}$/.test(host)) return NEAR_NUMBER.test(host);
  return host.startsWith("[") ? NEAR_V6.test(host) : NEAR_NAME.test(host);
}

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

/** A server by its address alone. The port is shown when it isn't the usual one. */
export function serverAt(id: string, defaultPort: number, name?: string): ServerView {
  const { hostname, port, protocol } = new URL(id);
  const usual = port === (protocol === "https:" ? "" : String(defaultPort));
  const first = /[a-z]/i.test(hostname) && !hostname.startsWith("[") ? hostname.split(".")[0]! : hostname;
  const address = isLoopbackHost(hostname) ? "This Mac" : hostname;
  return { id, name: cleanName(name) || (isLoopbackHost(hostname) ? "This Mac" : first), address: usual ? address : `${address}:${port || 80}` };
}
