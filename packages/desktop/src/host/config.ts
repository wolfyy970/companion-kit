import { homedir } from "node:os";
import { join } from "node:path";

/**
 * App-neutral contract for a companion desktop host.
 *
 * Every app-specific string lives here so the host kit and the discovery engine
 * stay free of product names, bundle identifiers, and token prefixes.
 */
export interface CompanionDesktopConfig {
  /** Bundle identifier, also used as the default Keychain service (e.g. "io.example.desktop"). */
  appId: string;
  /** Display title for window, menu, tray, and notifications. */
  appName: string;
  /** Deep-link scheme without "://". */
  urlScheme: string;
  /** Bonjour / DNS-SD service type, e.g. "_example._tcp". */
  bonjourServiceType: string;
  /** Path to the public discovery document, e.g. "/.well-known/example.json". */
  wellKnownPath: string;
  /** Token prefix used for notification secret scrubbing, e.g. "ex_". */
  tokenPrefix: string;
  /** State directory name. macOS: ~/Library/Application Support/<name>; Linux: ~/.config/<name>. */
  stateDirName: string;
  /** Zero-loss migration fallbacks: state directory names from earlier releases. */
  legacyStateDirNames?: string[];
  /** Zero-loss Keychain read fallback: earlier Keychain service names. */
  legacyKeychainServices?: string[];
  /** Default window size. */
  defaultWindowSize?: { width: number; height: number };
  /** Where the Mac's three buttons lie. Leave it out: the default { x: 10, y: 4 } puts them in the middle of the shell's lane. */
  trafficLightOffset?: { x: number; y: number };
  /** Profile A (typed RPC) or Profile B (loopback HTTP proxy). */
  profile: "rpc" | "proxy";
  /** Default server port used by discovery when the user omits one. */
  defaultPort?: number;
  /** Keychain account name for the long-lived owner token in Profile B. */
  ownerTokenAccount?: string;
  /** Installed app path guarded by the login item. */
  installedAppPath?: string;
  /** Release feed URL used by the update check. */
  releaseFeedUrl?: string;
}

export const DEFAULT_TRAFFIC_LIGHT_OFFSET = { x: 10, y: 4 } as const;
export const DEFAULT_WINDOW_SIZE = { width: 1100, height: 760 } as const;
export const DEFAULT_OWNER_TOKEN_ACCOUNT = "owner-token";

/** Resolve the primary state directory for the current (or injected) platform. */
export function resolveStateDir(
  config: Pick<CompanionDesktopConfig, "stateDirName">,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", config.stateDirName);
  }
  if (platform === "win32") {
    const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
    return join(appData, config.stateDirName);
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(xdg && xdg.startsWith("/") ? xdg : join(home, ".config"), config.stateDirName);
}

/** Resolve legacy state directories in declared order (may be empty). */
export function resolveLegacyStateDirs(
  config: Pick<CompanionDesktopConfig, "legacyStateDirNames">,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string[] {
  const names = config.legacyStateDirNames ?? [];
  const out: string[] = [];
  for (const name of names) {
    if (typeof name !== "string" || name.trim() === "") continue;
    out.push(resolveStateDir({ stateDirName: name }, platform, home));
  }
  return out;
}

/** Resolve the Keychain service name for this app. */
export function resolveKeychainService(config: Pick<CompanionDesktopConfig, "appId">): string {
  return config.appId;
}

/** Resolve legacy Keychain service names in declared order (may be empty). */
export function resolveLegacyKeychainServices(
  config: Pick<CompanionDesktopConfig, "legacyKeychainServices">,
): string[] {
  return (config.legacyKeychainServices ?? []).filter(
    (service): service is string => typeof service === "string" && service.trim() !== "",
  );
}

/** Resolve the traffic light offset with the default { x: 10, y: 10 }. */
export function resolveTrafficLightOffset(
  config: Pick<CompanionDesktopConfig, "trafficLightOffset">,
): { x: number; y: number } {
  const off = config.trafficLightOffset;
  if (off && Number.isFinite(off.x) && Number.isFinite(off.y)) {
    return { x: off.x, y: off.y };
  }
  return { ...DEFAULT_TRAFFIC_LIGHT_OFFSET };
}

/** Resolve the window size with a neutral default. */
export function resolveWindowSize(
  config: Pick<CompanionDesktopConfig, "defaultWindowSize">,
): { width: number; height: number } {
  const size = config.defaultWindowSize;
  if (size && Number.isFinite(size.width) && Number.isFinite(size.height)) {
    return { width: size.width, height: size.height };
  }
  return { ...DEFAULT_WINDOW_SIZE };
}

/** LaunchAgent filename for the login item. */
export function loginAgentFilename(config: Pick<CompanionDesktopConfig, "appId">): string {
  return `${config.appId}.login.plist`;
}

/** Installed app path guarded by the login item. */
export function resolveInstalledAppPath(
  config: Pick<CompanionDesktopConfig, "appName" | "installedAppPath">,
): string {
  return config.installedAppPath ?? `/Applications/${config.appName}.app`;
}

/** Validate config fields that would break generated plist/Keychain/regex constraints. */
export function assertValidDesktopConfig(config: CompanionDesktopConfig): void {
  if (!config.appId || !/^[A-Za-z0-9._-]+$/.test(config.appId)) {
    throw new Error("CompanionDesktopConfig.appId must match ^[A-Za-z0-9._-]+$");
  }
  if (!config.appName || config.appName.trim() === "") {
    throw new Error("CompanionDesktopConfig.appName is required");
  }
  if (!config.urlScheme || !/^[a-z][a-z0-9+.-]*$/i.test(config.urlScheme)) {
    throw new Error("CompanionDesktopConfig.urlScheme must be a bare URL scheme");
  }
  if (!config.bonjourServiceType || !/^_[a-z0-9-]+\._(tcp|udp)$/i.test(config.bonjourServiceType)) {
    throw new Error("CompanionDesktopConfig.bonjourServiceType must look like _name._tcp");
  }
  if (!config.wellKnownPath || !config.wellKnownPath.startsWith("/")) {
    throw new Error("CompanionDesktopConfig.wellKnownPath must start with /");
  }
  if (config.tokenPrefix && !/^[A-Za-z0-9._-]+$/.test(config.tokenPrefix)) {
    throw new Error("CompanionDesktopConfig.tokenPrefix must match ^[A-Za-z0-9._-]+$");
  }
  if (!config.stateDirName || config.stateDirName.includes("/") || config.stateDirName.includes("\\")) {
    throw new Error("CompanionDesktopConfig.stateDirName must be a plain directory name");
  }
  if (config.profile !== "rpc" && config.profile !== "proxy") {
    throw new Error('CompanionDesktopConfig.profile must be "rpc" or "proxy"');
  }
}
