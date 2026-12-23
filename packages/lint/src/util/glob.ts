/**
 * Small glob + path helpers shared by the scanner and rules.
 * Deliberately dependency-free so the compiled package runs identically under Bun and Node.
 */

/** Convert a slash-separated glob into an anchored RegExp. Supports `*`, `**`, `?` and `{a,b}`. */
export function globToRegExp(glob: string): RegExp {
  let out = "^";
  let i = 0;
  const g = normalizeSlashes(glob);
  while (i < g.length) {
    const c = g[i] ?? "";
    if (c === "*") {
      const next = g[i + 1] ?? "";
      if (next === "*") {
        i += 2;
        if (g[i] === "/") {
          out += "(?:.*/)?";
          i += 1;
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
        i += 1;
      }
      continue;
    }
    if (c === "?") {
      out += "[^/]";
      i += 1;
      continue;
    }
    if (c === "{") {
      const end = g.indexOf("}", i);
      if (end !== -1) {
        const alts = g.slice(i + 1, end).split(",").map(escapeRegExp);
        out += `(?:${alts.join("|")})`;
        i = end + 1;
        continue;
      }
    }
    out += escapeRegExp(c);
    i += 1;
  }
  out += "$";
  return new RegExp(out);
}

/** True when `value` matches `pattern` as a glob. */
export function matchesGlob(value: string, pattern: string): boolean {
  return globToRegExp(pattern).test(normalizeSlashes(value));
}

/** Normalize Windows separators to POSIX slashes. */
export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

/** Escape a string for literal use inside a RegExp. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Strip a leading `./` and any trailing slashes. */
export function trimPath(value: string): string {
  return normalizeSlashes(value).replace(/^\.\//, "").replace(/\/+$/, "");
}

/**
 * Test a repo-relative path against a configured path entry.
 *
 * - Globs (containing `*`, `?` or `{`) are matched with {@link matchesGlob}.
 * - Entries containing a slash are treated as path prefixes (or exact matches).
 * - Entries without a slash match the basename, a single path segment, or a suffix.
 */
export function pathMatches(relPath: string, entry: string): boolean {
  const p = trimPath(relPath);
  const raw = trimPath(entry);
  if (raw === "") return false;
  if (/[*?{]/.test(raw)) return matchesGlob(p, raw);
  if (raw.includes("/")) return p === raw || p.startsWith(raw + "/");
  const segments = p.split("/");
  if (segments.includes(raw)) return true;
  return segments[segments.length - 1] === raw;
}

/** True when the repo-relative path is inside (or equal to) one of the given roots. */
export function isUnderAnyRoot(relPath: string, roots: readonly string[]): boolean {
  const p = trimPath(relPath);
  return roots.some((root) => {
    const r = trimPath(root);
    return r !== "" && (p === r || p.startsWith(r + "/"));
  });
}

/** True when a repo-relative path matches any of the configured entries. */
export function matchesAnyPath(relPath: string, entries: readonly string[] | undefined): boolean {
  if (!entries || entries.length === 0) return false;
  return entries.some((entry) => pathMatches(relPath, entry));
}

/** True when the file belongs to one of the allowed token files (suffix or basename match). */
export function isAllowedTokenFile(relPath: string, allowed: readonly string[] | undefined): boolean {
  if (!allowed || allowed.length === 0) return false;
  const p = trimPath(relPath);
  const name = p.split("/").pop() ?? p;
  return allowed.some((entry) => {
    const e = trimPath(entry);
    if (e === "") return false;
    if (e.includes("/")) return p === e || p.endsWith("/" + e);
    return name === e;
  });
}
