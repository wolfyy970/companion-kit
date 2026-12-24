/**
 * Rule group: pro-boundary.
 *
 * Fails if any commercial Pro component (see {@link DEFAULT_PRO_COMPONENTS}) appears
 * as a vendored file path, an import/re-export, a
 * component identifier, a string literal, or a committed registry JSON entry.
 *
 * Source scanning is structural (paths, import specifiers, identifiers, string literals)
 * rather than a prose grep, so ordinary English copy in comments or docs is not flagged.
 */
import type { LintViolation, ScannedFile } from "../types.js";
import type { ResolvedLintConfig } from "../util/scan.js";
import { LineMap, makeViolation, maskBlockComments } from "../util/text.js";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);

import { DEFAULT_PRO_COMPONENTS as PRO_COMPONENTS } from "../util/defaults.js";

export { DEFAULT_PRO_COMPONENTS } from "../util/defaults.js";

/** Extensions stripped when deciding whether a file path names a Pro component. */
const CODE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".mts", ".cts", ".css", ".scss", ".less", ".json", ".svg"];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `command-menu` -> `CommandMenu`. */
function pascalCase(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** `command-menu` -> `command_menu`. */
function snakeCase(name: string): string {
  return name.replace(/[^a-zA-Z0-9]+/g, "_");
}

/** Does a repo-relative file path name one of the Pro components? */
export function pathMatchFor(filePath: string, components: readonly string[]): string | undefined {
  const lower = filePath.toLowerCase();
  const parts = lower.split("/");
  const file = parts[parts.length - 1] ?? "";
  let stem = file;
  for (const ext of CODE_EXTENSIONS) {
    if (stem.endsWith(ext)) {
      stem = stem.slice(0, -ext.length);
      break;
    }
  }
  const probe = new Set<string>([stem, stem.replace(/[._]/g, "-"), stem.replace(/[._]/g, "")]);
  if (parts.length >= 2) probe.add(parts[parts.length - 2] ?? "");
  for (const component of components) {
    const c = component.toLowerCase();
    if (probe.has(c) || probe.has(snakeCase(c)) || probe.has(pascalCase(c).toLowerCase()) || probe.has(c.replace(/-/g, ""))) {
      return component;
    }
  }
  return undefined;
}

/** Find a component name inside an import specifier (`@scope/ui/app-shell`, `./command-menu`). */
function componentInSpecifier(specifier: string, components: readonly string[]): string | undefined {
  const parts = specifier.toLowerCase().split(/[/\\]/).filter(Boolean);
  for (const raw of parts) {
    const part = raw.replace(/\.(?:tsx?|jsx?|mjs|cjs|json|css)$/, "");
    const dashed = part.replace(/[_.]/g, "-");
    for (const component of components) {
      const c = component.toLowerCase();
      if (part === c || dashed === c || part === c.replace(/-/g, "")) return component;
    }
  }
  return undefined;
}

/**
 * Resolve a relative import specifier to a repo-relative POSIX module path (without the
 * extension) so an import that points at an `allowedProPaths` canonical native
 * replacement can be recognised. Bare package specifiers return undefined.
 */
function resolveRelativeSpecifier(filePath: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = filePath.split("/").slice(0, -1);
  const parts = [...base];
  for (const seg of specifier.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/").replace(/\.(?:tsx?|jsx?|mjs|cjs|mts|cts)$/i, "");
}

/** Strip an extension from a repo-relative path for comparison. */
function stripExt(p: string): string {
  return p.replace(/\.(?:tsx?|jsx?|mjs|cjs|mts|cts)$/i, "");
}

/**
 * True when a resolved relative import specifier points at an allowed native
 * replacement file itself. Entries that name a component file (for example
 * `packages/ui/src/shell/AppShell.tsx`) exempt imports that resolve exactly to that
 * module (with or without its extension); directory entries exempt nothing here, so a
 * canvas file importing `./command-menu` is still reported.
 */
function isAllowedResolved(resolved: string | undefined, allowedProPaths: readonly string[]): boolean {
  if (!resolved) return false;
  return allowedProPaths.some((prefix) => {
    const p = stripExt(prefix);
    return p !== "" && resolved === p;
  });
}

/** Lint source files (.ts/.tsx/.js/...). */
function lintSource(
  file: ScannedFile,
  components: readonly string[],
  isAllowedNativeFile: boolean,
  allowedProPaths: readonly string[],
): LintViolation[] {
  const out: LintViolation[] = [];
  const map = new LineMap(file.content);
  const masked = maskBlockComments(file.content);

  // 1. Import / re-export / dynamic import / require specifiers.
  const specRe = /(?:\bfrom\s*|\brequire\(\s*|\bimport\(\s*)(["'])([^"'\n]+)\1/g;
  let m: RegExpExecArray | null;
  while ((m = specRe.exec(masked)) !== null) {
    const spec = m[2] ?? "";
    if (isAllowedResolved(resolveRelativeSpecifier(file.path, spec), allowedProPaths)) continue;
    const hit = componentInSpecifier(spec, components);
    if (!hit) continue;
    out.push(
      makeViolation(
        map,
        file.content,
        file.path,
        "pro-boundary",
        "pro-component-import",
        m.index,
        m[0].length,
        `Import of "${spec}" resolves to commercial Pro component "${hit}". Use the native @companion/ui replacement.`,
      ),
    );
  }

  // 2. Component identifiers: a JSX tag or identifier whose PascalCase spelling matches
  // one of the configured component names (for example a kebab-case name converted to
  // PascalCase, optionally followed by a suffix such as "Board"). A file explicitly
  // listed in `allowedProPaths` is the canonical native replacement and keeps its name.
  // What comes from the kit by name is the native replacement itself.
  const fromKit = new Set([...masked.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@companion\/ui["']/g)].flatMap((i) => i[1]!.match(/[\w$]+/g) ?? []));
  for (const component of components) {
    const pascal = pascalCase(component);
    if (pascal.length < 3) continue;
    const identRe = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(pascal)}(?:[A-Za-z0-9_$]*)`, "g");
    while ((m = identRe.exec(masked)) !== null) {
      if (isAllowedNativeFile || fromKit.has(m[0])) continue;
      out.push(
        makeViolation(
          map,
          file.content,
          file.path,
          "pro-boundary",
          "pro-component-identifier",
          m.index,
          m[0].length,
          `Identifier "${m[0]}" matches commercial Pro component "${component}". Use the native @companion/ui replacement.`,
        ),
      );
    }
  }

  // 3. String literals naming a component in kebab, snake, Pascal or squashed form.
  const litRe = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
  while ((m = litRe.exec(masked)) !== null) {
    const inner = m[2] ?? "";
    if (isAllowedNativeFile) continue;
    if (isAllowedResolved(resolveRelativeSpecifier(file.path, inner), allowedProPaths)) continue;
    const lower = inner.toLowerCase();
    for (const component of components) {
      const c = component.toLowerCase();
      const candidates = [c, snakeCase(c), pascalCase(c).toLowerCase(), c.replace(/-/g, "")];
      const wordRe = new RegExp(
        `(?<![a-z0-9_$-])(?:${candidates.map(escapeRegExp).join("|")})(?![a-z0-9_-])`,
      );
      if (!wordRe.test(lower)) continue;
      out.push(
        makeViolation(
          map,
          file.content,
          file.path,
          "pro-boundary",
          "pro-component-string",
          m.index,
          m[0].length,
          `String literal references commercial Pro component "${component}". Use the native @companion/ui replacement.`,
        ),
      );
      break;
    }
  }

  return out;
}

/** Lint committed registry JSON: any string or key equal to / ending in a component name counts. */
function lintJson(file: ScannedFile, components: readonly string[]): LintViolation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    return [];
  }
  const found = new Set<string>();
  const check = (value: string): void => {
    const clean = value.toLowerCase().replace(/\\/g, "/");
    for (const component of components) {
      const c = component.toLowerCase();
      const bare = clean.replace(/\.(?:tsx?|jsx?|mjs|cjs|json)$/, "");
      if (
        clean === c ||
        bare === c ||
        clean.endsWith(`/${c}`) ||
        bare.endsWith(`/${c}`) ||
        clean.startsWith(`${c}/`) ||
        clean.includes(`/${c}/`) ||
        clean === `${c}.json`
      ) {
        found.add(component);
      }
    }
  };
  const collect = (value: unknown): void => {
    if (typeof value === "string") check(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") {
      for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        check(key);
        collect(val);
      }
    }
  };
  collect(parsed);
  if (found.size === 0) return [];

  const out: LintViolation[] = [];
  const map = new LineMap(file.content);
  const lower = file.content.toLowerCase();
  for (const component of found) {
    const idx = lower.indexOf(component);
    const loc = map.locate(idx >= 0 ? idx : 0);
    out.push({
      rule: "pro-boundary",
      code: "pro-registry-entry",
      file: file.path,
      line: loc.line,
      column: loc.column,
      message: `Registry JSON references commercial Pro component "${component}". Remove the entry.`,
      snippet: component,
    });
  }
  return out;
}

function dedupe(violations: LintViolation[]): LintViolation[] {
  const seen = new Set<string>();
  const out: LintViolation[] = [];
  for (const v of violations) {
    const key = `${v.file}:${v.line}:${v.column}:${v.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

/** Lint one file for Pro component leaks. */
export function lintProBoundaryFile(file: ScannedFile, components: readonly string[]): LintViolation[] {
  return lintProBoundaryFileWithOptions(file, components, []);
}

/** Lint one file for Pro component leaks, honouring allowed native replacement paths. */
export function lintProBoundaryFileWithOptions(
  file: ScannedFile,
  components: readonly string[],
  allowedProPaths: readonly string[],
): LintViolation[] {
  const out: LintViolation[] = [];

  // 1. Vendored file path (source, CSS or JSON), never inside the linter's own fixtures dir
  //    or an explicitly allowed native replacement path.
  const allowedPath = allowedProPaths.some(
    (prefix) => file.path === prefix || file.path.startsWith(prefix + "/"),
  );
  const hit = allowedPath ? undefined : pathMatchFor(file.path, components);
  if (hit && !file.path.includes("/fixtures/")) {
    out.push({
      rule: "pro-boundary",
      code: "pro-vendored-file",
      file: file.path,
      line: 1,
      column: 1,
      message: `Vendored file path names commercial Pro component "${hit}". Replace with a native @companion/ui component.`,
      snippet: file.path.split("/").pop() ?? file.path,
    });
  }

  // 2. Source imports, identifiers and string literals.
  if (SOURCE_EXTENSIONS.has(file.ext) && !file.path.includes("/node_modules/")) {
    out.push(...lintSource(file, components, allowedPath, allowedProPaths));
  }

  // 3. Committed registry JSON (any JSON outside the linter's own fixtures).
  if (file.ext === ".json" && !file.path.includes("/fixtures/") && !file.path.startsWith("packages/lint/")) {
    out.push(...lintJson(file, components));
  }

  return dedupe(out);
}

/** Run the pro-boundary rule across every scanned file. */
export function runProBoundaryRule(
  files: readonly ScannedFile[],
  config: ResolvedLintConfig,
): LintViolation[] {
  const out: LintViolation[] = [];
  for (const file of files) {
    out.push(
      ...lintProBoundaryFileWithOptions(
        file,
        config.proComponents ?? [...PRO_COMPONENTS],
        config.allowedProPaths ?? [],
      ),
    );
  }
  return dedupe(out);
}
