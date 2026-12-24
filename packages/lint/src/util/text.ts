/** Text and location helpers: comment masking, line/column lookup and safe snippet rendering. */
import type { LintViolation } from "../types.js";

/** A single resolved location for a regex match inside a file. */
export interface MatchLocation {
  /** 1-based line number. */
  line: number;
  /** 1-based column number. */
  column: number;
}

/** Precomputed line offsets to make offset -> line/column lookup O(log n). */
export class LineMap {
  private readonly starts: number[] = [0];

  constructor(content: string) {
    const re = /\n/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      this.starts.push(m.index + 1);
    }
  }

  locate(offset: number): MatchLocation {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.starts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - (this.starts[lo] ?? 0) + 1 };
  }
}

/** Return the 1-based line number for an offset. */
export function lineNumberAt(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Replace the body of every block comment (`/* ... *\/`) with spaces, preserving
 * length and newlines so offsets stay valid. Deliberately leaves line comments
 * (`// ...`) alone: `//` is also used in URL literals such as `https://host`.
 */
export function maskBlockComments(content: string): string {
  let out = "";
  let i = 0;
  while (i < content.length) {
    const start = content.indexOf("/*", i);
    if (start === -1) {
      out += content.slice(i);
      break;
    }
    out += content.slice(i, start);
    const close = content.indexOf("*/", start + 2);
    const end = close === -1 ? content.length : close + 2;
    for (let k = start; k < end; k += 1) {
      out += content.charCodeAt(k) === 10 ? "\n" : " ";
    }
    i = end;
  }
  return out;
}

/** Produce a single-line snippet around `offset`, trimmed and truncated. */
export function snippetAt(content: string, offset: number, length = 0, max = 120): string {
  let lineStart = content.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  if (offset === 0) lineStart = 0;
  let lineEnd = content.indexOf("\n", offset + length);
  if (lineEnd === -1) lineEnd = content.length;
  const line = content.slice(lineStart, lineEnd).replace(/\r$/, "");
  const trimmed = line.trim();
  if (trimmed.length <= max) return trimmed;
  const colInLine = Math.max(0, offset - lineStart);
  const start = Math.max(0, colInLine - Math.floor(max / 2));
  const slice = line.slice(start, start + max);
  return (start > 0 ? "..." : "") + slice + (start + max < line.length ? "..." : "");
}

/** Build a violation, filling in line/column from a LineMap. */
export function makeViolation(
  map: LineMap,
  content: string,
  file: string,
  rule: LintViolation["rule"],
  code: string,
  offset: number,
  length: number,
  message: string,
): LintViolation {
  const loc = map.locate(offset);
  return {
    rule,
    code,
    file,
    line: loc.line,
    column: loc.column,
    message,
    snippet: snippetAt(content, offset, length),
  };
}

/** Escape a literal string for use inside a RegExp. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build a whole-word matcher for a token. Unicode-aware enough for hyphenated words
 * and identifiers: a match is rejected when an adjacent character is a letter, digit,
 * underscore or hyphen (so `cookie` never matches `cookietray`, and `garden` never
 * matches `garden-wall`).
 */
export function wholeWordRegExp(token: string, flags = "gi"): RegExp {
  // The `u` flag is required for \p{...} escapes to be interpreted inside character classes.
  const withUnicode = flags.includes("u") ? flags : flags + "u";
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegExp(token)}(?![\\p{L}\\p{N}_-])`, withUnicode);
}

/** Sort violations deterministically: file, line, column, rule, code. */
export function compareViolations(a: LintViolation, b: LintViolation): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.column !== b.column) return a.column - b.column;
  if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
}

/** True when the line, or the comment that ends just above it, allows this and says why. */
export function allowed(lines: readonly string[], line: number, code: string): boolean {
  const says = new RegExp(`companion-lint-allow ${code}:[ \\t]*[^\\s*/].*[^\\s*/]`);
  if (says.test(lines[line - 1] ?? "")) return true;
  for (let i = line - 2; i >= 0 && /^\s*(?:\/\/|\/\*|\*)|\*\/\s*$/.test(lines[i]!); i -= 1) if (says.test(lines[i]!)) return true;
  return false;
}
