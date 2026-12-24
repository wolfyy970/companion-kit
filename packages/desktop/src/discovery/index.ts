export { createLanDiscovery, discoverServers, formatLocation, normalizeServerInput, switchOffer } from "./discovery.js";
export { fetchWithCurlFallback } from "./lan-fetch.js";
export { advertiseBonjour, buildWellKnownManifest } from "./server-well-known.js";
export { isLanHttpOrigin, isLocalMdnsName, isLoopbackHost, isNear, isRfc1918Host } from "./lan-http.js";
export type {
  DiscoveredServer,
  DiscoveryConfig,
  DiscoverySource,
  Found,
  SearchResult,
  SwitchOffer,
  WellKnownCapabilities,
  WellKnownManifest,
  WellKnownMetadata,
} from "./types.js";
