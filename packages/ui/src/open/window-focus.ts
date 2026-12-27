import { useEffect, useRef } from "react";

/**
 * Tells when the window gets the focus and when it loses it: to macOS's own question, or to System Settings. A window
 * that comes up under that question never had it, so that is told at once. Pointer and key input also recover focus
 * when a web view misses `window.focus` on return.
 */
export function useWindowFocus(tell: ((has: boolean) => void) | undefined): void {
  const latest = useRef(tell);
  useEffect(() => void (latest.current = tell));
  useEffect(() => {
    let has = document.hasFocus();
    const set = (next: boolean) => {
      if (next === has) return;
      has = next;
      latest.current?.(next);
    };
    const got = () => set(true);
    const lost = () => set(false);
    if (!has) latest.current?.(false);
    window.addEventListener("focus", got);
    window.addEventListener("blur", lost);
    window.addEventListener("pointerdown", got, true);
    window.addEventListener("keydown", got, true);
    return () => {
      window.removeEventListener("focus", got);
      window.removeEventListener("blur", lost);
      window.removeEventListener("pointerdown", got, true);
      window.removeEventListener("keydown", got, true);
    };
  }, []);
}
