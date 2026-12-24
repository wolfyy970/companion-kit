import { spawn } from "node:child_process";
import dns from "node:dns/promises";
import os from "node:os";
import { fetchWithCurlFallback } from "./lan-fetch.js";
import { isLanHttpOrigin, isLoopbackHost, isNear } from "./lan-http.js";
import type {
  DiscoveredServer,
  DiscoveryConfig,
  DiscoverySource,
  Found,
  SearchResult,
  SwitchOffer,
  WellKnownMetadata,
} from "./types.js";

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

/** Runs a command that would go on for ever, for `ms`. `failed` when it didn't start or gave up by itself. */
function runBoundedCommand(cmd: string, args: string[], ms: number): Promise<{ out: string; failed: boolean }> {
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
    const end = (failed: boolean) => {
      clearTimeout(timer);
      resolve({ out, failed });
    };
    child.on("close", (code) => end(code !== null && code !== 0));
    child.on("error", () => end(true));
  });
}

/** Every address a name stands for, as the network says it. Only this tells whether two names are one server. */
async function resolveHost(host: string): Promise<string[]> {
  if (isLoopbackHost(host)) return ["127.0.0.1"];
  if (IPV4_RE.test(host)) return [host];
  const found = (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (found.length || process.platform !== "darwin" || !host.endsWith(".local")) return found;
  const { out } = await runBoundedCommand("/usr/bin/dns-sd", ["-G", "v4", host], 800);
  return [...out.matchAll(/\bAdd\b.*?\b(\d{1,3}(?:\.\d{1,3}){3})\b/g)].map((m) => m[1]!).filter((ip) => !ip.startsWith("0."));
}

/** This computer's own addresses on a network. None means that it isn't on one. */
function ownAddresses(): string[] {
  return Object.values(os.networkInterfaces()).flatMap((list) => (list ?? []).filter((a) => !a.internal).map((a) => a.address));
}

/** Format a clear human-readable location reminder combining hostname, IPv4, and port. */
export function formatLocation(host: string, ip: string | null, port: number): string {
  if (ip && ip !== host) return `${host} (${ip}:${port})`;
  return `${host}:${port}`;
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

/** One address that answered, with what the network says it stands for. */
interface Answered extends DiscoveredServer {
  addresses: string[];
  /** Where it says it would rather be reached. Only a place to look: whoever answers there is asked too. */
  claims: string | null;
}

/** A name can be recognized, a number less so, and "localhost" is no use on another computer. */
const hostRank = (host: string) => (isLoopbackHost(host) ? 2 : IPV4_RE.test(host) ? 1 : 0);

/**
 * One group per server, best address first. Two addresses are one server when the network gives them the same number
 * and port. What a server says about itself doesn't count, so two that share a name stay two.
 */
function groupByServer(answered: Answered[], own: string[]): Answered[][] {
  const groups: Array<{ marks: Set<string>; members: Answered[] }> = [];
  for (const server of answered) {
    const here = (a: string) => isLoopbackHost(a) || own.includes(a);
    const marks = new Set([server.url, ...server.addresses.map((a) => `${here(a) ? "here" : a} ${server.port}`)]);
    const same = groups.filter((g) => [...marks].some((m) => g.marks.has(m)));
    const into = same[0] ?? { marks: new Set<string>(), members: [] };
    if (!same.length) groups.push(into);
    for (const other of same.slice(1)) {
      other.marks.forEach((m) => into.marks.add(m));
      into.members.push(...other.members);
      groups.splice(groups.indexOf(other), 1);
    }
    marks.forEach((m) => into.marks.add(m));
    into.members.push(server);
  }
  return groups.map((g) =>
    [...g.members].sort((a, b) => hostRank(a.host) - hostRank(b.host) || SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.url.localeCompare(b.url)),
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

/** The servers that announce themselves. `failed` when there was no way to listen for them. */
async function browseBonjour(bonjourType: string): Promise<{ urls: string[]; failed: boolean }> {
  if (process.platform !== "darwin") return { urls: [], failed: false };
  const { out, failed } = await runBoundedCommand("/usr/bin/dns-sd", ["-B", bonjourType, "local."], 1400);
  const escaped = bonjourType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const addRe = new RegExp(`\\bAdd\\b.*?\\s${escaped}\\.\\s+(.+?)\\s*$`);
  const names = new Set(out.split("\n").flatMap((line) => line.match(addRe)?.[1]?.trim() ?? []));
  const urls = await Promise.all(
    [...names].map(async (name) => {
      const said = await runBoundedCommand("/usr/bin/dns-sd", ["-L", name, bonjourType, "local."], 900);
      const m = said.out.match(/can be reached at\s+([a-z0-9.-]+?\.?):(\d+)/i);
      return m ? `http://${m[1]!.replace(/\.$/, "")}:${m[2]}` : null;
    }),
  );
  return { urls: urls.filter((url): url is string => url !== null), failed };
}

/** Finds an app's servers on the network: by Bonjour, by the names they usually have, and at addresses already known. */
export function createLanDiscovery(config: DiscoveryConfig) {
  const wellKnownPath = config.wellKnownPath ?? `/.well-known/${config.service}.json`;
  const bonjourType = config.bonjourType ?? `_${config.service}._tcp`;
  const urlScheme = config.urlScheme ?? config.service;
  const defaultMcpPath = config.defaultMcpPath ?? "/mcp";
  const defaultLlmsPath = config.defaultLlmsPath ?? "/llms.txt";
  const defaultTimeout = config.timeoutMs ?? 2000;
  const { resolveIpImpl } = config;
  const resolve = resolveIpImpl ? async (host: string) => [await resolveIpImpl(host)].filter((ip) => ip !== null) : resolveHost;
  const own = config.ownAddressesImpl ?? ownAddresses;
  const browse = config.bonjourImpl ?? browseBonjour;

  const normalizeInput = (raw: string) => normalizeServerInput(raw, config.defaultPort, urlScheme);

  async function readJson(url: string, timeoutMs: number): Promise<Record<string, unknown> | null> {
    try {
      // Not followed anywhere else: the address that is shown has to be the one that answered.
      const init: RequestInit = { redirect: "manual" };
      const res = config.fetchImpl
        ? await config.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
        : await fetchWithCurlFallback(url, timeoutMs, init);
      const body: unknown = res.ok ? await res.json() : null;
      return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** Whether this app's server answers at one address, and what the network says about that address. */
  async function askOne(origin: string, source: DiscoverySource, timeoutMs: number): Promise<Answered | null> {
    const said = (await readJson(`${origin}${wellKnownPath}`, timeoutMs)) as Partial<WellKnownMetadata> | null;
    const meta = said?.service === config.service ? said : null;
    if (!meta) {
      const health = config.legacyHealthPath && !said ? await readJson(`${origin}${config.legacyHealthPath}`, timeoutMs) : null;
      if (typeof health?.ok !== "boolean") return null;
    }
    const { hostname: host, port: written, protocol } = new URL(origin);
    const port = Number(written || (protocol === "https:" ? 443 : 80));
    const addresses = await resolve(host).catch(() => []);
    const ip = addresses.find((a) => IPV4_RE.test(a)) ?? null;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
    const path = (value: unknown, otherwise: string) => (typeof value === "string" && value.startsWith("/") ? value : otherwise);
    const rather = text(meta?.host)?.replace(/\.$/, "");
    const machine = text(meta?.machine);
    return {
      url: origin,
      mcpUrl: `${origin}${path(meta?.mcpPath, defaultMcpPath)}`,
      llmsUrl: `${origin}${path(meta?.llmsPath, defaultLlmsPath)}`,
      name: text(meta?.name) ?? `${config.service} (${host})`,
      host,
      ip,
      port,
      ...(machine ? { machine } : {}),
      source,
      displayLocation: formatLocation(host, ip, port),
      usesLanHttp: isLanHttpOrigin(origin),
      ...(meta?.stats && typeof meta.stats === "object" ? { stats: meta.stats } : {}),
      ...(meta?.capabilities && typeof meta.capabilities === "object" ? { capabilities: meta.capabilities } : {}),
      model: text(meta?.agent?.model),
      version: typeof meta?.version === "number" ? meta.version : 1,
      addresses,
      claims: rather && isNear(rather) ? normalizeInput(`${protocol}//${rather}:${Number(meta?.port) || port}`) : null,
    };
  }

  /** The server at one address, or null. */
  async function probe(rawUrl: string, source: DiscoverySource = "manual", timeoutMs = defaultTimeout): Promise<DiscoveredServer | null> {
    const origin = normalizeInput(rawUrl);
    return origin ? askOne(origin, source, timeoutMs) : null;
  }

  async function searchAll(hints: string[], heard?: (groups: Answered[][]) => void): Promise<{ groups: Answered[][]; failed: boolean }> {
    const here = own();
    const sources = new Map<string, DiscoverySource>();
    const answered: Answered[] = [];
    const group = () => groupByServer(answered.map((s) => ({ ...s, source: sources.get(s.url)! })), here);

    const ask = async (url: string, source: DiscoverySource): Promise<void> => {
      const origin = normalizeInput(url);
      if (!origin) return;
      const known = sources.get(origin);
      if (!known || SOURCE_RANK[source] < SOURCE_RANK[known]) sources.set(origin, source);
      if (known) return;
      const server = await askOne(origin, source, defaultTimeout);
      if (!server) return;
      answered.push(server);
      heard?.(group());
      if (server.claims) await ask(server.claims, source);
    };

    const announced = browse(bonjourType).then(async ({ urls, failed }) => {
      await Promise.all(urls.map((url) => ask(url, "bonjour")));
      return failed;
    });
    await Promise.all([
      ...(config.mdnsHosts ?? []).map((h) => ask(`http://${h}:${config.defaultPort}`, "mdns")),
      ask(`http://localhost:${config.defaultPort}`, "local"),
      ...[...(config.hintUrls ?? []), ...hints].map((url) => ask(url, "hint")),
    ]);
    const failed = await announced;
    return { groups: group(), failed: failed || here.length === 0 };
  }

  const found = (groups: Answered[][]): Found[] =>
    groups.map((g) => {
      const named = g.find((s) => s.machine) ?? g.find((s) => !s.name.startsWith(`${config.service} (`));
      return { id: g[0]!.url, name: named?.machine ?? named?.name ?? "", origins: g.map((s) => s.url) };
    });

  return {
    normalizeInput,
    probe,

    /**
     * What is on the network, one entry per server. `heard` gets what there is each time another one answers. A search
     * that couldn't be made says so: that is not the same as finding nothing.
     */
    async search(hints: string[] = [], heard?: (servers: Found[]) => void): Promise<SearchResult> {
      const { groups, failed } = await searchAll(hints, heard && ((so) => heard(found(so))));
      return { servers: found(groups), failed };
    },

    /** The same search for an app that hasn't moved to `createConnection`. Goes with the last of them. */
    async discover(hints: string[] = []): Promise<DiscoveredServer[]> {
      const { groups } = await searchAll(hints);
      return groups
        .map(([best]) => {
          const { addresses: _, claims: __, ...server } = best!;
          return server;
        })
        .sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.name.localeCompare(b.name));
    },

    /** Goes with `discover`: another server is never offered in place of the one in use. */
    switchOffer,
  };
}

/** Kept for the check of the published package in .github/workflows. Nothing else uses it. */
export function discoverServers(config: DiscoveryConfig, hints: string[] = []): Promise<DiscoveredServer[]> {
  return createLanDiscovery(config).discover(hints);
}
