/**
 * Post-build Info.plist injector for a companion desktop app.
 *
 * Injects the app's URL scheme (CFBundleURLTypes) and Bonjour service
 * (NSBonjourServices) into the built Info.plist. Parameterized: read the scheme
 * and service from a small JSON config or from CLI flags so nothing is
 * app-specific here.
 *
 * Usage:
 *   bun run packages/desktop/scripts/post-build-plist.ts \
 *     --plist /path/to/App.app/Contents/Info.plist \
 *     --scheme myapp \
 *     --bonjour _myapp._tcp
 *
 * Or point it at a JSON file with { urlScheme, bonjourServiceType }.
 * On non-darwin platforms it is a no-op (no PlistBuddy available).
 */

export interface PlistInjectionConfig {
  urlScheme?: string;
  bonjourServiceType?: string;
}

export interface InjectResult {
  applied: boolean;
  reason?: string;
  urlScheme?: string;
  bonjourServiceType?: string;
}

type PlistRunner = (args: string[]) => { status: number; stdout?: string; stderr?: string };

function defaultRunner(args: string[]): { status: number; stdout?: string; stderr?: string } {
  const bun = (globalThis as {
    Bun?: { spawnSync: (cmd: string[], opts?: unknown) => { exitCode: number; stdout?: Uint8Array; stderr?: Uint8Array } };
  }).Bun;
  if (bun) {
    const res = bun.spawnSync(["/usr/libexec/PlistBuddy", ...args], { stdout: "pipe", stderr: "pipe" });
    return {
      status: res.exitCode,
      stdout: res.stdout ? new TextDecoder().decode(res.stdout) : "",
      stderr: res.stderr ? new TextDecoder().decode(res.stderr) : "",
    };
  }
  // Node fallback so the compiled ./scripts/post-build-plist.js export works off Bun.
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const proc = require("node:child_process") as typeof import("node:child_process");
    const res = proc.spawnSync("/usr/libexec/PlistBuddy", args, { encoding: "utf8" });
    return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  } catch (err) {
    return { status: 1, stderr: String(err) };
  }
}

/** Pure: build the Info.plist key/value entries for the given config. */
export function buildPlistEntries(config: PlistInjectionConfig): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  if (config.urlScheme) {
    const scheme = config.urlScheme.replace(/:\/\/$/, "");
    if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme)) {
      throw new Error(`post-build-plist: invalid url scheme '${config.urlScheme}'`);
    }
    entries.push({ key: "CFBundleURLTypes:0:CFBundleURLSchemes:0", value: scheme });
    entries.push({ key: "CFBundleURLTypes:0:CFBundleURLName", value: scheme });
  }
  if (config.bonjourServiceType) {
    if (!/^_[a-z0-9-]+\._(tcp|udp)$/i.test(config.bonjourServiceType)) {
      throw new Error(`post-build-plist: invalid Bonjour service type '${config.bonjourServiceType}'`);
    }
    entries.push({ key: "NSBonjourServices:0", value: config.bonjourServiceType });
  }
  return entries;
}

function setString(runner: PlistRunner, plistPath: string, key: string, value: string): void {
  const set = runner(["-c", `Set :${key} ${value}`, plistPath]);
  if (set.status !== 0) {
    const add = runner(["-c", `Add :${key} string ${value}`, plistPath]);
    if (add.status !== 0) {
      throw new Error(`post-build-plist: failed to set ${key}: ${add.stderr ?? ""}`);
    }
  }
}

/** Apply URL scheme + Bonjour entries to an Info.plist via PlistBuddy. */
export function injectInfoPlist(
  plistPath: string,
  config: PlistInjectionConfig,
  options: { platform?: NodeJS.Platform; runner?: PlistRunner } = {},
): InjectResult {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return { applied: false, reason: "non-darwin platform; skipping Info.plist injection" };
  }
  const entries = buildPlistEntries(config);
  if (entries.length === 0) {
    return { applied: false, reason: "no url scheme or Bonjour service configured" };
  }
  const runner = options.runner ?? defaultRunner;
  for (const entry of entries) {
    setString(runner, plistPath, entry.key, entry.value);
  }
  return {
    applied: true,
    urlScheme: config.urlScheme,
    bonjourServiceType: config.bonjourServiceType,
  };
}

export function parseCliArgs(argv: string[]): { plist?: string; config?: PlistInjectionConfig } {
  const out: { plist?: string; config: PlistInjectionConfig } = { config: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--plist") out.plist = argv[++i];
    else if (arg === "--scheme") out.config.urlScheme = argv[++i];
    else if (arg === "--bonjour") out.config.bonjourServiceType = argv[++i];
    else if (arg === "--config") {
      const raw = argv[++i];
      if (raw) {
        const parsed = JSON.parse(raw) as PlistInjectionConfig;
        out.config = { ...out.config, ...parsed };
      }
    }
  }
  return { plist: out.plist, config: out.config };
}

function main(): void {
  const parsed = parseCliArgs(process.argv.slice(2));
  const plist = parsed.plist;
  const config = parsed.config ?? {};
  if (!plist) {
    console.error("post-build-plist: --plist PATH is required");
    process.exitCode = 1;
    return;
  }
  const result = injectInfoPlist(plist, config);
  console.log(JSON.stringify(result));
}

const isMain = (() => {
  try {
    const entry = typeof process !== "undefined" ? process.argv[1] : undefined;
    return entry !== undefined && (entry.endsWith("post-build-plist.ts") || entry.endsWith("post-build-plist.js"));
  } catch {
    return false;
  }
})();

if (isMain) main();
