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
  /**
   * The server's own id: random, made once and kept with its data, so that it stays the same whatever address leads to
   * it. It keeps a server that the person already knows from being on the list twice. Anybody can read it and say it too,
   * so it proves nothing, and by itself it takes no server off the list.
   */
  serverId?: string;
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
  /** The address that answered. */
  url: string;
  /** Full Streamable HTTP MCP URL. */
  mcpUrl: string;
  /** Public plain-text agent setup URL. */
  llmsUrl: string;
  /** Human-friendly server name. */
  name: string;
  /** The host that answered, never one that a server claims. */
  host: string;
  /** Resolved IPv4 address, or null if unresolved. */
  ip: string | null;
  /** Port number. */
  port: number;
  /** Optional machine label reported by the server. */
  machine?: string;
  /** What the server says its own id is. */
  serverId?: string;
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
}

/** One address that answered. */
export interface Found {
  id: string;
  /** What it calls itself there, or "". Only a label. */
  name: string;
  /**
   * The numbers, with the port, that the network gives this address; "here" for any of this computer's own. Only good
   * for leaving out a bare number whose server is there under a name (`isUnderAName`): two addresses with the same
   * number may be two servers, and a name may lead to several.
   */
  leadsTo: string[];
  /** The id it gave there, if it gave one: see `WellKnownMetadata`. Two that say the same one needn't be one server. */
  serverId?: string;
}

export interface SearchResult {
  servers: Found[];
  /** The network couldn't be searched, or not all of it. */
  failed: boolean;
  /** Because macOS doesn't let this app use the local network: see `macOSBlocksTheNetwork`. */
  blocked?: boolean;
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
  /** Custom fetch implementation (tests). */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Custom IPv4 resolver (tests). */
  resolveIpImpl?: (host: string) => Promise<string | null>;
  /** This computer's own addresses (tests). */
  ownAddressesImpl?: () => string[];
  /** Custom Bonjour browser (tests). */
  bonjourImpl?: (type: string) => Promise<{ urls: string[]; failed: boolean; blocked?: boolean }>;
  /** Whether macOS keeps the app from the network (tests). */
  blockedImpl?: () => Promise<boolean>;
}
