/**
 * Rule group: tokens.
 *
 * Fails on:
 *  - raw color literals (hex, rgb/rgba, hsl/hsla, oklch) in scanned CSS/TS/TSX outside
 *    the allowed token files (tokens.css) and `.icon` vector assets
 *  - `--color-status-*` / `--ck-status-*` tokens used as `background` / `background-color`
 *  - `box-shadow` values other than `var(--shadow-modal)` or `none`
 *  - a color given to every bare `button` or `a` in some place, such as `.page button`: that is stronger than one
 *    class, so it takes the color from the kit's own parts there too. A real exception says why:
 *    `companion-lint-allow tag-color: the reason`, on the same line or in a comment just above it.
 */
import type { LintViolation, ScannedFile } from "../types.js";
import type { ResolvedLintConfig } from "../util/scan.js";
import { allowed, LineMap, makeViolation, maskBlockComments } from "../util/text.js";

/** Extensions that can carry raw color literals. */
const COLOR_EXTENSIONS = new Set([".css", ".scss", ".less", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

/** Extensions that can carry CSS declarations (status background and box-shadow checks). */
const STYLE_EXTENSIONS = new Set([
  ".css",
  ".scss",
  ".less",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".html",
  ".svg",
]);

/**
 * Raw hex color literal (3, 4, 6 or 8 hex digits). The lookbehind keeps URL fragments
 * and CSS id selectors (`#a1` is not matched anyway; `#fff` inside an id selector is)
 * from being reported only when preceded by an identifier character or `&`.
 */
const HEX_RE = /(?<![\w&-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;

/** Functional color literals. `oklab`/`hwb`/`lab`/`lch` are siblings of `oklch`. */
const FUNC_COLOR_RE = /\b(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch)\([^)]*\)/gi;

/** A declaration or JS property named `background` / `backgroundColor` / `background-color`. */
const BACKGROUND_PROP_RE = /(?<![-\w])(?:background-color|background|backgroundColor)\s*[:=]\s*(["'`]?)/gi;

/** A status token reference: `var(--color-status-danger)` or `var(--ck-status-ok)`. */
const STATUS_TOKEN_RE = /var\(\s*--(?:color|ck)-status-[a-z0-9-]+\s*\)/i;

/** Tailwind arbitrary background utility on a status token: `bg-[var(--color-status-ok)]`. */
const TAILWIND_STATUS_BG_RE = /\bbg-\[var\(\s*--(?:color|ck)-status-[a-z0-9-]+\s*\)\]/gi;

/** `box-shadow` declaration (CSS) or `boxShadow` property (JS/JSX). */
const BOX_SHADOW_PROP_RE = /(?<![-\w])(?:box-shadow|boxShadow)\s*[:=]\s*/gi;

/** Values that legitimately satisfy the modal-only shadow contract. */
const ALLOWED_BOX_SHADOW = /^(?:none|var\(\s*--shadow-modal\s*\)|var\(\s*--shadow-modal\s*\)\s*!important|none\s*!important)$/i;

/** Where rules are written out, and not only declarations. */
const RULE_EXTENSIONS = new Set([".css", ".scss", ".less"]);

/** A rule with nothing nested in it: its selectors, and what it sets. */
const RULE_RE = /([^{};]+)\{([^{}]*)\}/g;

const SETS_COLOR = /(?:^|[;\s])(?:color|background|background-color)\s*:/;

/** Splits where a character of `at` stands outside of every parenthesis and bracket. */
function splitOutside(text: string, at: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  for (const c of text) {
    if (c === "(" || c === "[") depth += 1;
    else if (c === ")" || c === "]") depth -= 1;
    if (depth === 0 && at.test(c)) parts.push("");
    else parts[parts.length - 1] += c;
  }
  return parts;
}

/** Leaves out what stands in `:where(...)`: it adds nothing to how strong a selector is. */
function withoutWhere(selector: string): string {
  let out = selector;
  for (let at = out.indexOf(":where("); at >= 0; at = out.indexOf(":where(")) {
    let to = at + 7;
    for (let depth = 1; to < out.length && depth > 0; to += 1) depth += out[to] === "(" ? 1 : out[to] === ")" ? -1 : 0;
    out = out.slice(0, at) + out.slice(to);
  }
  return out;
}

/** Whether a selector means bare buttons or links, and wins over a single class. */
function beatsAClassOnATag(selector: string): boolean {
  const last = splitOutside(selector.trim(), /[\s>+~]/).at(-1)!;
  const tag = /^(?:(?:button|a)(?![\w-])|:is\((?=[^)]*(?<![\w.#-])(?:button|a)(?![\w-])))/.test(last);
  if (!tag || /[.#]/.test(withoutWhere(last))) return false;
  return /[.#[]|(?<!:):(?!:|is\()/.test(withoutWhere(selector));
}

/** How far after a property name we look for its value before giving up. */
const VALUE_LOOKAHEAD = 240;

function readValueAfter(content: string, start: number): { value: string; length: number } {
  let i = start;
  while (i < content.length && (content[i] === " " || content[i] === "\t")) i += 1;
  let quote = "";
  if (content[i] === '"' || content[i] === "'" || content[i] === "`") {
    quote = content[i] as string;
    i += 1;
  }
  const valueStart = i;
  let depth = 0;
  const limit = Math.min(content.length, start + VALUE_LOOKAHEAD);
  while (i < limit) {
    const c = content[i] as string;
    if (quote) {
      if (c === quote) break;
      if (c === "\n" && quote !== "`") break;
      i += 1;
      continue;
    }
    if (c === "(") depth += 1;
    else if (c === ")") {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && (c === ";" || c === "\n" || c === "}" || c === ",")) break;
    i += 1;
  }
  return { value: content.slice(valueStart, i).trim(), length: i - start };
}

/** Lint one file for raw color literals, status backgrounds and non-modal shadows. */
export function lintTokensFile(file: ScannedFile, config: ResolvedLintConfig): LintViolation[] {
  const content = file.content;
  const map = new LineMap(content);
  const masked = maskBlockComments(content);
  const out: LintViolation[] = [];

  // ---- 1. Raw color literals (outside token files and .icon assets) ----
  if (COLOR_EXTENSIONS.has(file.ext) && !file.isTokenFile && !file.isColorExempt) {
    const hexRe = new RegExp(HEX_RE.source, HEX_RE.flags);
    let m: RegExpExecArray | null;
    while ((m = hexRe.exec(masked)) !== null) {
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "tokens",
          "raw-hex-color",
          m.index,
          m[0].length,
          `Raw hex color literal "${m[0]}" must use a --color-* token instead.`,
        ),
      );
    }
    const funcRe = new RegExp(FUNC_COLOR_RE.source, FUNC_COLOR_RE.flags);
    while ((m = funcRe.exec(masked)) !== null) {
      const name = (m[0].match(/^[a-z]+/i)?.[0] ?? "color").toLowerCase();
      out.push(
        makeViolation(
          map,
          content,
          file.path,
          "tokens",
          "raw-color-function",
          m.index,
          m[0].length,
          `Raw ${name}() color literal must use a --color-* token instead.`,
        ),
      );
    }
  }

  if (!STYLE_EXTENSIONS.has(file.ext)) return out;

  // ---- 2. Status tokens must never be background fills ----
  const bgRe = new RegExp(BACKGROUND_PROP_RE.source, BACKGROUND_PROP_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = bgRe.exec(masked)) !== null) {
    const prop = m[0];
    const valueStart = m.index + prop.length;
    const { value, length } = readValueAfter(masked, valueStart);
    if (!value || !STATUS_TOKEN_RE.test(value)) continue;
    out.push(
      makeViolation(
        map,
        content,
        file.path,
        "tokens",
        "status-token-background",
        m.index,
        m[0].length + length,
        `Status tokens are surgical only (6-8px dots, glyphs, inline error text) and must not be used as ${prop.split(/[:=]/)[0]?.trim()} fills.`,
      ),
    );
  }
  const twRe = new RegExp(TAILWIND_STATUS_BG_RE.source, TAILWIND_STATUS_BG_RE.flags);
  while ((m = twRe.exec(masked)) !== null) {
    out.push(
      makeViolation(
        map,
        content,
        file.path,
        "tokens",
        "status-token-background",
        m.index,
        m[0].length,
        "Status tokens must not be used as background utility fills.",
      ),
    );
  }

  // ---- 3. A color for every bare button or link in some place ----
  if (RULE_EXTENSIONS.has(file.ext) && !file.isColorExempt) {
    const lines = content.split("\n");
    for (const rule of masked.matchAll(RULE_RE)) {
      const selectors = rule[1]!;
      if (!SETS_COLOR.test(rule[2]!) || !splitOutside(selectors, /,/).some(beatsAClassOnATag)) continue;
      const at = rule.index + selectors.search(/\S/);
      if (allowed(lines, map.locate(at).line, "tag-color")) continue;
      const message = "This colors every button or link in there, the kit's own too: it is stronger than one class. Give yours a class, or put what stands around them in :where().";
      out.push(makeViolation(map, content, file.path, "tokens", "tag-color", at, selectors.trim().length, message));
    }
  }

  // ---- 4. box-shadow must be var(--shadow-modal) or none ----
  const shadowRe = new RegExp(BOX_SHADOW_PROP_RE.source, BOX_SHADOW_PROP_RE.flags);
  while ((m = shadowRe.exec(masked)) !== null) {
    const { value, length } = readValueAfter(masked, m.index + m[0].length);
    if (value === "") continue;
    // Only the modal shadow token (or none) is permitted; token definitions live in
    // tokens.css, which is skipped as a token file.
    const normalized = value.replace(/\s+/g, " ").trim();
    if (ALLOWED_BOX_SHADOW.test(normalized)) continue;
    // A CSS custom-property declaration that defines the shadow token itself is a definition.
    if (/^--shadow-modal\b/.test(normalized)) continue;
    const propName = m[0].split(/[:=]/)[0]?.trim() ?? "box-shadow";
    out.push(
      makeViolation(
        map,
        content,
        file.path,
        "tokens",
        "box-shadow-not-modal",
        m.index,
        m[0].length + length,
        `${propName} must be var(--shadow-modal) or none (found "${normalized}").`,
      ),
    );
  }

  return out;
}

/** Run the tokens rule across every scanned file. */
export function runTokensRule(files: readonly ScannedFile[], config: ResolvedLintConfig): LintViolation[] {
  const out: LintViolation[] = [];
  for (const file of files) {
    if (file.isTokenFile) continue;
    out.push(...lintTokensFile(file, config));
  }
  return out;
}
