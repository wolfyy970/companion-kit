/**
 * Rule group: transport-boundary.
 *
 * Fails if any file under the configured `uiRoots` (e.g. `packages/ui/src`) imports
 * `electrobun` or invokes the global `fetch(` function. All data, actions and
 * subscriptions must flow through typed props and adapter interfaces instead.
 */
import type { LintViolation, ScannedFile } from "../types.js";
import type { ResolvedLintConfig } from "../util/scan.js";
import { LineMap, makeViolation, maskBlockComments } from "../util/text.js";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches static import, side-effect import, re-export, dynamic import and require for a package. */
function packageImportRegExp(pkg: string): RegExp {
  const p = escapeRegExp(pkg);
  return new RegExp(
    [
      `\\bfrom\\s*["']${p}(?:/[^"']*)?["']`,
      `\\bimport\\s*["']${p}(?:/[^"']*)?["']`,
      `\\bimport\\(\\s*["']${p}(?:/[^"']*)?["']\\s*\\)`,
      `\\brequire\\(\\s*["']${p}(?:/[^"']*)?["']\\s*\\)`,
    ].join("|"),
    "g",
  );
}

/** Matches a global `fetch(` call while skipping member calls like `client.fetch(`. */
function globalFetchRegExp(name: string): RegExp {
  const n = escapeRegExp(name);
  return new RegExp(`(?<![\\w$.])${n}\\s*\\(`, "g");
}

/** Lint one file for transport imports and global fetch calls. */
export function lintTransportBoundaryFile(
  file: ScannedFile,
  config: ResolvedLintConfig,
): LintViolation[] {
  if (!file.inUiRoot) return [];
  if (!SOURCE_EXTENSIONS.has(file.ext)) return [];
  if (config.allowedIconFiles.some((entry) => file.path === entry)) return [];

  const content = file.content;
  const map = new LineMap(content);
  const masked = maskBlockComments(content);
  const out: LintViolation[] = [];

  for (const pkg of config.forbiddenTransportPackages) {
    const re = packageImportRegExp(pkg);
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "transport-boundary",
          "forbidden-transport-import",
          m.index,
          m[0].length,
          `Files under the UI roots must not import "${pkg}". Pass data through props or an adapter instead.`,
        ),
      );
    }
  }

  for (const global of config.forbiddenTransportGlobals) {
    const re = globalFetchRegExp(global);
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "transport-boundary",
          "forbidden-transport-global",
          m.index,
          m[0].length,
          `Files under the UI roots must not invoke global ${global}(). Receive data through props or an adapter instead.`,
        ),
      );
    }
  }

  return out;
}

/** Run the transport-boundary rule across every scanned file. */
export function runTransportBoundaryRule(
  files: readonly ScannedFile[],
  config: ResolvedLintConfig,
): LintViolation[] {
  const out: LintViolation[] = [];
  for (const file of files) out.push(...lintTransportBoundaryFile(file, config));
  return out;
}
