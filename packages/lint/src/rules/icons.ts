/**
 * Rule group: icons.
 *
 * Fails on `lucide-react` (and the documented icons family alternatives) imports in
 * scanned source, and enforces `@hugeicons/core-free-icons` for UI icons.
 */
import type { LintViolation, ScannedFile } from "../types.js";
import type { ResolvedLintConfig } from "../util/scan.js";
import { LineMap, makeViolation, maskBlockComments } from "../util/text.js";

import { DEFAULT_BANNED_ICON_PACKAGES, DEFAULT_REQUIRED_ICON_PACKAGE } from "../util/defaults.js";

/** Packages whose import is an automatic violation. */
export const BANNED_ICON_PACKAGES: readonly string[] = DEFAULT_BANNED_ICON_PACKAGES;

/** The mandated icon package. */
export const REQUIRED_ICON_PACKAGE = DEFAULT_REQUIRED_ICON_PACKAGE;

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);

/** Match static imports, re-exports and `require()` calls for a package name. */
function packageReferenceRegExp(pkg: string): RegExp {
  return new RegExp(
    `(?:\\bfrom\\s*["']${pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/[^"']*)?["']|\\brequire\\(\\s*["']${pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/[^"']*)?["']\\s*\\)|\\bimport\\s*\\(?\\s*["']${pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/[^"']*)?["'])`,
    "g",
  );
}

const BANNED_ICON_RES: readonly { pkg: string; re: RegExp }[] = BANNED_ICON_PACKAGES.map((pkg) => ({
  pkg,
  re: packageReferenceRegExp(pkg),
}));

/** Dynamic `import("lucide-react")` is covered by the same regex; `import type` is allowed. */
export function lintIconsFile(file: ScannedFile, config: ResolvedLintConfig): LintViolation[] {
  if (!SOURCE_EXTENSIONS.has(file.ext)) return [];
  if (config.allowedIconFiles.some((entry) => file.path === entry || file.path.startsWith(entry + "/"))) {
    return [];
  }
  const content = file.content;
  const map = new LineMap(content);
  const masked = maskBlockComments(content);
  const out: LintViolation[] = [];

  for (const { pkg, re } of BANNED_ICON_RES) {
    const r = new RegExp(re.source, re.flags);
    let m: RegExpExecArray | null;
    while ((m = r.exec(masked)) !== null) {
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "icons",
          "banned-icon-package",
          m.index,
          m[0].length,
          `"${pkg}" is banned. Use ${REQUIRED_ICON_PACKAGE} for UI icons.`,
        ),
      );
    }
  }
  return out;
}

/** Run the icons rule across every scanned file. */
export function runIconsRule(files: readonly ScannedFile[], config: ResolvedLintConfig): LintViolation[] {
  const out: LintViolation[] = [];
  for (const file of files) out.push(...lintIconsFile(file, config));
  return out;
}
