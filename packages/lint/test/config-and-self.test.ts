import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONFIG_FILE_NAMES,
  findConfig,
  formatReport,
  formatViolation,
  lintCompanionRepo,
  loadConfigFile,
  resolveConfig,
  runRules,
  scanRepository,
} from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "..", "..");

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "companion-lint-config-"));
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

describe("config resolution", () => {
  test("loadConfigFile parses a JSON config", () => {
    const root = tempDir();
    write(root, "companion-lint.config.json", JSON.stringify({ bannedWords: ["acme"] }));
    const loaded = loadConfigFile(join(root, "companion-lint.config.json"));
    expect(loaded.config.bannedWords).toEqual(["acme"]);
  });

  test("loadConfigFile throws a descriptive error for missing or invalid files", () => {
    const root = tempDir();
    expect(() => loadConfigFile(join(root, "missing.json"))).toThrow(/not found/);
    write(root, "broken.json", "{ nope");
    expect(() => loadConfigFile(join(root, "broken.json"))).toThrow(/invalid JSON/);
    write(root, "array.json", "[]");
    expect(() => loadConfigFile(join(root, "array.json"))).toThrow(/JSON object/);
  });

  test("findConfig walks up from the root", () => {
    const root = tempDir();
    write(root, "companion-lint.config.json", JSON.stringify({ bannedLiterals: ["globally-banned"] }));
    const nested = join(root, "packages", "app", "src");
    mkdirSync(nested, { recursive: true });
    const found = findConfig(nested);
    expect(found.path).toBe(join(root, "companion-lint.config.json"));
    expect(found.config.bannedLiterals).toEqual(["globally-banned"]);
  });

  test("findConfig returns an empty config when none exists", () => {
    const root = tempDir();
    const found = findConfig(root);
    expect(found.config).toEqual({});
    expect(found.path).toBeUndefined();
  });

  test("explicit options win over config file values", () => {
    const root = tempDir();
    write(root, "companion-lint.config.json", JSON.stringify({ bannedLiterals: ["from-file"], uiRoots: ["from-file-root"] }));
    write(root, "src/a.ts", "export const x = \"from-file\";\n");
    const fromFile = lintCompanionRepo({ root });
    expect(fromFile.violations.length).toBe(1);
    const overridden = lintCompanionRepo({ root, bannedLiterals: ["nothing-here"] });
    expect(overridden.violations.length).toBe(0);
  });

  test("default config bans the canonical Pro components and transport packages", () => {
    const resolved = resolveConfig();
    expect(resolved.proComponents.length).toBe(4);
    expect(resolved.forbiddenTransportPackages).toEqual(["electrobun"]);
    expect(resolved.forbiddenTransportGlobals).toEqual(["fetch"]);
    expect(resolved.uiRoots).toEqual(["packages/ui/src"]);
    expect(resolved.allowedTokenFiles).toContain("tokens.css");
  });

  test("config file names include companion-lint.config.json", () => {
    expect(CONFIG_FILE_NAMES).toContain("companion-lint.config.json");
  });
});

describe("rule toggles", () => {
  test("disabling a rule removes its violations", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    expect(lintCompanionRepo({ root }).violations.length).toBe(1);
    const off = lintCompanionRepo({ root, rules: { tokens: false } });
    expect(off.violations).toEqual([]);
    expect(off.counts.tokens).toBe(0);
  });

  test("rules can be disabled in the config file", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    write(root, "companion-lint.config.json", JSON.stringify({ rules: { tokens: false } }));
    expect(lintCompanionRepo({ root }).violations).toEqual([]);
  });
});

describe("ignorePaths and scanning", () => {
  test("node_modules, dist and .git are never scanned", () => {
    const root = tempDir();
    write(root, "node_modules/pkg/index.ts", "import { x } from \"electrobun\";\n");
    write(root, "dist/bundle.js", "const c = '#ff0000';\n");
    write(root, ".git/hooks/pre-commit", "export const c = \"#ff0000\";\n");
    expect(lintCompanionRepo({ root }).violations).toEqual([]);
  });

  test("ignorePaths excludes matching files", () => {
    const root = tempDir();
    write(root, "generated/thing.ts", "export const c = \"#ff0000\";\n");
    expect(lintCompanionRepo({ root }).violations.length).toBe(1);
    expect(lintCompanionRepo({ root, ignorePaths: ["generated/**"] }).violations).toEqual([]);
  });

  test("excludePaths is an alias for ignorePaths", () => {
    const root = tempDir();
    write(root, "generated/thing.ts", "export const c = \"#ff0000\";\n");
    expect(lintCompanionRepo({ root, excludePaths: ["generated/**"] }).violations).toEqual([]);
  });

  test("unsupported extensions are skipped", () => {
    const root = tempDir();
    write(root, "notes.txt", "export const c = \"#ff0000\";\n");
    expect(lintCompanionRepo({ root }).filesScanned).toBe(0);
  });
});

describe("result shape", () => {
  test("counts always contain every rule id", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    const result = lintCompanionRepo({ root });
    expect(Object.keys(result.counts).sort()).toEqual(
      ["hygiene", "icons", "kit", "pro-boundary", "tokens", "transport-boundary"].sort(),
    );
    expect(result.filesScanned).toBe(1);
    expect(typeof result.durationMs).toBe("number");
    expect(result.root).toBe(resolve(root));
  });

  test("violations are sorted by file, line and column", () => {
    const root = tempDir();
    write(root, "src/b.ts", "export const b = \"#ff0000\";\n");
    write(root, "src/a.ts", "export const a = \"#00ff00\";\n");
    const result = lintCompanionRepo({ root });
    expect(result.violations.map((v) => v.file)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("formatViolation renders file:line:column rule/code message", () => {
    const root = tempDir();
    write(root, "src/a.css", "\n.x { color: #ff0000; }\n");
    const hit = lintCompanionRepo({ root }).violations[0];
    expect(hit).toBeDefined();
    const line = formatViolation(hit!);
    expect(line).toContain("src/a.css:2:13");
    expect(line).toContain("tokens/raw-hex-color");
  });

  test("formatReport is empty for a clean result and includes a summary otherwise", () => {
    const root = tempDir();
    write(root, "src/a.ts", "export const ok = 1;\n");
    expect(formatReport(lintCompanionRepo({ root }))).toBe("");
    write(root, "src/b.css", ".x { color: #ff0000; }\n");
    const report = formatReport(lintCompanionRepo({ root }));
    expect(report).toContain("1 violation(s)");
    expect(report).toContain("tokens=1");
  });

  test("runRules and scanRepository can be composed directly", () => {
    const root = tempDir();
    write(root, "src/a.css", ".x { color: #ff0000; }\n");
    const config = resolveConfig();
    const files = scanRepository(root, config);
    const violations = runRules(files, config);
    expect(violations.length).toBe(1);
  });
});

describe("companion-kit self-lint", () => {
  test("companion-kit passes its own root config with zero violations", () => {
    const result = lintCompanionRepo({
      root: repoRoot,
      configPath: join(repoRoot, "companion-lint.config.json"),
    });
    expect(result.violations).toEqual([]);
    expect(result.filesScanned).toBeGreaterThan(0);
  });

  test("the linter's own source is scanned and stays clean", () => {
    const config = JSON.parse(readFileSync(join(repoRoot, "companion-lint.config.json"), "utf8")) as {
      ignorePaths?: string[];
    };
    // Re-include the linter's own src (tests are excluded because they embed fixtures).
    const ignorePaths = (config.ignorePaths ?? []).filter((p) => p !== "packages/lint/test/**");
    const result = lintCompanionRepo({
      root: repoRoot,
      configPath: join(repoRoot, "companion-lint.config.json"),
      ignorePaths,
    });
    const sourceFiles = scanRepository(repoRoot, resolveConfig({ ...config, ignorePaths })).filter((f) =>
      f.path.startsWith("packages/lint/src/"),
    );
    expect(sourceFiles.length).toBeGreaterThan(10);
    expect(result.violations.filter((v) => v.file.startsWith("packages/lint/src/"))).toEqual([]);
  });
});
