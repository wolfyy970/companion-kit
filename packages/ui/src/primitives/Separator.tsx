import type { HTMLAttributes } from "react";

export interface SeparatorProps extends HTMLAttributes<HTMLHRElement> {
  orientation?: "horizontal" | "vertical";
}

/** A 1px hairline divider. Decorative by default; pass a `label` to expose it as a separator. */
export function Separator({ orientation = "horizontal", className, ...rest }: SeparatorProps) {
  return (
    <hr
      className={["ck-separator", `ck-separator--${orientation}`, className].filter(Boolean).join(" ")}
      data-orientation={orientation}
      {...rest}
    />
  );
}
