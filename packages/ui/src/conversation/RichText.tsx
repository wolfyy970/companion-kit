import type { ReactNode } from "react";

/**
 * Message text is plain text and is rendered as text, never as HTML. This
 * turns a block of plain text into React nodes:
 * - line breaks are kept (\n -> <br/>),
 * - `code` spans become <code>,
 * - http(s) URLs become links (only http and https, never javascript: etc).
 * Nothing else is interpreted; every other character stays literal text.
 */

type Token = { kind: "text" | "code" | "link"; text: string };

const TOKEN_RE = /(`[^`\n]+`)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"`])/g;

export function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(input))) {
    if (m.index > last) out.push({ kind: "text", text: input.slice(last, m.index) });
    if (m[1]) out.push({ kind: "code", text: m[1].slice(1, -1) });
    else if (m[2]) out.push({ kind: "link", text: m[2] });
    last = m.index + m[0].length;
  }
  if (last < input.length) out.push({ kind: "text", text: input.slice(last) });
  return out;
}

/** Turn literal text with \n line breaks into nodes, keeping every character. */
export function withBreaks(text: string, keyPrefix: string): ReactNode[] {
  const lines = text.split("\n");
  const nodes: ReactNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) nodes.push(<br key={`${keyPrefix}-br-${i}`} />);
    if (line.length > 0) nodes.push(line);
  });
  return nodes;
}

/** One block of plain message text as React nodes. */
export function RichText(props: { text: string; keyPrefix?: string }): ReactNode {
  const prefix = props.keyPrefix ?? "t";
  const tokens = tokenize(props.text);
  const nodes: ReactNode[] = [];
  tokens.forEach((tok, i) => {
    const key = `${prefix}-${i}`;
    if (tok.kind === "code") {
      nodes.push(<code key={key}>{tok.text}</code>);
    } else if (tok.kind === "link") {
      nodes.push(
        <a key={key} className="conv-link" href={tok.text} target="_blank" rel="noopener noreferrer">
          {tok.text}
        </a>,
      );
    } else {
      nodes.push(...withBreaks(tok.text, key));
    }
  });
  return <>{nodes}</>;
}
