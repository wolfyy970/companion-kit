import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Writes text to the clipboard, through the host where it has a way of its own.
 *
 * Text that is still being fetched is handed to the browser as a promise: Safari
 * only lets a page write while it handles the press, and not once an answer is in.
 */
export async function copyText(text: string | Promise<string>, onCopy?: (text: string) => void | Promise<void>): Promise<void> {
  if (onCopy) return onCopy(await text);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (typeof text !== "string" && typeof ClipboardItem !== "undefined" && typeof clipboard?.write === "function") {
    return clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
  }
  if (typeof clipboard?.writeText !== "function") throw new Error("Clipboard is unavailable in this environment");
  return clipboard.writeText(await text);
}

/** Whether something was copied just now: for two seconds after it is set. */
export function useCopied(): [copied: boolean, set: (copied: boolean) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
  };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop();
    };
  }, []);
  const set = useCallback((next: boolean) => {
    // A key can finish copying after the owner has already left the page.
    if (!mounted.current) return;
    stop();
    setCopied(next);
    if (next) timer.current = setTimeout(() => setCopied(false), 2000);
  }, []);
  return [copied, set];
}

/** What is said when the clipboard doesn't take it. */
export const NOT_COPIED = "It couldn't be copied. Select the text to copy it.";
