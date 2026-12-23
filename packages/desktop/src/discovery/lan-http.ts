/**
 * Explicit LAN http: policy helper.
 *
 * Loopback (localhost / 127.0.0.0/8 / ::1) is always safe.
 * Any other plaintext http origin is LAN traffic: it is only allowed when the
 * host is confirmed by the user (an mDNS `.local` name in the confirmed set, or
 * an RFC1918 private IPv4 in the confirmed set). Never allow arbitrary public
 * http origins.
 */

export type LanHttpDecision =
  | { allowed: true; kind: "loopback" }
  | { allowed: true; kind: "lan-http"; requiresConfirmation: false; confirmed: true }
  | { allowed: false; reason: string; requiresConfirmation: true };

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

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * Decide whether an origin may be contacted over plaintext http.
 * `confirmedHosts` are hosts the user has explicitly approved.
 */
export function evaluateLanHttp(
  originOrUrl: string,
  confirmedHosts: string[] = [],
): LanHttpDecision {
  let url: URL;
  try {
    url = new URL(originOrUrl);
  } catch {
    return { allowed: false, reason: "not a valid URL", requiresConfirmation: true };
  }
  if (url.protocol === "https:") {
    return { allowed: true, kind: "loopback" };
  }
  if (url.protocol !== "http:") {
    return { allowed: false, reason: "unsupported protocol", requiresConfirmation: true };
  }
  const host = url.hostname;
  if (isLoopbackHost(host)) {
    return { allowed: true, kind: "loopback" };
  }
  const normalized = normalizeHost(host);
  const confirmedSet = new Set(confirmedHosts.map(normalizeHost));
  const isPrivate = isRfc1918Host(host);
  const isLocal = isLocalMdnsName(host);
  if (!isPrivate && !isLocal) {
    return { allowed: false, reason: "plaintext http to a public host is refused", requiresConfirmation: true };
  }
  if (!confirmedSet.has(normalized)) {
    return {
      allowed: false,
      reason: "LAN http requires explicit user confirmation of this host",
      requiresConfirmation: true,
    };
  }
  return { allowed: true, kind: "lan-http", requiresConfirmation: false, confirmed: true };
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

/** UI label for a server status banner (spec's Settings IA wording). */
export function lanHttpIndicator(originOrUrl: string): string | null {
  return isLanHttpOrigin(originOrUrl) ? "Local LAN (unencrypted)" : null;
}
