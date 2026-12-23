/** Test helpers: create a throwaway repo in the OS temp dir and run the linter over it. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lintCompanionRepo } from "../src/index.js";
import type { LintOptions, LintResult } from "../src/types.js";

export interface TempRepo {
  root: string;
  write(relPath: string, content: string): string;
  read(relPath: string): string;
  clean(): void;
}

/** Create an isolated temp repository with a `write()` helper. */
export function makeTempRepo(): TempRepo {
  const root = mkdtempSync(join(tmpdir(), "companion-lint-test-"));
  return {
    root,
    write(relPath: string, content: string): string {
      const abs = join(root, relPath);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
      return abs;
    },
    read(relPath: string): string {
      return readFileSync(join(root, relPath), "utf8");
    },
    clean(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Lint a temp repo with the given options (root is filled in for you). */
export function lintRepo(root: string, options: LintOptions = {}): LintResult {
  return lintCompanionRepo({ root, configPath: undefined, ...options });
}

/** Return violations filtered to one rule group. */
export function byRule(result: LintResult, rule: LintResult["violations"][number]["rule"]) {
  return result.violations.filter((v) => v.rule === rule);
}

/** Return violations filtered to one code. */
export function byCode(result: LintResult, code: string) {
  return result.violations.filter((v) => v.code === code);
}

/** Return the codes present in a result (sorted, unique). */
export function codes(result: LintResult): string[] {
  return Array.from(new Set(result.violations.map((v) => v.code))).sort();
}
