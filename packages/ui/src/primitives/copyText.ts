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
