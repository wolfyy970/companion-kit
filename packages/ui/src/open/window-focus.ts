import { useEffect, useRef } from "react";

/**
 * Tells when the window gets the focus and when it loses it: to macOS's own question, or to System Settings. A window
 * that comes up under that question never had it, so that is told at once.
 */
export function useWindowFocus(tell: ((has: boolean) => void) | undefined): void {
  const latest = useRef(tell);
  useEffect(() => void (latest.current = tell));
  useEffect(() => {
    const got = () => latest.current?.(true);
    const lost = () => latest.current?.(false);
    if (!document.hasFocus()) lost();
    window.addEventListener("focus", got);
    window.addEventListener("blur", lost);
    return () => {
      window.removeEventListener("focus", got);
      window.removeEventListener("blur", lost);
    };
  }, []);
}
