import { spawn } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import { evaluateLanHttp, isLanHttpOrigin } from "./lan-http.js";
import type {
  DiscoveredServer,
  DiscoveryConfig,
  DiscoverySource,
  SwitchOffer,
  WellKnownMetadata,
} from "./types.js";

const NETWORK_ERR_RE = /EHOSTUNREACH|ENETUNREACH|EPERM|EACCES|Unable to connect|Failed to fetch|fetch failed/i;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

const SOURCE_RANK: Record<DiscoverySource, number> = {
  bonjour: 0,
  mdns: 1,
  local: 2,
  hint: 3,
  manual: 4,
};

const SOURCE_LABEL: Record<DiscoverySource, string> = {
  bonjour: "Bonjour",
  mdns: "mDNS",
  local: "localhost",
  hint: "saved config",
  manual: "manual entry",
};

/**
 * Fetch wrapper that falls back to Apple-signed `/usr/bin/curl` when macOS Local
 * Network Privacy rejects an unsigned app binary's socket with EHOSTUNREACH /
 * ENETUNREACH / EPERM / EACCES.
 *
 * This is the ONLY place in `@companion/desktop` that shells out to curl. It is
 * isolated strictly to the desktop runtime; React UI code never imports it.
 */
export async function fetchWithCurlFallback(
  url: string,
  timeoutMs = 2500,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = `${(err as { code?: unknown })?.code ?? ""} ${(err as Error)?.message ?? String(err)}`;
    if (process.platform !== "darwin" || !NETWORK_ERR_RE.test(msg) || !fs.existsSync("/usr/bin/curl")) {
      throw err;
    }

    const method = (init.method ?? "GET").toUpperCase();
    const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
    const args = ["-sS", "-m", String(timeoutSec), "-X", method, "-w", "\n%{http_code}"];
    const configLines: string[] = [];

    if (init.headers) {
      const hdrs = new Headers(init.headers);
      hdrs.forEach((value, key) => {
        const cleanVal = value.replace(/[\r\n]/g, " ");
        configLines.push(`header = "${key}: ${cleanVal.replace(/"/g, '\\"')}"`);
      });
    }
    if (configLines.length > 0) args.push("-K", "-");
    if (typeof init.body === "string" && init.body.length > 0) {
      args.push("--data-raw", init.body);
    }
    args.push(url);

    const { status: exitCode, stdout: out, stderr } = await new Promise<{ status: number; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn("/usr/bin/curl", args, {
          stdio: [configLines.length > 0 ? "pipe" : "ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (d) => {
          stdout += d.toString();
        });
        child.stderr?.on("data", (d) => {
          stderr += d.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ status: code ?? 1, stdout, stderr }));
        if (configLines.length > 0 && child.stdin) {
          child.stdin.end(configLines.join("\n") + "\n");
        }
      },
    );

    if (exitCode !== 0) {
      throw new Error(`curl fallback failed (${exitCode}): ${stderr.trim() || msg}`);
    }

    const nl = out.lastIndexOf("\n");
    const bodyText = nl >= 0 ? out.slice(0, nl) : "";
    const status = Number(nl >= 0 ? out.slice(nl + 1).trim() : "200") || 200;
    return new Response(bodyText, { status });
  }
}

function runBoundedCommand(cmd: string, args: string[], ms: number): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout?.on("data", (d) => {
      out += d.toString();
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }, ms);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

/** Resolve a hostname to its IPv4 address so clients can remind which box hosts the server. */
export async function resolveHostIpv4(host: string): Promise<string | null> {
  const clean = host.trim().replace(/\.$/, "").toLowerCase();
  if (!clean) return null;
  if (IPV4_RE.test(clean)) return clean;
  if (clean === "localhost") return "127.0.0.1";

  try {
    const res = await dns.lookup(clean, { family: 4 });
    if (res?.address && IPV4_RE.test(res.address)) return res.address;
  } catch {
    /* fall through to macOS dns-sd for .local mDNS names */
  }

  if (process.platform === "darwin" && clean.endsWith(".local")) {
    const out = await runBoundedCommand("/usr/bin/dns-sd", ["-G", "v4", clean], 800);
    for (const line of out.split("\n")) {
      const m = line.match(/\bAdd\b.*?\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
      if (m?.[1] && !m[1].startsWith("0.")) return m[1];
    }
  }
  return null;
}

/** Format a clear human-readable location reminder combining hostname, IPv4, and port. */
export function formatLocation(host: string, ip: string | null, port: number): string {
  if (ip && ip !== host) return `${host} (${ip}:${port})`;
  return `${host}:${port}`;
}

/** One-line discovery banner showing exactly where the server lives. */
export function formatDiscoveryBanner(server: DiscoveredServer): string {
  const via = SOURCE_LABEL[server.source] ?? server.source;
  const box = server.machine ? ` [${server.machine}]` : "";
  return `Found ${server.name}${box} at ${server.displayLocation} via ${via} - MCP: ${server.mcpUrl}`;
}

/** Normalize a user-pasted URL, `<scheme>://connect?url=...` deep-link, or bare hostname. */
export function normalizeServerInput(raw: string, defaultPort: number, urlScheme?: string): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;

  if (urlScheme) {
    const schemeRe = new RegExp(`^${urlScheme.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\/\\/`, "i");
    if (schemeRe.test(trimmed)) {
      try {
        const deep = new URL(trimmed);
        const target = deep.searchParams.get("url");
        return target ? normalizeServerInput(target, defaultPort, urlScheme) : null;
      } catch {
        return null;
      }
    }
  }

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : /^[^/\s:?]+:\d+($|\/)/.test(trimmed)
      ? `http://${trimmed}`
      : `http://${trimmed}:${defaultPort}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
    if (!host || !/^[a-z0-9.-]+$/i.test(host)) return null;
    parsed.hostname = host;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function rankOf(source: DiscoverySource): number {
  return SOURCE_RANK[source] ?? 9;
}

/** Merge duplicate host:port entries, preferring the higher-ranked source and keeping an IP. */
export function dedupeServers(list: DiscoveredServer[]): DiscoveredServer[] {
  const byHostPort = new Map<string, DiscoveredServer>();
  for (const s of list) {
    const key = `${s.host.toLowerCase()}:${s.port}`;
    const existing = byHostPort.get(key);
    if (!existing || SOURCE_RANK[s.source] < SOURCE_RANK[existing.source]) {
      const ip = s.ip ?? existing?.ip ?? null;
      byHostPort.set(key, {
        ...s,
        ip,
        displayLocation: formatLocation(s.host, ip, s.port),
      });
    } else if (!existing.ip && s.ip) {
      byHostPort.set(key, {
        ...existing,
        ip: s.ip,
        displayLocation: formatLocation(existing.host, s.ip, existing.port),
      });
    }
  }
  return [...byHostPort.values()].sort(
    (a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.name.localeCompare(b.name),
  );
}

/**
 * Non-disruptive switch offer. Never auto-switches: the caller shows a banner
 * and only switches if the user accepts.
 *
 * Offers a switch only when:
 *  - the current server is NOT the highest-ranked preference, or
 *  - a preferred hostname URL became reachable where the current is a raw IP, and
 *  - the candidate is a different origin.
 */
export function switchOffer(
  current: DiscoveredServer | null,
  discovered: DiscoveredServer[],
): SwitchOffer | null {
  if (!current) return null;
  const currentRank = SOURCE_RANK[current.source] ?? 9;
  const currentIsRawIp = IPV4_RE.test(current.host);
  let best: DiscoveredServer | null = null;
  for (const cand of discovered) {
    if (cand.url === current.url) continue;
    const candRank = SOURCE_RANK[cand.source] ?? 9;
    const betterRank = candRank < currentRank;
    const hostnameUpgrade = currentIsRawIp && !IPV4_RE.test(cand.host) && cand.source === current.source;
    if (betterRank || hostnameUpgrade) {
      if (
        !best ||
        (SOURCE_RANK[cand.source] ?? 9) < (SOURCE_RANK[best.source] ?? 9) ||
        (cand.port === current.port && IPV4_RE.test(best.host) && !IPV4_RE.test(cand.host))
      ) {
        best = cand;
      }
    }
  }
  if (!best) return null;
  const reason =
    SOURCE_RANK[best.source] < currentRank
      ? `Discovered ${best.name} via ${SOURCE_LABEL[best.source]}`
      : `Preferred hostname ${best.host} is reachable`;
  return { current, candidate: best, reason };
}

async function discoverViaBonjour(bonjourType: string): Promise<Array<{ url: string; source: "bonjour" }>> {
  if (process.platform !== "darwin") return [];
  const browseOut = await runBoundedCommand("/usr/bin/dns-sd", ["-B", bonjourType, "local."], 1400);
  const escaped = bonjourType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const addRe = new RegExp(`\\bAdd\\b.*?\\s${escaped}\\.\\s+(.+?)\\s*$`);
  const instanceNames = new Set<string>();
  for (const line of browseOut.split("\n")) {
    const m = line.match(addRe);
    if (m?.[1]) instanceNames.add(m[1].trim());
  }
  if (!instanceNames.size) return [];

  const resolved = await Promise.all(
    [...instanceNames].map(async (instance) => {
      const lookupOut = await runBoundedCommand("/usr/bin/dns-sd", ["-L", instance, bonjourType, "local."], 900);
      const m = lookupOut.match(/can be reached at\s+([a-z0-9.-]+?\.?):(\d+)/i);
      if (!m) return null;
      const host = m[1]!.replace(/\.$/, "");
      const port = Number(m[2]);
      return { url: `http://${host}:${port}`, source: "bonjour" as const };
    }),
  );
  return resolved.filter((x): x is { url: string; source: "bonjour" } => Boolean(x));
}

/**
 * Create a reusable LAN + Bonjour + mDNS discovery client.
 * Always resolves and returns both hostname and IPv4 address so the UI can show
 * where the server lives and ask before connecting.
 */
export function createLanDiscovery(config: DiscoveryConfig) {
  const wellKnownPath = config.wellKnownPath ?? `/.well-known/${config.service}.json`;
  const bonjourType = config.bonjourType ?? `_${config.service}._tcp`;
  const urlScheme = config.urlScheme ?? config.service;
  const defaultMcpPath = config.defaultMcpPath ?? "/mcp";
  const defaultLlmsPath = config.defaultLlmsPath ?? "/llms.txt";
  const defaultTimeout = config.timeoutMs ?? 2000;
  const resolveIp = config.resolveIpImpl ?? resolveHostIpv4;
  const confirmedHosts = new Set((config.confirmedLanHosts ?? []).map((h) => h.toLowerCase()));
  const allowLanHttp = config.allowLanHttp ?? false;

  /** Generation counter guarding against stale responses arriving out of order. */
  let generation = 0;
  const etagCache = new Map<string, string>();

  const normalizeInput = (raw: string) => normalizeServerInput(raw, config.defaultPort, urlScheme);

  function canContact(origin: string): boolean {
    if (!allowLanHttp) return true; // discovery still probes; caller filters by lan-http policy before connecting
    const decision = evaluateLanHttp(origin, [...confirmedHosts]);
    return decision.allowed;
  }

  async function doFetch(u: string, timeoutMs: number, init: RequestInit = {}): Promise<Response> {
    if (config.fetchImpl) return config.fetchImpl(u, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (config.curlFallbackImpl) return config.curlFallbackImpl(u, timeoutMs, init);
    return fetchWithCurlFallback(u, timeoutMs, init);
  }

  async function probe(
    rawUrl: string,
    source: DiscoverySource = "manual",
    timeoutMs = defaultTimeout,
    myGeneration?: number,
  ): Promise<DiscoveredServer | null> {
    const origin = normalizeInput(rawUrl);
    if (!origin) return null;
    if (!canContact(origin)) return null;

    const parsedOrigin = new URL(origin);
    const originIpHint = IPV4_RE.test(parsedOrigin.hostname) ? parsedOrigin.hostname : null;

    const tryMeta = async (targetOrigin: string): Promise<DiscoveredServer | null> => {
      try {
        const headers: Record<string, string> = {};
        const cachedEtag = etagCache.get(targetOrigin);
        if (cachedEtag) headers["If-None-Match"] = cachedEtag;

        const res = await doFetch(`${targetOrigin}${wellKnownPath}`, timeoutMs, {
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        });
        if (res.status === 304) return null;
        if (!res.ok) return null;

        // Stale-response guard: if a newer discovery generation started, drop this result.
        if (myGeneration !== undefined && myGeneration !== generation) return null;

        const meta = (await res.json()) as Partial<WellKnownMetadata>;
        if (meta?.service !== config.service) return null;
        const u = new URL(targetOrigin);
        const advertisedHost =
          typeof meta.host === "string" && meta.host.trim() ? meta.host.trim().replace(/\.$/, "") : u.hostname;
        const port = Number(meta.port || u.port || config.defaultPort);
        const mcpPath = typeof meta.mcpPath === "string" && meta.mcpPath.startsWith("/") ? meta.mcpPath : defaultMcpPath;
        const llmsPath =
          typeof meta.llmsPath === "string" && meta.llmsPath.startsWith("/") ? meta.llmsPath : defaultLlmsPath;
        const ip = (await resolveIp(advertisedHost)) ?? (IPV4_RE.test(u.hostname) ? u.hostname : originIpHint);
        const etag = res.headers.get("etag");
        if (etag) etagCache.set(targetOrigin, etag);
        return {
          url: targetOrigin,
          mcpUrl: `${targetOrigin}${mcpPath}`,
          llmsUrl: `${targetOrigin}${llmsPath}`,
          name: typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : `${config.service} (${advertisedHost})`,
          host: advertisedHost,
          ip,
          port,
          ...(typeof meta.machine === "string" && meta.machine.trim() ? { machine: meta.machine.trim() } : {}),
          source,
          displayLocation: formatLocation(advertisedHost, ip, port),
          usesLanHttp: isLanHttpOrigin(targetOrigin),
          ...(meta.stats && typeof meta.stats === "object" ? { stats: meta.stats } : {}),
          ...(meta.capabilities && typeof meta.capabilities === "object" ? { capabilities: meta.capabilities } : {}),
          model: typeof meta.agent?.model === "string" ? meta.agent.model : null,
          version: typeof meta.version === "number" ? meta.version : 1,
          etag: etag ?? null,
        };
      } catch {
        return null;
      }
    };

    const direct = await tryMeta(origin);
    if (direct) {
      // Prefer advertised zero-IP hostname over raw IPv4 when reachable.
      const parsedDirect = new URL(direct.url);
      const preferredOrigin = `${parsedDirect.protocol}//${direct.host}:${direct.port}`;
      if (preferredOrigin !== origin) {
        const viaHostname = await tryMeta(preferredOrigin);
        if (viaHostname) {
          const ip = viaHostname.ip ?? direct.ip ?? originIpHint;
          return {
            ...viaHostname,
            source,
            ip,
            displayLocation: formatLocation(viaHostname.host, ip, viaHostname.port),
          };
        }
      }
      return direct;
    }

    if (config.legacyHealthPath) {
      try {
        const res = await doFetch(`${origin}${config.legacyHealthPath}`, timeoutMs);
        if (!res.ok) return null;
        const h = (await res.json()) as { ok?: unknown };
        if (typeof h?.ok !== "boolean") return null;
        const u = new URL(origin);
        const port = Number(u.port || config.defaultPort);
        const ip = (await resolveIp(u.hostname)) ?? originIpHint;
        return {
          url: origin,
          mcpUrl: `${origin}${defaultMcpPath}`,
          llmsUrl: `${origin}${defaultLlmsPath}`,
          name: `${config.service} (${u.hostname})`,
          host: u.hostname,
          ip,
          port,
          source,
          displayLocation: formatLocation(u.hostname, ip, port),
          usesLanHttp: isLanHttpOrigin(origin),
        };
      } catch {
        return null;
      }
    }

    return null;
  }

  async function discover(extraHintUrls: string[] = []): Promise<DiscoveredServer[]> {
    const myGeneration = ++generation;
    const staticCandidates: Array<{ url: string; source: DiscoverySource }> = [
      ...(config.mdnsHosts ?? []).map((h) => ({ url: `http://${h}:${config.defaultPort}`, source: "mdns" as const })),
      { url: `http://localhost:${config.defaultPort}`, source: "local" },
      ...[...(config.hintUrls ?? []), ...extraHintUrls].map((url) => ({ url, source: "hint" as const })),
    ];

    const bonjourCandidates = await discoverViaBonjour(bonjourType);
    const allCandidates = [...bonjourCandidates, ...staticCandidates];

    const seen = new Set<string>();
    const unique = allCandidates.filter((c) => {
      const n = normalizeInput(c.url);
      if (!n || seen.has(n)) return false;
      seen.add(n);
      return true;
    });

    const probed = await Promise.all(unique.map((c) => probe(c.url, c.source, defaultTimeout, myGeneration)));
    // Drop the whole batch if a newer discovery ran while this one was in flight.
    if (myGeneration !== generation) return [];
    return dedupeServers(probed.filter((x): x is DiscoveredServer => Boolean(x)));
  }

  return {
    normalizeInput,
    probe,
    discover,
    switchOffer: (current: DiscoveredServer | null, list: DiscoveredServer[]) => switchOffer(current, list),
    formatBanner: formatDiscoveryBanner,
    /** Current discovery generation (increments each discover() call). */
    generation: () => generation,
  };
}

/** One-shot helper: run discovery once for a config and return ranked servers. */
export function discoverServers(
  config: DiscoveryConfig,
  extraHintUrls: string[] = [],
): Promise<DiscoveredServer[]> {
  return createLanDiscovery(config).discover(extraHintUrls);
}

export { discoverViaBonjour, SOURCE_LABEL, SOURCE_RANK };
