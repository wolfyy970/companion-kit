export type DiscoverySource = "bonjour" | "mdns" | "local" | "hint" | "manual";

/**
 * Extensible capability flags advertised in the well-known document.
 * `hooks` and `acp` are reserved for future agent surfaces.
 */
export interface WellKnownCapabilities {
  mcp?: boolean;
  hooks?: boolean;
  acp?: boolean;
  [key: string]: boolean | undefined;
}

export interface WellKnownMetadata {
  /** Machine-readable service slug, e.g. "example". */
  service: string;
  /** Schema version (1). */
  version: number;
  /** Human-friendly instance label. */
  name: string;
  /** Preferred zero-IP hostname, e.g. "example.local". */
  host: string;
  /** Listening TCP port. */
  port: number;
  /** Optional physical host / box reminder. */
  machine?: string;
  /** Path to the Streamable HTTP MCP endpoint (default "/mcp"). */
  mcpPath?: string;
  /** Path to the public agent setup instructions (default "/llms.txt"). */
  llmsPath?: string;
  /** Path to the human-friendly connect page (default "/connect"). */
  connectPath?: string;
  /** Whether the UI itself requires login. */
  authRequired?: boolean;
  /** Extensible capability flags. */
  capabilities?: WellKnownCapabilities;
  /** Optional app-specific metadata (counts, active model, etc.). */
  stats?: Record<string, unknown>;
  agent?: { runtime?: string; model?: string | null };
}

/** Backwards-compatible alias used by older server implementations. */
export type WellKnownManifest = WellKnownMetadata;

export interface DiscoveredServer {
  /** Preferred base origin URL (hostname when reachable, else IPv4). */
  url: string;
  /** Full Streamable HTTP MCP URL. */
  mcpUrl: string;
  /** Public plain-text agent setup URL. */
  llmsUrl: string;
  /** Human-friendly server name. */
  name: string;
  /** Advertised or resolved hostname. */
  host: string;
  /** Resolved IPv4 address, or null if unresolved. */
  ip: string | null;
  /** Port number. */
  port: number;
  /** Optional machine label reported by the server. */
  machine?: string;
  /** How this server was found. */
  source: DiscoverySource;
  /** Clean reminder string, e.g. "example.local (192.168.1.42:9100)". */
  displayLocation: string;
  /** Whether the origin is plaintext http on a non-loopback host (LAN). */
  usesLanHttp: boolean;
  /** Raw manifest stats/agent fields when present. */
  stats?: Record<string, unknown>;
  /** Extensible capability flags when present. */
  capabilities?: WellKnownCapabilities;
  model?: string | null;
  version?: number;
  /** ETag from the last successful metadata fetch, when the server sent one. */
  etag?: string | null;
}

export interface DiscoveryConfig {
  /** Expected `service` slug. */
  service: string;
  /** Default HTTP port if the user omits it. */
  defaultPort: number;
  /** Path to the public discovery JSON (default `/.well-known/${service}.json`). */
  wellKnownPath?: string;
  /** Bonjour / DNS-SD service type (default `_${service}._tcp`). */
  bonjourType?: string;
  /** Optional deep-link URL scheme (default `service`). */
  urlScheme?: string;
  /** Default mDNS hostnames to probe on the LAN. */
  mdnsHosts?: string[];
  /** Extra candidate URLs (saved / hint URLs). */
  hintUrls?: string[];
  /** Legacy health fallback path when servers lack `.well-known`. */
  legacyHealthPath?: string;
  /** Default MCP endpoint path if metadata omits it (default "/mcp"). */
  defaultMcpPath?: string;
  /** Default llms.txt path if metadata omits it (default "/llms.txt"). */
  defaultLlmsPath?: string;
  /** Probe timeout in ms (default 2000). */
  timeoutMs?: number;
  /** Allow plaintext http on confirmed LAN hosts (default false). */
  allowLanHttp?: boolean;
  /** Hosts the user has explicitly confirmed as trusted LAN targets. */
  confirmedLanHosts?: string[];
  /** Custom fetch implementation (tests). */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Custom IPv4 resolver (tests). */
  resolveIpImpl?: (host: string) => Promise<string | null>;
  /** Custom curl-fallback implementation (tests). */
  curlFallbackImpl?: (url: string, timeoutMs: number, init: RequestInit) => Promise<Response>;
}

export interface SwitchOffer {
  /** The server the user is currently connected to. */
  current: DiscoveredServer;
  /** The better server that is available now. */
  candidate: DiscoveredServer;
  /** Human-readable reason shown in the non-disruptive banner. */
  reason: string;
}
