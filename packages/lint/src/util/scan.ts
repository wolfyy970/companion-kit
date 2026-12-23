/** Repository file discovery shared by every rule. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import {
  DEFAULT_FORBIDDEN_TRANSPORT_GLOBALS,
  DEFAULT_FORBIDDEN_TRANSPORT_PACKAGES,
  DEFAULT_PRO_COMPONENTS,
} from "./defaults.js";
import { join } from "node:path";
import type { LintConfig, ScannedFile } from "../types.js";
import { isAllowedTokenFile, isUnderAnyRoot, matchesAnyPath, trimPath } from "./glob.js";

/** File extensions the linter reads as text. */
export const SCANNED_EXTENSIONS: readonly string[] = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".svg",
  ".json",
  ".md",
  ".mdx",
  ".sh",
];

/** Directory names that are never scanned regardless of configuration. */
export const ALWAYS_IGNORED_DIRECTORIES: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  "out",
];

/** Files larger than this are skipped to keep the gate deterministic and fast. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const ALLOWED_TOKEN_FILES_DEFAULT = ["tokens.css"];
const IGNORE_COLOR_FILES_DEFAULT: string[] = [];
const ALLOWED_ICON_FILES_DEFAULT: string[] = [];
const PRO_COMPONENTS_DEFAULT: string[] = [...DEFAULT_PRO_COMPONENTS];
const ALLOWED_PRO_PATHS_DEFAULT: string[] = [];
const UI_ROOTS_DEFAULT = ["packages/ui/src"];
const FORBIDDEN_TRANSPORT_PACKAGES_DEFAULT: string[] = [...DEFAULT_FORBIDDEN_TRANSPORT_PACKAGES];
const FORBIDDEN_TRANSPORT_GLOBALS_DEFAULT: string[] = [...DEFAULT_FORBIDDEN_TRANSPORT_GLOBALS];
const BANNED_LITERALS_DEFAULT: string[] = [];
const BANNED_WORDS_DEFAULT: string[] = [];
/**
 * Paths never scanned by default: the config file itself (its keys necessarily name
 * the patterns they configure) plus lockfiles and build output.
 */
const IGNORE_PATHS_DEFAULT = [
  "companion-lint.config.json",
  "**/*.lock",
  "pnpm-lock.yaml",
];

export type ResolvedLintConfig = {
  allowedTokenFiles: string[];
  ignoreColorFiles: string[];
  allowedIconFiles: string[];
  ignorePaths: string[];
  proComponents: string[];
  allowedProPaths: string[];
  uiRoots: string[];
  forbiddenTransportPackages: string[];
  forbiddenTransportGlobals: string[];
  bannedLiterals: string[];
  bannedWords: string[];
  rules: NonNullable<LintConfig["rules"]>;
};

/** Merge defaults, a config file body, and explicit options (options win). */
export function resolveConfig(
  configFile: LintConfig = {},
  options: LintConfig = {},
): ResolvedLintConfig {
  const pick = <K extends keyof LintConfig>(key: K): LintConfig[K] | undefined =>
    options[key] !== undefined ? options[key] : configFile[key];

  const ignorePaths = [
    ...IGNORE_PATHS_DEFAULT,
    ...(configFile.ignorePaths ?? []),
    ...(options.ignorePaths ?? []),
    ...(configFile.excludePaths ?? []),
    ...(options.excludePaths ?? []),
  ];

  return {
    allowedTokenFiles: pick("allowedTokenFiles") ?? ALLOWED_TOKEN_FILES_DEFAULT,
    ignoreColorFiles: pick("ignoreColorFiles") ?? IGNORE_COLOR_FILES_DEFAULT,
    allowedIconFiles: pick("allowedIconFiles") ?? ALLOWED_ICON_FILES_DEFAULT,
    ignorePaths: Array.from(new Set(ignorePaths)),
    proComponents: pick("proComponents") ?? PRO_COMPONENTS_DEFAULT,
    allowedProPaths: (pick("allowedProPaths") ?? ALLOWED_PRO_PATHS_DEFAULT).map(trimPath),
    uiRoots: (pick("uiRoots") ?? UI_ROOTS_DEFAULT).map(trimPath),
    forbiddenTransportPackages:
      pick("forbiddenTransportPackages") ?? FORBIDDEN_TRANSPORT_PACKAGES_DEFAULT,
    forbiddenTransportGlobals:
      pick("forbiddenTransportGlobals") ?? FORBIDDEN_TRANSPORT_GLOBALS_DEFAULT,
    bannedLiterals: pick("bannedLiterals") ?? BANNED_LITERALS_DEFAULT,
    bannedWords: pick("bannedWords") ?? BANNED_WORDS_DEFAULT,
    rules: { ...(configFile.rules ?? {}), ...(options.rules ?? {}) },
  };
}

function extensionOf(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0) return "";
  return name.slice(idx).toLowerCase();
}

function isIgnoredFile(relPath: string, config: ResolvedLintConfig): boolean {
  return matchesAnyPath(relPath, config.ignorePaths);
}

/** True when a directory itself is excluded, e.g. via a `dir/**` glob or a bare prefix. */
function isIgnoredDirectory(relDir: string, config: ResolvedLintConfig): boolean {
  return config.ignorePaths.some((entry) => {
    const pattern = trimPath(entry);
    if (pattern === "") return false;
    if (pattern.endsWith("/**")) return relDir === pattern.slice(0, -3);
    if (pattern.endsWith("/*")) return relDir === pattern.slice(0, -2);
    if (/[*?{]/.test(pattern)) return false;
    return relDir === pattern;
  });
}

/** Recursively collect scannable files under `root`. Symlinks are not followed. */
export function scanRepository(root: string, config: ResolvedLintConfig): ScannedFile[] {
  const out: ScannedFile[] = [];

  const walk = (absoluteDir: string, relDir: string): void => {
    let entries;
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      const abs = join(absoluteDir, entry.name);
      if (entry.isDirectory()) {
        if (ALWAYS_IGNORED_DIRECTORIES.includes(entry.name)) continue;
        if (isIgnoredFile(rel, config)) continue;
        if (isIgnoredDirectory(rel, config)) continue;
        walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extensionOf(entry.name);
      if (!SCANNED_EXTENSIONS.includes(ext)) continue;
      if (isIgnoredFile(rel, config)) continue;
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        continue;
      }
      if (size > MAX_FILE_BYTES) continue;
      let content = "";
      try {
        content = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      out.push({
        path: rel,
        name: entry.name,
        absolutePath: abs,
        ext,
        content,
        inUiRoot: isUnderAnyRoot(rel, config.uiRoots),
        isTokenFile: isAllowedTokenFile(rel, config.allowedTokenFiles),
        isColorExempt:
          matchesAnyPath(rel, config.ignoreColorFiles) ||
          rel.includes(".icon/") ||
          rel.endsWith(".icon") ||
          rel.startsWith(".icon/"),
      });
    }
  };

  walk(root, "");
  return out;
}
