export {
  SOURCE_LABEL,
  SOURCE_RANK,
  createLanDiscovery,
  dedupeServers,
  discoverServers,
  discoverViaBonjour,
  fetchWithCurlFallback,
  formatDiscoveryBanner,
  formatLocation,
  normalizeServerInput,
  rankOf,
  resolveHostIpv4,
  switchOffer,
} from "./discovery.js";
export { advertiseBonjour, buildWellKnownManifest } from "./server-well-known.js";
export {
  evaluateLanHttp,
  isLanHttpOrigin,
  isLocalMdnsName,
  isLoopbackHost,
  isRfc1918Host,
  lanHttpIndicator,
  type LanHttpDecision,
} from "./lan-http.js";
export type {
  DiscoveredServer,
  DiscoveryConfig,
  DiscoverySource,
  SwitchOffer,
  WellKnownCapabilities,
  WellKnownManifest,
  WellKnownMetadata,
} from "./types.js";
