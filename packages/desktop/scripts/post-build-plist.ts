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
 *
 * Shape, not just leaves (the @companion/desktop@0.1.0 bug):
 * PlistBuddy's `Set :CFBundleURLTypes:0:CFBundleURLSchemes:0 ...` / `Add :NSBonjourServices:0 ...`
 * create an implicit `<dict>` keyed `0` whenever the parent container does not exist yet, so
 * the built app shipped `CFBundleURLSchemes = { 0 = myapp; }` and `NSBonjourServices = { 0 = ... }`.
 * LaunchServices needs a genuine `<array>` of `<string>`s, and Bonjour discovery needs a real
 * array as well. This module therefore deletes and rebuilds the owning containers as real
 * arrays, then reads the plist back through `plutil -convert json` and fails loudly if the
 * concrete types or values are not what was asked for.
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

type RunnerResult = { status: number; stdout?: string; stderr?: string };

type PlistRunner = (args: string[]) => RunnerResult;

/** Run an absolute binary with args; `status` is 1 on spawn error or non-zero exit. */
type BinaryRunner = (binary: string, args: string[]) => RunnerResult;

const PLIST_BUDDY = "/usr/libexec/PlistBuddy";
const PLUTIL = "/usr/bin/plutil";

function spawnProcess(binary: string, args: string[]): RunnerResult {
  const bun = (globalThis as {
    Bun?: { spawnSync: (cmd: string[], opts?: unknown) => { exitCode: number; stdout?: Uint8Array; stderr?: Uint8Array } };
  }).Bun;
  if (bun) {
    const res = bun.spawnSync([binary, ...args], { stdout: "pipe", stderr: "pipe" });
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
    const res = proc.spawnSync(binary, args, { encoding: "utf8" });
    return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
  } catch (err) {
    return { status: 1, stderr: String(err) };
  }
}

const defaultBuddyRunner: PlistRunner = (args) => spawnProcess(PLIST_BUDDY, args);

const defaultBinaryRunner: BinaryRunner = (binary, args) => spawnProcess(binary, args);

/** One PlistBuddy command against the plist: `-c <command> <plist>`. */
function buddyArgs(command: string, plistPath: string): string[] {
  return ["-c", command, plistPath];
}

/** Validate the config and return the normalized values; throws on bad input. */
function normalizeConfig(config: PlistInjectionConfig): { scheme?: string; bonjour?: string } {
  const out: { scheme?: string; bonjour?: string } = {};
  if (config.urlScheme) {
    const scheme = config.urlScheme.replace(/:\/\/$/, "");
    if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme)) {
      throw new Error(`post-build-plist: invalid url scheme '${config.urlScheme}'`);
    }
    out.scheme = scheme;
  }
  if (config.bonjourServiceType) {
    if (!/^_[a-z0-9-]+\._(tcp|udp)$/i.test(config.bonjourServiceType)) {
      throw new Error(`post-build-plist: invalid Bonjour service type '${config.bonjourServiceType}'`);
    }
    out.bonjour = config.bonjourServiceType;
  }
  return out;
}

/** Pure: build the Info.plist key/value entries for the given config. */
export function buildPlistEntries(config: PlistInjectionConfig): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  const { scheme, bonjour } = normalizeConfig(config);
  if (scheme) {
    entries.push({ key: "CFBundleURLTypes:0:CFBundleURLSchemes:0", value: scheme });
    entries.push({ key: "CFBundleURLTypes:0:CFBundleURLName", value: scheme });
  }
  if (bonjour) {
    entries.push({ key: "NSBonjourServices:0", value: bonjour });
  }
  return entries;
}

/** Run one PlistBuddy command; throws on failure when `fail` is true. */
function buddy(runner: PlistRunner, plistPath: string, command: string, fail: boolean): RunnerResult {
  const res = runner(buddyArgs(command, plistPath));
  if (res.status !== 0 && fail) {
    throw new Error(`post-build-plist: PlistBuddy failed on ${plistPath} (${command}): ${(res.stderr ?? "").trim()}`);
  }
  return res;
}

/**
 * Rebuild `CFBundleURLTypes` as a one-element `<array>` holding a `<dict>` whose
 * `CFBundleURLSchemes` is a genuine `<array>` of `<string>`, and `CFBundleURLName` keeps the
 * scheme. The whole container is deleted first: adding into a missing parent would make
 * PlistBuddy create an implicit `<dict>` keyed `0` instead of an `<array>`.
 */
function writeUrlTypes(runner: PlistRunner, plistPath: string, scheme: string): void {
  buddy(runner, plistPath, "Delete :CFBundleURLTypes", false);
  buddy(runner, plistPath, "Add :CFBundleURLTypes array", true);
  buddy(runner, plistPath, "Add :CFBundleURLTypes:0 dict", true);
  buddy(runner, plistPath, `Add :CFBundleURLTypes:0:CFBundleURLName string ${scheme}`, true);
  buddy(runner, plistPath, "Add :CFBundleURLTypes:0:CFBundleURLSchemes array", true);
  buddy(runner, plistPath, `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${scheme}`, true);
}

/** Replace one top-level key with a genuine `<array>` of `<string>` values. */
function writeStringArray(runner: PlistRunner, plistPath: string, key: string, values: readonly string[]): void {
  buddy(runner, plistPath, `Delete :${key}`, false);
  buddy(runner, plistPath, `Add :${key} array`, true);
  values.forEach((value, index) => {
    buddy(runner, plistPath, `Add :${key}:${index} string ${value}`, true);
  });
}

/**
 * Read the plist back as JSON via `plutil -convert json -o -` so the concrete types are
 * visible: a `<dict>` comes back as an object, an `<array>` as an array, a `<string>` as a
 * string.
 */
export function plistJson(
  plistPath: string,
  run: BinaryRunner = defaultBinaryRunner,
): Record<string, unknown> {
  const res = run(PLUTIL, ["-convert", "json", "-o", "-", plistPath]);
  if (res.status !== 0) {
    throw new Error(
      `post-build-plist: plutil could not read ${plistPath}: ${(res.stderr ?? "").trim() || `exit ${res.status}`}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.stdout || "null");
  } catch (err) {
    throw new Error(`post-build-plist: plutil output for ${plistPath} is not JSON: ${String(err)}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`post-build-plist: ${plistPath} did not parse as a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Throw unless the URL scheme landed as a real `<array>` of `<string>` under a dict. */
function verifyUrlTypes(plistPath: string, doc: Record<string, unknown>, scheme: string): void {
  const urlTypes = doc.CFBundleURLTypes;
  if (!Array.isArray(urlTypes)) {
    throw new Error(
      `post-build-plist: CFBundleURLTypes is ${JSON.stringify(urlTypes)}, expected an array in ${plistPath}`,
    );
  }
  const first: unknown = urlTypes[0];
  if (first === null || typeof first !== "object" || Array.isArray(first)) {
    throw new Error(
      `post-build-plist: CFBundleURLTypes[0] is ${JSON.stringify(first)}, expected a dict in ${plistPath}`,
    );
  }
  const schemes: unknown = (first as Record<string, unknown>).CFBundleURLSchemes;
  if (!isStringArray(schemes) || !schemes.includes(scheme)) {
    throw new Error(
      `post-build-plist: CFBundleURLTypes[0].CFBundleURLSchemes is ${JSON.stringify(schemes)}, expected an array containing ${JSON.stringify(scheme)}`,
    );
  }
}

/** Throw unless the Bonjour service landed as a real `<array>` of `<string>`. */
function verifyBonjour(plistPath: string, doc: Record<string, unknown>, bonjour: string): void {
  const services: unknown = doc.NSBonjourServices;
  if (!isStringArray(services) || !services.includes(bonjour)) {
    throw new Error(
      `post-build-plist: NSBonjourServices is ${JSON.stringify(services)}, expected an array containing ${JSON.stringify(bonjour)} in ${plistPath}`,
    );
  }
}

/** Apply URL scheme + Bonjour entries to an Info.plist via PlistBuddy and verify the result. */
export function injectInfoPlist(
  plistPath: string,
  config: PlistInjectionConfig,
  options: { platform?: NodeJS.Platform; runner?: PlistRunner; binaryRunner?: BinaryRunner } = {},
): InjectResult {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return { applied: false, reason: "non-darwin platform; skipping Info.plist injection" };
  }
  const { scheme, bonjour } = normalizeConfig(config);
  if (!scheme && !bonjour) {
    return { applied: false, reason: "no url scheme or Bonjour service configured" };
  }
  const runner = options.runner ?? defaultBuddyRunner;
  const binaryRunner = options.binaryRunner ?? defaultBinaryRunner;
  if (scheme) writeUrlTypes(runner, plistPath, scheme);
  if (bonjour) writeStringArray(runner, plistPath, "NSBonjourServices", [bonjour]);

  // Read the plist back and refuse to report success on a dict-keyed-0 or wrong value.
  const doc = plistJson(plistPath, binaryRunner);
  if (scheme) {
    verifyUrlTypes(plistPath, doc, scheme);
  } else if (bonjour) {
    // Nothing was rewritten under CFBundleURLTypes: flag a dict-keyed-0 left by an older
    // injector only when a scheme is already present. An absent key is the caller's choice.
    if (doc.CFBundleURLTypes !== undefined && !Array.isArray(doc.CFBundleURLTypes)) {
      throw new Error(
        `post-build-plist: CFBundleURLTypes is ${JSON.stringify(doc.CFBundleURLTypes)}, expected an array in ${plistPath}`,
      );
    }
  }
  if (bonjour) verifyBonjour(plistPath, doc, bonjour);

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
