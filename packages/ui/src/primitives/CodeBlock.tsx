import { useState, type ReactNode } from "react";
import { CopyButton } from "./CopyButton.js";
import { NOT_COPIED } from "./copyText.js";

export interface CodeBlockProps {
  /** The exact code text. Also the value the copy button writes. */
  code: string;
  /** Optional caption shown above the code (a filename, a label). */
  title?: ReactNode;
  /** Optional language hint, e.g. "bash" or "json". Shown beside the title. */
  language?: string;
  /** Hide the copy button. */
  hideCopy?: boolean;
  /** Copy button label. */
  copyLabel?: string;
  /** Max height in px before the block scrolls. */
  maxHeight?: number;
  className?: string;
}

/**
 * A monospace code block with an optional title, language hint and a copy button.
 * Copy goes through CopyButton, so hosts can supply their own clipboard write.
 */
export function CodeBlock({
  code,
  title,
  language,
  hideCopy = false,
  copyLabel = "Copy",
  maxHeight,
  className,
}: CodeBlockProps) {
  const [failed, setFailed] = useState(false);
  const trimmed = code.endsWith("\n") ? code.slice(0, -1) : code;

  return (
    <figure className={["ck-code", className].filter(Boolean).join(" ")} data-has-header={title || language || !hideCopy || undefined}>
      {title || language || !hideCopy ? (
        <figcaption className="ck-code__head">
          <span className="ck-code__head-text">
            {title ? <span className="ck-code__title">{title}</span> : null}
            {language ? <span className="ck-code__lang ck-mono">{language}</span> : null}
          </span>
          {hideCopy ? null : (
            <CopyButton
              value={code}
              label={copyLabel}
              variant="quiet"
              size="sm"
              className="ck-code__copy"
              onError={() => setFailed(true)}
              onCopied={() => setFailed(false)}
            />
          )}
        </figcaption>
      ) : null}
      <pre className="ck-code__pre" style={maxHeight ? { maxHeight } : undefined} tabIndex={0}>
        <code className="ck-code__code ck-mono">{trimmed}</code>
      </pre>
      {failed ? (
        <p className="ck-code__hint" role="status">
          {NOT_COPIED}
        </p>
      ) : null}
    </figure>
  );
}
