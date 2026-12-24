/**
 * Rule group: kit. An app takes the kit as it is.
 *
 *  - `kit-class`: the app styles the kit's own classes.
 *  - `kit-token`: the app sets the kit's own tokens (`--ck-...`), or the shell's measures.
 *  - `own-settings`: the app adds a Settings of its own to the sidebar. The shell has one,
 *    and its types refuse a second, but only where they know the app's ids.
 *  - `kit-version`: a package.json asks for another release of the kit than this check is
 *    from. The packages are released together, so one of them is older than it should be.
 *
 * A real exception says why, on the same line or in a comment just above it:
 * `companion-lint-allow kit-class: the reason`. In a package.json it is a "//" entry.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LintViolation, ScannedFile } from "../types.js";
import { ALWAYS_IGNORED_DIRECTORIES } from "../util/scan.js";
import { LineMap, makeViolation, maskBlockComments } from "../util/text.js";

const STYLES = new Set([".css", ".scss", ".less"]);
const SOURCE = new Set([".ts", ".tsx", ".js", ".jsx"]);

const IN_STYLES = /\.ck-[\w-]+|\[class[^\]]*\bck-/g;
/** A Tailwind variant such as `[&_.ck-rail]:hidden`, or a rule in a string. */
const IN_SOURCE = /\[&[^\]\n]*\.ck-[\w-]+|\.ck-[\w-]+[^"'`\n;]*\{/g;

const KIT_TOKEN = "(?<![\\w-])--(?:ck-[\\w-]+|rail-width|inspector-width|titlebar-height)";
const TOKEN_IN_STYLES = new RegExp(`${KIT_TOKEN}(?=\\s*:)`, "g");
/** Also as a key of a style object, in a Tailwind class, and through `setProperty`. A name that is only read has no colon. */
const TOKEN_IN_SOURCE = new RegExp(`${KIT_TOKEN}(?=\\s*:|["'\`]\\]?:)|setProperty\\(\\s*["'\`]${KIT_TOKEN}`, "g");

/** By its label, or by its id whatever it is called. */
const SETTINGS_PLACE = /\blabel\s*:\s*(["'`])(?:settings|preferences)\1|\bid\s*:\s*(["'`])settings\2/gi;
const SETTINGS_CALL = /\(\s*(["'`])settings\1\s*,\s*(["'`])(?:settings|preferences)\2/gi;

const RELEASE = /(\d+\.\d+\.\d+(?:-[\w.]+?)?)(?:\.tgz)?$/;

type Code = "kit-class" | "kit-token" | "own-settings" | "kit-version";

/** True when the line, or the comment that ends just above it, allows this and says why. */
function allowed(lines: readonly string[], line: number, code: Code): boolean {
  const says = new RegExp(`companion-lint-allow ${code}:[ \\t]*[^\\s*/].*[^\\s*/]`);
  if (says.test(lines[line - 1] ?? "")) return true;
  for (let i = line - 2; i >= 0 && /^\s*(?:\/\/|\/\*|\*)|\*\/\s*$/.test(lines[i]!); i -= 1) if (says.test(lines[i]!)) return true;
  return false;
}

/** Where the braces around an offset open, or -1 outside of any. */
function openBrace(text: string, at: number): number {
  let from = at - 1;
  for (let depth = 0; from >= 0; from -= 1) {
    if (text[from] === "}") depth += 1;
    else if (text[from] === "{" && depth-- === 0) break;
  }
  return from;
}

/** What stands in the braces that open here. */
function inBraces(text: string, open: number): string {
  let to = open + 1;
  for (let depth = 0; to < text.length; to += 1) {
    if (text[to] === "{") depth += 1;
    else if (text[to] === "}" && depth-- === 0) break;
  }
  return text.slice(open, to + 1);
}

/** The first match in each pair of braces, so that one rule or one object is one finding, and needs one reason. */
function* oncePerBraces(text: string, pattern: RegExp): Generator<{ match: RegExpMatchArray; open: number }> {
  const seen = new Set<number>();
  for (const match of text.matchAll(pattern)) {
    const open = openBrace(text, match.index!);
    if (open >= 0 && seen.has(open)) continue;
    seen.add(open);
    yield { match, open };
  }
}

/** Lint one file for all but the versions. */
export function lintKitFile(file: ScannedFile): LintViolation[] {
  const styles = STYLES.has(file.ext);
  if (!styles && !SOURCE.has(file.ext)) return [];
  const map = new LineMap(file.content);
  const lines = file.content.split("\n");
  const text = maskBlockComments(file.content);
  const out: LintViolation[] = [];
  const found = (code: Code, m: RegExpMatchArray, message: string): void => {
    const { line } = map.locate(m.index!);
    if (out.some((v) => v.code === code && v.line === line) || allowed(lines, line, code)) return;
    out.push(makeViolation(map, file.content, file.path, "kit", code, m.index!, m[0].length, message));
  };

  for (const m of text.matchAll(styles ? IN_STYLES : IN_SOURCE)) {
    found("kit-class", m, "This changes how the kit looks in one app. Style your own classes, or change the kit for every app.");
  }
  for (const { match } of oncePerBraces(text, styles ? TOKEN_IN_STYLES : TOKEN_IN_SOURCE)) {
    found("kit-token", match, "This sets a token of the kit's in one app, so the kit's parts look different there. Use a token of your own, or change the kit for every app.");
  }
  if (styles) return out;
  const message = "The shell adds Settings to the sidebar by itself. Remove this one.";
  for (const { match, open } of oncePerBraces(text, SETTINGS_PLACE)) {
    const item = inBraces(text, Math.max(open, 0));
    // A place has an icon. A command has a group, and a settings section a pane.
    if (/\bicon\b/.test(item) && !/\b(?:group|pane)\s*:/.test(item)) found("own-settings", match, message);
  }
  for (const m of text.matchAll(SETTINGS_CALL)) found("own-settings", m, message);
  return out;
}

/** The release this check is from. */
export function ownVersion(): string {
  const manifest = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
  return (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
}

/** Every package.json below a folder. `ignorePaths` doesn't count: apps list theirs there for other reasons. */
function manifests(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const path = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return ALWAYS_IGNORED_DIRECTORIES.includes(e.name) ? [] : manifests(root, path);
    return e.name === "package.json" ? [path] : [];
  });
}

/** Compare every kit package an app asks for with this one. */
export function lintKitVersions(root: string, version = ownVersion()): LintViolation[] {
  if (!existsSync(root)) return [];
  return manifests(root).flatMap((path) => {
    const content = readFileSync(join(root, path), "utf8");
    if (/companion-lint-allow kit-version:[ \t]*[^\s"][^"\n]*[^\s"]/.test(content)) return [];
    const map = new LineMap(content);
    return [...content.matchAll(/"(@companion\/(?:ui|desktop|lint))"\s*:\s*"([^"]+)"/g)].flatMap((m) => {
      const asked = RELEASE.exec(m[2]!)?.[1];
      if (!asked || asked === version) return [];
      return [makeViolation(map, content, path, "kit", "kit-version", m.index!, m[0].length, `${m[1]} is ${asked} and this check is ${version}. The kit is one release: ask for the same one everywhere.`)];
    });
  });
}

/** Run the kit rule. Without a root there is no package.json to look at. */
export function runKitRule(files: readonly ScannedFile[], root?: string): LintViolation[] {
  return [...files.flatMap(lintKitFile), ...(root ? lintKitVersions(root) : [])];
}
