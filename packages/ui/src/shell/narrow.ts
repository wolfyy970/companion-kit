import { createContext, useLayoutEffect, useState, type RefObject } from "react";

/** The width of the shell itself, not of the window, at which the sidebar becomes a drawer. */
const NARROW_PX = 680;

/** Whether the shell around a page is narrow, for what the kit draws in the page. False outside a shell. */
export const NarrowContext = createContext(false);

export function useNarrow(ref: RefObject<HTMLElement | null>): boolean {
  // The first render is the wide one everywhere, so that the server and the browser agree.
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth <= NARROW_PX);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}
