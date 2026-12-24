/**
 * Where plain http is acceptable: on this computer, on this network, and on the person's own private one. Anywhere else
 * a key would cross the internet in the clear.
 */

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  const m = IPV4_RE.exec(h);
  if (m && Number(m[1]) === 127) return true;
  return false;
}

/** True when host is an RFC1918 private IPv4 (10/8, 172.16/12, 192.168/16). */
export function isRfc1918Host(host: string): boolean {
  const m = IPV4_RE.exec(host.trim());
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function isLocalMdnsName(host: string): boolean {
  return host.trim().toLowerCase().replace(/\.$/, "").endsWith(".local");
}

/** A name, as opposed to a bare number or "localhost". Takes a `URL.hostname`. */
export function isHostName(hostname: string): boolean {
  return !isLoopbackHost(hostname) && !IPV4_RE.test(hostname) && !hostname.startsWith("[");
}

const NEAR_NAME = /^[^.]+$|\.(local|lan|home|internal|home\.arpa|ts\.net)$/;
/** Without a router, and Tailscale's. */
const NEAR_NUMBER = /^169\.254\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const NEAR_V6 = /^\[(f[cd]|fe[89ab])/;

/** On this computer, this network or the person's own private one. Takes a `URL.hostname`. */
export function isNear(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (isLoopbackHost(host) || isRfc1918Host(host)) return true;
  if (IPV4_RE.test(host)) return NEAR_NUMBER.test(host);
  return host.startsWith("[") ? NEAR_V6.test(host) : NEAR_NAME.test(host);
}

/** True when an origin is plaintext http on a non-loopback host. */
export function isLanHttpOrigin(originOrUrl: string): boolean {
  try {
    const url = new URL(originOrUrl);
    if (url.protocol !== "http:") return false;
    return !isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}
