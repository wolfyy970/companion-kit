/**
 * Rule group: hygiene.
 *
 * Fails on:
 *  - configurable `bannedLiterals` (case-insensitive substrings) and `bannedWords`
 *    (whole-word, case-insensitive) supplied by the consuming repo's config
 *  - personal home paths: `/Users/<name>`, `/home/<name>`, `C:\Users\<name>`
 *  - Unicode em dash (U+2014) and en dash (U+2013) anywhere in code, tests or docs
 */
import type { LintViolation, ScannedFile } from "../types.js";
import type { ResolvedLintConfig } from "../util/scan.js";
import { LineMap, makeViolation, wholeWordRegExp } from "../util/text.js";

/** Documented placeholder host names used in docs and test fixtures. */
export const PRIVATE_HOST_SUFFIXES: readonly string[] = [".local", ".lan", ".localhost", ".internal"];

/**
 * Personal home directory patterns.
 *
 * These are built from fragments so this source file does not itself contain the
 * literal path shapes it forbids (keeping companion-lint self-clean under `--config`).
 */
function personalPathRegExps(): { label: string; re: RegExp }[] {
  const home = "home";
  const users = "Users";
  // `/Users/<name>/...` on macOS and `/home/<name>/...` on Linux. The name must be a
  // real-looking account directory: not a placeholder, not a glob and not a docs path.
  const posix = new RegExp(`(?:^|[^A-Za-z0-9._-])\\/(?:${users}|${home})\\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:\\/|\\b)`, "g");
  // `C:\Users\<name>\...` on Windows (also `C:/Users/<name>/...`).
  const win = new RegExp(`[A-Za-z]:\\\\?${users}\\\\+([A-Za-z0-9][A-Za-z0-9._-]*)`, "gi");
  return [
    { label: "POSIX personal home path", re: posix },
    { label: "Windows personal home path", re: win },
  ];
}

/** Account names that are documentation placeholders rather than real people. */
const PLACEHOLDER_ACCOUNTS = new Set([
  "yourname",
  "your-name",
  "username",
  "user",
  "name",
  "me",
  "example",
  "you",
  "someone",
  "person",
  "user-name",
  "your_user",
  "acct",
]);

/** Files exempt from the generic hygiene scan (lockfiles and binary-ish assets). */
const HYGIENE_SKIP_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf"]);

/** Characters treated as non-word boundaries for whole-word bannedWords. */
const DASH = "\u2014";
const EN_DASH = "\u2013";

function skipFile(file: ScannedFile): boolean {
  if (HYGIENE_SKIP_EXTENSIONS.has(file.ext)) return true;
  if (file.name === "pnpm-lock.yaml" || file.name === "package-lock.json" || file.name === "yarn.lock") return true;
  return false;
}

/** Lint one file for banned literals, banned words, personal paths and em/en dashes. */
export function lintHygieneFile(file: ScannedFile, config: ResolvedLintConfig): LintViolation[] {
  if (skipFile(file)) return [];
  const content = file.content;
  const map = new LineMap(content);
  const out: LintViolation[] = [];
  const lower = content.toLowerCase();

  // 1. Banned literals (case-insensitive substring).
  for (const literal of config.bannedLiterals) {
    if (literal === "") continue;
    const needle = literal.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = lower.indexOf(needle, from);
      if (idx === -1) break;
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "hygiene",
          "banned-literal",
          idx,
          literal.length,
          `Forbidden literal "${literal}" (configured in bannedLiterals).`,
        ),
      );
      from = idx + Math.max(needle.length, 1);
    }
  }

  // 2. Banned words (whole-word, case-insensitive).
  for (const word of config.bannedWords) {
    if (word === "") continue;
    const re = wholeWordRegExp(word, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "hygiene",
          "banned-word",
          m.index,
          m[0].length,
          `Forbidden word "${word}" (configured in bannedWords).`,
        ),
      );
    }
  }

  // 3. Personal home paths.
  for (const { label, re } of personalPathRegExps()) {
    const r = new RegExp(re.source, re.flags);
    let m: RegExpExecArray | null;
    while ((m = r.exec(content)) !== null) {
      const account = (m[1] ?? "").toLowerCase();
      if (account === "" || PLACEHOLDER_ACCOUNTS.has(account)) continue;
      // A glob or template placeholder (`/Users/*`, `/Users/${name}`) is not a personal path.
      if (/[*${]/.test(m[0])) continue;
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "hygiene",
          "personal-home-path",
          m.index,
          m[0].length,
          `${label} detected ("${m[0].trim()}"). Use a neutral placeholder such as ~/.config/<app> instead.`,
        ),
      );
    }
  }

  // 4. Unicode em/en dashes.
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch !== DASH && ch !== EN_DASH) continue;
    const isEm = ch === DASH;
    out.push(
      makeViolation(
        map,
        content,
        file.path,
        "hygiene",
        "unicode-dash",
        i,
        1,
        `Unicode ${isEm ? "em" : "en"} dash is forbidden; use an ASCII hyphen instead.`,
      ),
    );
  }

  return out;
}

/** Run the hygiene rule across every scanned file. */
export function runHygieneRule(files: readonly ScannedFile[], config: ResolvedLintConfig): LintViolation[] {
  const out: LintViolation[] = [];
  for (const file of files) out.push(...lintHygieneFile(file, config));
  return out;
}
