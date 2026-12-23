import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, runCli } from "../src/cli.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "..", "..");
const cliEntry = join(pkgRoot, "dist", "cli.js");

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "companion-lint-cli-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop() as string, { recursive: true, force: true });
});

function write(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function runCliProcess(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cliEntry, ...args], { cwd, encoding: "utf8" });
}

describe("parseArgs", () => {
  test("defaults root to cwd and flags to false", () => {
    const args = parseArgs([], "/tmp/example");
    expect(args.root).toBe("/tmp/example");
    expect(args.configPath).toBeUndefined();
    expect(args.json).toBe(false);
    expect(args.quiet).toBe(false);
    expect(args.help).toBe(false);
  });

  test("parses --config and positional root", () => {
    const args = parseArgs(["--config", "my.config.json", "some/dir"], "/work");
    expect(args.configPath).toBe("my.config.json");
    expect(args.root).toBe(resolve("/work", "some/dir"));
  });

  test("--cwd is an alias for --root", () => {
    expect(parseArgs(["--cwd", "."], "/work").root).toBe("/work");
    expect(parseArgs(["--cwd", "sub"], "/work").root).toBe("/work/sub");
    expect(() => parseArgs(["--cwd"], "/work")).toThrow("--cwd requires a path");
  });

  test("parses --root, --json, --quiet, --help, --version", () => {
    expect(parseArgs(["--root", "x", "--json", "--quiet", "--help", "--version"], "/work")).toMatchObject({
      json: true,
      quiet: true,
      help: true,
      version: true,
    });
  });

  test("throws on an unknown option", () => {
    expect(() => parseArgs(["--nope"], "/work")).toThrow();
  });

  test("throws when --config has no value", () => {
    expect(() => parseArgs(["--config"], "/work")).toThrow();
  });
});

describe("runCli exit codes", () => {
  test("returns 0 for a clean repository", () => {
    const root = tempDir();
    write(root, "src/a.ts", "export const ok = 1;\n");
    const code = runCli(["--quiet", root], root);
    expect(code).toBe(0);
  });

  test("returns 1 when a rule fires", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    const code = runCli(["--quiet", root], root);
    expect(code).toBe(1);
  });

  test("returns 0 for --help and --version", () => {
    const root = tempDir();
    expect(runCli(["--help"], root)).toBe(0);
    expect(runCli(["--version"], root)).toBe(0);
  });

  test("returns 1 for a missing config file", () => {
    const root = tempDir();
    expect(runCli(["--config", join(root, "missing.json"), root], root)).toBe(1);
  });

  test("returns 1 for invalid JSON in a config file", () => {
    const root = tempDir();
    write(root, "companion-lint.config.json", "{ not json");
    expect(runCli([root], root)).toBe(1);
  });

  test("honours the --config path for a clean repo with a strict config file", () => {
    const root = tempDir();
    write(root, "src/a.ts", "export const ok = \"hello\";\n");
    write(
      root,
      "custom.config.json",
      JSON.stringify({ bannedLiterals: ["hello"] }),
    );
    expect(runCli(["--quiet", "--config", join(root, "custom.config.json"), root], root)).toBe(1);
  });

  test("--config resolves relative to cwd", () => {
    const root = tempDir();
    write(root, "src/a.ts", "export const ok = \"hello\";\n");
    write(root, "custom.config.json", JSON.stringify({ bannedLiterals: ["hello"] }));
    expect(runCli(["--quiet", "--config", "custom.config.json", "."], root)).toBe(1);
    expect(runCli(["--quiet", "."], root)).toBe(0);
  });
});

describe("compiled CLI (dist/cli.js) under the current runtime", () => {
  test("is built and executable", () => {
    expect(existsSync(cliEntry)).toBe(true);
  });

  test("exits 0 on a clean temp repo", () => {
    const root = tempDir();
    write(root, "src/a.ts", "export const ok = 1;\n");
    const res = runCliProcess(["--quiet", "."], root);
    expect(res.status).toBe(0);
  });

  test("exits 1 and prints a violation for a dirty temp repo", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    const res = runCliProcess(["."], root);
    expect(res.status).toBe(1);
    expect(res.stdout).toContain("tokens/raw-hex-color");
    expect(res.stdout).toContain("src/a.css:1:13");
  });

  test("--json emits a parseable report", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    const res = runCliProcess(["--json", "."], root);
    expect(res.status).toBe(1);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; violations: { rule: string }[]; counts: Record<string, number> };
    expect(parsed.ok).toBe(false);
    expect(parsed.violations[0]?.rule).toBe("tokens");
    expect(parsed.counts.tokens).toBe(1);
  });

  test("--help prints usage and exits 0", () => {
    const root = tempDir();
    const res = runCliProcess(["--help"], root);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Usage:");
  });

  test("self-lints companion-kit cleanly with the root config", () => {
    const res = runCliProcess(["--config", "companion-lint.config.json", "--quiet", "."], repoRoot);
    expect(res.stdout).toBe("");
    expect(res.status).toBe(0);
  });
});
