#!/usr/bin/env node
/**
 * companion-lint CLI.
 *
 * Usage:
 *   companion-lint [options] [root]
 *
 * Options:
 *   --config <path>   Path to companion-lint.config.json
 *   --root <path>     Repository root to scan (alias for the positional root)
 *   --cwd <path>      Same as --root, for runners that pass a working directory
 *   --json            Emit a machine-readable JSON report
 *   --quiet           Only print the summary line (or nothing when clean)
 *   --help, -h        Show this help
 *   --version, -v     Print the package version
 *
 * Exit codes: 0 = clean, 1 = violations found or usage/config error.
 */
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatReport, lintCompanionRepo } from "./index.js";

interface CliArgs {
  root: string;
  configPath?: string;
  json: boolean;
  quiet: boolean;
  help: boolean;
  version: boolean;
}

export function parseArgs(argv: readonly string[], cwd = process.cwd()): CliArgs {
  const args: CliArgs = { root: cwd, json: false, quiet: false, help: false, version: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === undefined) continue;
    if (a === "--config" || a === "-c") {
      const next = argv[i + 1];
      if (next === undefined) throw new Error("companion-lint: --config requires a path");
      args.configPath = next;
      i += 1;
    } else if (a === "--root") {
      const next = argv[i + 1];
      if (next === undefined) throw new Error("companion-lint: --root requires a path");
      args.root = resolve(cwd, next);
      i += 1;
    } else if (a === "--cwd") {
      // Alias for a positional root: run against the directory given here.
      const next = argv[i + 1];
      if (next === undefined) throw new Error("companion-lint: --cwd requires a path");
      args.root = resolve(cwd, next);
      i += 1;
    } else if (a === "--json") {
      args.json = true;
    } else if (a === "--quiet" || a === "-q") {
      args.quiet = true;
    } else if (a === "--help" || a === "-h") {
      args.help = true;
    } else if (a === "--version" || a === "-v") {
      args.version = true;
    } else if (a.startsWith("--")) {
      throw new Error(`companion-lint: unknown option ${a}`);
    } else {
      args.root = resolve(cwd, a);
    }
  }
  return args;
}

/** Run the CLI and return the process exit code (0 clean, 1 violations or error). */
export function runCli(argv: readonly string[], cwd = process.cwd()): number {
  let args: CliArgs;
  try {
    args = parseArgs(argv, cwd);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }

  if (args.help) {
    process.stdout.write(helpText());
    return 0;
  }
  if (args.version) {
    let version = "0.0.0";
    try {
      const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
      if (pkg.version) version = pkg.version;
    } catch {
      // fall through with default version
    }
    process.stdout.write(`${version}\n`);
    return 0;
  }

  let result;
  try {
    result = lintCompanionRepo({ root: args.root, configPath: args.configPath });
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 1;
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ok: result.violations.length === 0, ...result }, null, 2)}\n`);
    return result.violations.length === 0 ? 0 : 1;
  }

  const report = formatReport(result);
  if (report !== "") process.stdout.write(`${report}\n`);
  if (result.violations.length === 0 && !args.quiet) {
    process.stdout.write(
      `companion-lint: clean (${result.filesScanned} files scanned, ${result.durationMs}ms)\n`,
    );
  }
  return result.violations.length === 0 ? 0 : 1;
}

function helpText(): string {
  return [
    "companion-lint - design-token, icon, Pro-boundary, transport-boundary, hygiene and kit gate",
    "",
    "Usage:",
    "  companion-lint [--config <path>] [--root <path>] [--json] [--quiet] [root]",
    "",
    "Rules:",
    "  tokens              raw color literals, status token backgrounds, box-shadow, a color for every bare button",
    "  icons               bans the Lucide icon family, enforces @hugeicons/core-free-icons",
    "  pro-boundary        bans commercial Pro component files/imports/registry entries",
    "  transport-boundary  bans electrobun imports and global fetch() under the UI roots",
    "  hygiene             banned literals/words, personal home paths, em/en dashes",
    "  kit                 the kit's classes styled by an app, a second Settings, an older kit",
    "",
    "Exit codes: 0 = clean, 1 = violations or error",
    "",
  ].join("\n");
}

// Only execute when invoked as the entry point (works under Node and Bun).
const invokedDirectly = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    const self = fileURLToPath(import.meta.url);
    // A package bin is usually a symlink (node_modules/.bin/companion-lint -> dist/cli.js),
    // so compare both sides after resolving symlinks.
    const realEntry = realpathSync(resolve(entry));
    const realSelf = realpathSync(resolve(self));
    return realEntry === realSelf || resolve(entry) === resolve(self);
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.exitCode = runCli(process.argv.slice(2));
}
