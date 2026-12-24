export { createLanDiscovery, formatLocation, isUnderAName, normalizeServerInput } from "./discovery.js";
export { fetchWithCurlFallback } from "./lan-fetch.js";
export { macOSBlocksTheNetwork } from "./local-network.js";
export { advertiseBonjour, buildWellKnownManifest } from "./server-well-known.js";
export { isLanHttpOrigin, isLocalMdnsName, isLoopbackHost, isNear, isRfc1918Host } from "./lan-http.js";
export type {
  DiscoveredServer,
  DiscoveryConfig,
  DiscoverySource,
  Found,
  SearchResult,
  WellKnownCapabilities,
  WellKnownManifest,
  WellKnownMetadata,
} from "./types.js";
