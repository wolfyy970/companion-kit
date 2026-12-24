import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy01Icon, Tick01Icon } from "@hugeicons/core-free-icons";
import { copyText } from "./copyText.js";
import { Icon } from "./Icon.js";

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
  "aria-describedby"?: string;
}

/** Text that couldn't be fetched, with the words of whoever was asked for it. */
class NotFetched extends Error {}

/**
 * A box to copy from: its button at the top right copies, and so does a click
 * anywhere on it. Text that is given as a function is not in the page before it is
 * copied, and only stays there when the clipboard can't be written to: then it is
 * shown, for somebody to select.
 */
export function CopyBox({ label, value, children, onCopy, busyLabel = "Fetching…", onBusy, disabled = false, "aria-describedby": describedBy }: CopyBoxProps) {
  const [state, setState] = useState<"" | "busy" | "copied">("");
  const [wrong, setWrong] = useState("");
  const [shown, setShown] = useState("");
  const underWay = useRef(false); // at once, where the state is only there after a render
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    // Somebody who marks a part of the text wants that part.
    if (disabled || underWay.current || window.getSelection()?.toString()) return;
    underWay.current = true;
    if (timer.current) clearTimeout(timer.current);
    setWrong("");
    setShown("");
    const fetched = typeof value === "function";
    setState(fetched ? "busy" : "");
    if (fetched) onBusy?.(true);
    const text = fetched
      ? value().catch((err: unknown) => {
          throw new NotFetched(err instanceof Error && err.message ? err.message : "It couldn't be fetched.");
        })
      : value;
    try {
      await copyText(text, onCopy);
      setState("copied");
      timer.current = setTimeout(() => setState(""), 2000);
    } catch {
      setState("");
      try {
        const got = await text;
        if (fetched) setShown(got);
        setWrong("It couldn't be copied. Select the text to copy it.");
      } catch (err) {
        setWrong((err as NotFetched).message);
      }
    } finally {
      underWay.current = false;
      if (fetched) onBusy?.(false);
    }
  };

  return (
    <div className="ck-copybox">
      {/* The button is the one way in for the keyboard and a screen reader. Its press goes up to the box like any other. */}
      <div className="ck-copybox__box" data-disabled={disabled || undefined} aria-busy={state === "busy" || undefined} onClick={() => void copy()}>
        <pre className="ck-copybox__text ck-mono">{shown || (children ?? (typeof value === "string" ? value : null))}</pre>
        <button type="button" className="ck-iconbtn ck-iconbtn--quiet ck-iconbtn--sm" aria-label={label} title={label} aria-describedby={describedBy} disabled={disabled}>
          {state === "busy" ? <span className="ck-spinner ck-spinner--sm" aria-hidden="true" /> : <Icon icon={state === "copied" ? Tick01Icon : Copy01Icon} size={14} />}
        </button>
      </div>
      <p className="ck-copybox__status" role="status">
        {state === "busy" ? busyLabel : state === "copied" ? "Copied" : ""}
      </p>
      {wrong ? (
        <p className="ck-field__error" role="alert">
          {wrong}
        </p>
      ) : null}
    </div>
  );
}
