import type { HTMLAttributes, ReactNode } from "react";

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  /** A single shortcut such as "Cmd+K". When `keys` is given this is ignored. */
  children?: ReactNode;
  /** Split a shortcut into separate keycaps: ["Cmd", "K"]. */
  keys?: string[];
}

/**
 * A compact keyboard shortcut keycap chip. Accepts either a single string
 * ("Cmd+K") or a `keys` array to draw each key as its own cap.
 */
export function Kbd({ keys, className, children, ...rest }: KbdProps) {
  if (keys && keys.length > 0) {
    return (
      <span className={["ck-kbd-group", className].filter(Boolean).join(" ")} {...rest}>
        {keys.map((k, i) => (
          <kbd key={`${k}-${i}`} className="ck-kbd">
            {k}
          </kbd>
        ))}
      </span>
    );
  }
  return (
    <kbd className={["ck-kbd", className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </kbd>
  );
}
