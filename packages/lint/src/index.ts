/**
 * @companion/lint
 *
 * Deterministic design-token, icon, Pro-boundary, transport-boundary, hygiene and
 * kit gate for Companion Kit repos. Runs identically under Bun and Node >= 20.19.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { runHygieneRule } from "./rules/hygiene.js";
import { runIconsRule } from "./rules/icons.js";
import { runKitRule } from "./rules/kit.js";
import { runProBoundaryRule } from "./rules/pro-boundary.js";
import { runTokensRule } from "./rules/tokens.js";
import { runTransportBoundaryRule } from "./rules/transport-boundary.js";
import { LINT_RULE_IDS } from "./types.js";
import type { LintConfig, LintOptions, LintResult, LintRuleId, LintViolation } from "./types.js";
import { resolveConfig, scanRepository } from "./util/scan.js";
import type { ResolvedLintConfig } from "./util/scan.js";
import { compareViolations } from "./util/text.js";

export { LINT_RULE_IDS } from "./types.js";
export type {
  LintConfig,
  LintOptions,
  LintResult,
  LintRuleId,
  LintRulesConfig,
  LintViolation,
  ScannedFile,
} from "./types.js";
export { runHygieneRule, lintHygieneFile } from "./rules/hygiene.js";
export { runIconsRule, lintIconsFile, BANNED_ICON_PACKAGES, REQUIRED_ICON_PACKAGE } from "./rules/icons.js";
export { runKitRule, lintKitFile, lintKitVersions } from "./rules/kit.js";
export { runProBoundaryRule, lintProBoundaryFile, pathMatchFor } from "./rules/pro-boundary.js";
export { runTokensRule, lintTokensFile } from "./rules/tokens.js";
export { runTransportBoundaryRule, lintTransportBoundaryFile } from "./rules/transport-boundary.js";
export { globToRegExp, matchesGlob, pathMatches } from "./util/glob.js";
export { resolveConfig, scanRepository } from "./util/scan.js";
export {
  DEFAULT_BANNED_ICON_PACKAGES,
  DEFAULT_FORBIDDEN_TRANSPORT_GLOBALS,
  DEFAULT_FORBIDDEN_TRANSPORT_PACKAGES,
  DEFAULT_PRO_COMPONENTS,
  DEFAULT_REQUIRED_ICON_PACKAGE,
} from "./util/defaults.js";
export type { ResolvedLintConfig } from "./util/scan.js";

/** Config file names searched for when `configPath` is not supplied. */
export const CONFIG_FILE_NAMES: readonly string[] = ["companion-lint.config.json"];

/** Load and parse a `companion-lint.config.json`. Throws a descriptive error on bad JSON. */
export function loadConfigFile(configPath: string): { config: LintConfig; path: string } {
  const abs = resolve(configPath);
  if (!existsSync(abs)) {
    throw new Error(`companion-lint: config file not found: ${abs}`);
  }
  let raw: string;
  try {
    raw = readFileSync(abs, "utf8");
  } catch (error) {
    throw new Error(`companion-lint: could not read config file ${abs}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`companion-lint: invalid JSON in ${abs}: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`companion-lint: config file ${abs} must contain a JSON object`);
  }
  return { config: parsed as LintConfig, path: abs };
}

/**
 * Resolve the config file for a root: an explicit `configPath` (resolved against the
 * current directory, or the root when relative and not found) wins; otherwise the first
 * `companion-lint.config.json` in the root or an ancestor directory is used.
 */
export function findConfig(
  root: string,
  configPath?: string,
): { config: LintConfig; path?: string } {
  if (configPath) {
    const abs = isAbsolute(configPath) ? configPath : resolve(configPath);
    if (existsSync(abs)) return loadConfigFile(abs);
    const fromRoot = resolve(root, configPath);
    if (existsSync(fromRoot)) return loadConfigFile(fromRoot);
    throw new Error(`companion-lint: config file not found: ${configPath}`);
  }
  let dir = resolve(root);
  for (;;) {
    for (const name of CONFIG_FILE_NAMES) {
      const candidate = resolve(dir, name);
      if (existsSync(candidate)) return loadConfigFile(candidate);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { config: {} };
}

function emptyCounts(): Record<LintRuleId, number> {
  return { tokens: 0, icons: 0, "pro-boundary": 0, "transport-boundary": 0, hygiene: 0, kit: 0 };
}

function ruleEnabled(rule: LintRuleId, config: ResolvedLintConfig): boolean {
  const value = config.rules[rule];
  return value !== false;
}

/** Run the enabled rule groups over already-resolved files. With a root, the kit's version is checked too. */
export function runRules(files: ReturnType<typeof scanRepository>, config: ResolvedLintConfig, root?: string): LintViolation[] {
  const violations: LintViolation[] = [];
  if (ruleEnabled("tokens", config)) violations.push(...runTokensRule(files, config));
  if (ruleEnabled("icons", config)) violations.push(...runIconsRule(files, config));
  if (ruleEnabled("pro-boundary", config)) violations.push(...runProBoundaryRule(files, config));
  if (ruleEnabled("transport-boundary", config)) violations.push(...runTransportBoundaryRule(files, config));
  if (ruleEnabled("hygiene", config)) violations.push(...runHygieneRule(files, config));
  if (ruleEnabled("kit", config)) violations.push(...runKitRule(files, root));
  return violations.sort(compareViolations);
}

/**
 * Lint a Companion Kit repository (or any repo that follows the same contract).
 *
 * @example
 * ```ts
 * const result = lintCompanionRepo({ root: process.cwd(), configPath: "companion-lint.config.json" });
 * if (result.violations.length > 0) process.exitCode = 1;
 * ```
 */
export function lintCompanionRepo(options: LintOptions = {}): LintResult {
  const started = Date.now();
  const root = resolve(options.root ?? process.cwd());
  const found = findConfig(root, options.configPath);
  const resolved = resolveConfig(found.config, options);
  const files = scanRepository(root, resolved);
  const violations = runRules(files, resolved, root);

  const counts = emptyCounts();
  for (const violation of violations) counts[violation.rule] += 1;

  return {
    root,
    violations,
    counts,
    filesScanned: files.length,
    durationMs: Date.now() - started,
  };
}

/** Format a violation as one compact line suitable for CI logs. */
export function formatViolation(v: LintViolation): string {
  return `${v.file}:${v.line}:${v.column}  ${v.rule}/${v.code}  ${v.message}`;
}

/** Render a human-readable report. Returns an empty string when there are no violations. */
export function formatReport(result: LintResult): string {
  if (result.violations.length === 0) return "";
  const lines = result.violations.map(formatViolation);
  const summary = LINT_RULE_IDS.filter((rule) => result.counts[rule] > 0)
    .map((rule) => `${rule}=${result.counts[rule]}`)
    .join(", ");
  lines.push("");
  lines.push(
    `companion-lint: ${result.violations.length} violation(s) across ${result.filesScanned} scanned file(s) (${summary})`,
  );
  return lines.join("\n");
}
