import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Copy01Icon, Tick01Icon } from "@hugeicons/core-free-icons";
import { IconButton } from "./Button.js";
import { copyText, NOT_COPIED, useCopied } from "./copyText.js";

export interface CopyBoxProps {
  /** Accessible name of the copy button, such as "Copy the prompt". */
  label: string;
  /** What is copied. Text that has to be fetched first comes from a function. */
  value: string | (() => Promise<string>);
  /** What the box shows, when that is not the text itself. */
  children?: ReactNode;
  /** Host hook for the clipboard write; defaults to the browser's own. */
  onCopy?: (value: string) => void | Promise<void>;
  /** Said while the text is being fetched. */
  busyLabel?: string;
  /** Tells the page around it that the text is being fetched. */
  onBusy?: (busy: boolean) => void;
  disabled?: boolean;
}

/** Text that couldn't be fetched, with the words of whoever was asked for it. */
class NotFetched extends Error {}

/**
 * A box to copy from: its button at the top right copies, and so does a click
 * anywhere on it. Text that is given as a function is not in the page before it is
 * copied, and only stays there when the clipboard can't be written to: then it is
 * shown, for somebody to select. The box stays as large as it is all the while.
 */
export function CopyBox({ label, value, children, onCopy, busyLabel = "Fetching…", onBusy, disabled = false }: CopyBoxProps) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useCopied();
  const [wrong, setWrong] = useState("");
  const [shown, setShown] = useState("");
  const underWay = useRef(false); // at once, where the state is only there after a render
  const fetched = typeof value === "function";

  const copy = async (e: MouseEvent) => {
    if (disabled || underWay.current) return;
    // Somebody who marks a part of the text wants that part. The button always copies all of it.
    if (!(e.target as Element).closest("button") && window.getSelection()?.toString()) return;
    underWay.current = true;
    setWrong("");
    setShown("");
    setCopied(false);
    const working = (now: boolean) => {
      if (!fetched) return;
      setBusy(now);
      onBusy?.(now);
    };
    working(true);
    const text = fetched
      ? value().catch((err: unknown) => {
          throw new NotFetched(err instanceof Error && err.message ? err.message : "It couldn't be fetched.");
        })
      : value;
    try {
      await copyText(text, onCopy);
      setCopied(true);
    } catch {
      try {
        const got = await text;
        if (fetched) setShown(got);
        setWrong(NOT_COPIED);
      } catch (err) {
        setWrong((err as NotFetched).message);
      }
    } finally {
      underWay.current = false;
      working(false);
    }
  };

  return (
    <div className="ck-copybox">
      {/* The button is the one way in for the keyboard and a screen reader. Its press goes up to the box like any other. */}
      <div className="ck-copybox__box" data-disabled={disabled || undefined} data-copied={copied || undefined} onClick={(e) => void copy(e)}>
        <div className={["ck-copybox__text", shown ? "ck-mono" : ""].filter(Boolean).join(" ")}>{shown || (children ?? (fetched ? null : value))}</div>
        <IconButton variant="secondary" size="sm" label={label} icon={copied ? Tick01Icon : Copy01Icon} pending={busy} disabled={disabled} />
      </div>
      <span className="ck-visually-hidden" role="status">
        {busy ? busyLabel : copied ? "Copied" : ""}
      </span>
      {wrong ? (
        <p className="ck-field__error" role="alert">
          {wrong}
        </p>
      ) : null}
    </div>
  );
}
