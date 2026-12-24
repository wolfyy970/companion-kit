/**
 * Shared public types for @companion/lint.
 *
 * Everything exported from this file is part of the published `.d.ts` surface, so keep
 * names descriptive and never reference repo-local or personal identifiers.
 */

/** The deterministic rule groups enforced by companion-lint. */
export type LintRuleId = "tokens" | "icons" | "pro-boundary" | "transport-boundary" | "hygiene" | "kit";

export const LINT_RULE_IDS: readonly LintRuleId[] = [
  "tokens",
  "icons",
  "pro-boundary",
  "transport-boundary",
  "hygiene",
  "kit",
];

/** A single rule finding. Paths are always repo-relative with forward slashes. */
export interface LintViolation {
  /** Rule group that produced the finding. */
  rule: LintRuleId;
  /** Stable machine-readable identifier for the specific check, e.g. "raw-color-literal". */
  code: string;
  /** Repo-relative POSIX path of the offending file. */
  file: string;
  /** 1-based line number. */
  line: number;
  /** 1-based column number (first character of the match). */
  column: number;
  /** Human-readable explanation shown by the CLI. */
  message: string;
  /** The offending snippet, truncated to a single line. */
  snippet: string;
}

/** Structured result returned by {@link lintCompanionRepo} and by the CLI (with `--json`). */
export interface LintResult {
  /** Absolute path of the repository root that was scanned. */
  root: string;
  /** All violations found, sorted by file, line, column and rule. */
  violations: LintViolation[];
  /** Violation count per rule group (always contains every rule id). */
  counts: Record<LintRuleId, number>;
  /** Number of files scanned after exclusions were applied. */
  filesScanned: number;
  /** Wall-clock duration of the scan in milliseconds. */
  durationMs: number;
}

/** Per-rule toggle map. Every rule defaults to enabled. */
export interface LintRulesConfig {
  tokens?: boolean;
  icons?: boolean;
  "pro-boundary"?: boolean;
  "transport-boundary"?: boolean;
  hygiene?: boolean;
  /** Only the kit itself turns this off. */
  kit?: boolean;
}

/** Configuration accepted by {@link lintCompanionRepo}. All fields are optional. */
export interface LintConfig {
  /** Rule groups to run. Omitted keys default to `true`. */
  rules?: LintRulesConfig;
  /**
   * Files whose color literals are permitted and whose status tokens are defined
   * (e.g. `tokens.css`). Matched as a suffix against the repo-relative path, or against
   * the file basename when the pattern contains no slash.
   */
  allowedTokenFiles?: string[];
  /**
   * Path substrings that exempt a file from the color-literal, tag-color, status-background and
   * `box-shadow` checks entirely (useful for `.icon` vector asset bundles).
   */
  ignoreColorFiles?: string[];
  /** Files exempt from the icon rule (e.g. a vendored icon wrapper). */
  allowedIconFiles?: string[];
  /** Directories/globs never scanned at all. */
  ignorePaths?: string[];
  /** Commercial Pro component names that must never appear in source, exports or JSON. */
  proComponents?: string[];
  /**
   * Repo-relative path prefixes that are allowed to carry a Pro-sounding file or folder
   * name. The canonical companion-kit layout keeps the native `AppShell` replacement at
   * `packages/ui/src/shell/AppShell.tsx`, so repos list that directory here.
   */
  allowedProPaths?: string[];
  /** Directory prefixes (repo-relative) that must stay transport-agnostic. */
  uiRoots?: string[];
  /** Forbidden transport packages inside `uiRoots`. */
  forbiddenTransportPackages?: string[];
  /** Forbidden transport globals inside `uiRoots`, e.g. `fetch`. */
  forbiddenTransportGlobals?: string[];
  /** Literal substrings (case-insensitive) that must never appear in a scanned file. */
  bannedLiterals?: string[];
  /** Whole-word tokens (case-insensitive) that must never appear in a scanned file. */
  bannedWords?: string[];
  /** Extra path prefixes that are never scanned (alias for `ignorePaths`). */
  excludePaths?: string[];
}

/** Options accepted by {@link lintCompanionRepo}. */
export interface LintOptions extends LintConfig {
  /** Repository root to scan. Defaults to `process.cwd()`. */
  root?: string;
  /** Path to a `companion-lint.config.json`. Explicit fields win over the file. */
  configPath?: string;
}

/** A source file loaded into memory and shared by every rule. */
export interface ScannedFile {
  /** Repo-relative POSIX path, e.g. `packages/ui/src/shell/AppShell.tsx`. */
  path: string;
  /** Basename including extension. */
  name: string;
  /** Absolute filesystem path. */
  absolutePath: string;
  /** File extension in lower case, including the dot (or "" when absent). */
  ext: string;
  /** Full UTF-8 file contents. */
  content: string;
  /** True when the file lives under one of the configured `uiRoots`. */
  inUiRoot: boolean;
  /** True when the file is one of the configured `allowedTokenFiles`. */
  isTokenFile: boolean;
  /** True when the file is exempt from the color literal checks. */
  isColorExempt: boolean;
}

/** Resolved configuration shape with every list field populated. */
export interface ResolvedConfigShape {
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
}

/** Result of scanning the repository for candidate files. */
export interface FileScanResult {
  files: ScannedFile[];
  /** Absolute path of the config file that was loaded, if any. */
  configPath?: string;
  /** Resolved configuration (file values merged with explicit options). */
  config: ResolvedConfigShape;
}
