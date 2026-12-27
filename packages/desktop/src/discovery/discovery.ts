import { spawn } from "node:child_process";
import dns from "node:dns/promises";
import os from "node:os";
import { fetchWithCurlFallback } from "./lan-fetch.js";
import { macOSBlocksTheNetwork } from "./local-network.js";
import { isHostName, isLanHttpOrigin, isLoopbackHost, isNear } from "./lan-http.js";
import type {
  DiscoveredServer,
  DiscoveryConfig,
  DiscoverySource,
  Found,
  SearchResult,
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

/** Runs a command that would go on for ever, for `ms`. `failed` when it didn't start or gave up by itself. */
function runBoundedCommand(cmd: string, args: string[], ms: number): Promise<{ out: string; failed: boolean }> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    for (const said of [child.stdout, child.stderr]) {
      said?.on("data", (d) => {
        out += d.toString();
      });
    }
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

/** Every address a name stands for, as the network says it. */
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
  leadsTo: string[];
  /** Where it says it would rather be reached. Only a place to look: whoever answers there is asked too. */
  claims: string | null;
}

/** How well a person knows an address: a name, then a number on the network, then this computer's own, which may be a tunnel. */
export function addressKind({ id }: Found): 0 | 1 | 2 {
  const { hostname } = new URL(id);
  return isHostName(hostname) ? 0 : isLoopbackHost(hostname) ? 2 : 1;
}

/**
 * Whether two addresses gave the same id. That is only what they say: anybody can read another's id and say it too. So it
 * takes neither off a list, unless the person already knows the one that stays.
 */
export const sayTheSame = (a: Found, b: Found): boolean => a.serverId !== undefined && a.serverId === b.serverId;

/**
 * Whether an address is to be left out because its server is on the list under a name: one that leads to the same number
 * and port, and nowhere else. What a server says of itself never does that, or a stranger could hide another behind its
 * own row. A name that also leads elsewhere doesn't either: there is no telling who answered there. Saying different ids
 * keeps both. A name never is left out here.
 *
 * Where a name leads is the network's word, and it is taken for true. Whoever can answer for names there, as anybody can
 * for `.local`, could have one lead to another's number for as long as a search takes.
 */
export function isUnderAName(server: Found, list: readonly Found[]): boolean {
  if (addressKind(server) === 0) return false;
  return list.some((other) => {
    if (addressKind(other) !== 0 || !other.leadsTo.length) return false;
    if (other.serverId !== undefined && server.serverId !== undefined && !sayTheSame(other, server)) return false;
    return other.leadsTo.every((place) => server.leadsTo.includes(place));
  });
}

/** What Bonjour says when macOS keeps this app from it (kDNSServiceErr_PolicyDenied). */
const POLICY_DENIED = /-65570\b/;

/** The servers that announce themselves. `failed` when there was no way to listen for them. */
async function browseBonjour(bonjourType: string): Promise<{ urls: string[]; failed: boolean; blocked?: boolean }> {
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
  return { urls: urls.filter((url): url is string => url !== null), failed, blocked: POLICY_DENIED.test(out) };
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
  const isBlocked = config.blockedImpl ?? macOSBlocksTheNetwork;

  /** For a server that doesn't say what it is called. */
  const unnamed = (host: string) => `${config.service} (${host})`;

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
    // This computer has several numbers, and all of them lead to it.
    const here = own();
    const leadsTo = [...new Set(addresses.map((a) => `${isLoopbackHost(a) || here.includes(a) ? "here" : a} ${port}`))];
    const ip = addresses.find((a) => IPV4_RE.test(a)) ?? null;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
    const path = (value: unknown, otherwise: string) => (typeof value === "string" && value.startsWith("/") ? value : otherwise);
    const rather = text(meta?.host)?.replace(/\.$/, "");
    const machine = text(meta?.machine);
    const serverId = text(meta?.serverId)?.slice(0, 200);
    return {
      url: origin,
      mcpUrl: `${origin}${path(meta?.mcpPath, defaultMcpPath)}`,
      llmsUrl: `${origin}${path(meta?.llmsPath, defaultLlmsPath)}`,
      name: text(meta?.name) ?? unnamed(host),
      host,
      ip,
      port,
      ...(machine ? { machine } : {}),
      ...(serverId ? { serverId } : {}),
      source,
      displayLocation: formatLocation(host, ip, port),
      usesLanHttp: isLanHttpOrigin(origin),
      ...(meta?.stats && typeof meta.stats === "object" ? { stats: meta.stats } : {}),
      ...(meta?.capabilities && typeof meta.capabilities === "object" ? { capabilities: meta.capabilities } : {}),
      model: text(meta?.agent?.model),
      version: typeof meta?.version === "number" ? meta.version : 1,
      leadsTo,
      claims: rather && isNear(rather) ? normalizeInput(`${protocol}//${rather}:${Number(meta?.port) || port}`) : null,
    };
  }

  /** The server at one address, or null. */
  async function probe(rawUrl: string, source: DiscoverySource = "manual", timeoutMs = defaultTimeout): Promise<DiscoveredServer | null> {
    const origin = normalizeInput(rawUrl);
    return origin ? askOne(origin, source, timeoutMs) : null;
  }

  async function searchAll(
    hints: string[],
    heard?: (answered: Answered[]) => void,
    refused?: (probe: () => Promise<boolean>) => void,
  ): Promise<{ answered: Answered[]; failed: boolean; blocked: boolean }> {
    const sources = new Map<string, DiscoverySource>();
    const answered: Answered[] = [];

    const ask = async (url: string, source: DiscoverySource): Promise<void> => {
      const origin = normalizeInput(url);
      if (!origin) return;
      const known = sources.get(origin);
      if (!known || SOURCE_RANK[source] < SOURCE_RANK[known]) sources.set(origin, source);
      if (known) return;
      const server = await askOne(origin, source, defaultTimeout);
      if (!server) return;
      answered.push(server);
      heard?.(answered);
      if (server.claims) await ask(server.claims, source);
    };

    const announced = browse(bonjourType).then(async ({ urls, ...how }) => {
      await Promise.all(urls.map((url) => ask(url, "bonjour")));
      return how;
    });
    // The answer can change while Bonjour or a hint is still outstanding. Let the chooser
    // check just the socket, without repeatedly starting dns-sd or contacting every server.
    const kept = isBlocked().catch(() => false).then((blocked) => {
      if (blocked) refused?.(isBlocked);
      return blocked;
    });
    await Promise.all([
      ...(config.mdnsHosts ?? []).map((h) => ask(`http://${h}:${config.defaultPort}`, "mdns")),
      ask(`http://localhost:${config.defaultPort}`, "local"),
      ...[...(config.hintUrls ?? []), ...hints].map((url) => ask(url, "hint")),
    ]);
    const { failed, blocked } = await announced;
    return { answered: answered.map((s) => ({ ...s, source: sources.get(s.url)! })), failed: failed || own().length === 0, blocked: (await kept) || blocked === true };
  }

  const found = ({ url, name, host, machine, leadsTo, serverId }: Answered): Found => ({
    id: url,
    name: machine ?? (name === unnamed(host) ? "" : name),
    leadsTo,
    ...(serverId ? { serverId } : {}),
  });

  return {
    normalizeInput,
    probe,

    /**
     * Every address that answers, each with what was said there and nowhere else. `heard` gets what there is each time
     * another one answers. A search that couldn't be made says so: that is not the same as finding nothing.
     * On a socket refusal, `refused` gets a way to check if the network is still blocked before the search ends.
     */
    async search(hints: string[] = [], heard?: (servers: Found[]) => void, refused?: (probe: () => Promise<boolean>) => void): Promise<SearchResult> {
      const { answered, failed, blocked } = await searchAll(hints, heard && ((so) => heard(so.map(found))), refused);
      return { servers: answered.map(found), failed, ...(blocked ? { blocked } : {}) };
    },

    /** The same search for an app that hasn't moved to `createConnection`. Goes with the last of them. */
    async discover(hints: string[] = []): Promise<DiscoveredServer[]> {
      const { answered } = await searchAll(hints);
      const list = answered.map(found);
      return answered
        .filter((_, i) => !isUnderAName(list[i]!, list))
        .map(({ leadsTo: _, claims: __, ...server }) => server)
        .sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.name.localeCompare(b.name));
    },
  };
}
