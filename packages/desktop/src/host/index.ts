export {
  DEFAULT_OWNER_TOKEN_ACCOUNT,
  DEFAULT_TRAFFIC_LIGHT_OFFSET,
  DEFAULT_WINDOW_SIZE,
  assertValidDesktopConfig,
  loginAgentFilename,
  resolveInstalledAppPath,
  resolveKeychainService,
  resolveLegacyKeychainServices,
  resolveLegacyStateDirs,
  resolveStateDir,
  resolveTrafficLightOffset,
  resolveWindowSize,
  type CompanionDesktopConfig,
} from "./config.js";

export {
  DEFAULT_MAX_PRIVATE_FILE_BYTES,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  assertPrivateFileIfExists,
  ensurePrivateDir,
  fileExists,
  isPathInside,
  readPrivateFile,
  readPrivateFileIfExists,
  writePrivateFileAtomic,
} from "./fsprivate.js";

export {
  SECURITY_ARGS,
  SECURITY_BIN,
  addPasswordLine,
  createKeychainStore,
  defaultSpawner,
  deletePasswordLine,
  findPasswordLine,
  securitySucceeded,
  validateAccount,
  validateSecret,
  validateService,
  type KeychainStore,
  type KeychainStoreOptions,
  type KeychainStoreWithConfig,
  type SpawnResult,
  type SpawnSecurity,
} from "./keychain.js";

export {
  defaultDesktopSettings,
  loadSettings,
  loadSettingsForConfig,
  saveSettings,
  settingsFilePath,
  stateFilePath,
  updateSettings,
  type DesktopSettings,
  type WindowBounds,
} from "./settings.js";

export {
  DEFAULT_WINDOW_BACKGROUND,
  buildAppMenuTemplate,
  buildMainWindowOptions,
  isUnlockUrlForOrigin,
  type AppMenuTemplateItem,
  type BuildWindowOptionsInput,
  type CompanionWindowOptions,
} from "./window.js";

export {
  buildTrayMenuItems,
  createTrayController,
  formatTrayAge,
  formatTrayTitle,
  type ConnectionState,
  type TrayElectrobunLike,
  type TrayMenuItem,
  type TrayState,
} from "./tray.js";

export {
  LoginItem,
  buildLoginAgentPlist,
  defaultLoginAgentPaths,
  type LoginAgentPaths,
  type LoginItemOptions,
} from "./login-item.js";

export {
  BoundedDedupeRing,
  DesktopNotifier,
  createNotificationDeliverer,
  sanitizeNotificationText,
  scrubSecrets,
  type BackoffDecision,
  type DesktopNotifierOptions,
  type NotificationDeliver,
  type NotificationPayload,
  type SecretScrubOptions,
} from "./notifications.js";

export {
  DESKTOP_SESSION_COOKIE,
  DesktopProxy,
  HARDENED_PROXY_HEADERS,
  STATIC_CSP,
  UNLOCK_PATH,
  applySecurityHeaders,
  buildStaticHeaders,
  isLoopbackOrigin,
  type DesktopProxyOptions,
  type FetchLike,
} from "./proxy.js";

export {
  HubSupervisor,
  probePort,
  type ExecResult,
  type HubSupervisorOptions,
  type ManagedProcess,
  type PortProbe,
  type ProcessSpawner,
  type SupervisorState,
} from "./hub-supervisor.js";

export {
  RpcSession,
  createInMemoryRpcPair,
  defineRpcHandlers,
  type RpcHandlers,
  type RpcMessageSchema,
  type RpcMethod,
  type RpcRequestSchema,
  type RpcSchema,
  type RpcSessionOptions,
  type RpcTransport,
} from "./rpc.js";

export {
  extractConnectUrl,
  parseDeepLink,
  routeDeepLink,
  type DeepLinkRouterOptions,
  type ParsedDeepLink,
} from "./deep-link.js";

export {
  checkForUpdate,
  isNewerVersion,
  normalizeReleaseFeed,
  type ReleaseFeedItem,
  type UpdateCheckOptions,
  type UpdateCheckResult,
} from "./update-check.js";
