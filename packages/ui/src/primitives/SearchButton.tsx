import type { ButtonHTMLAttributes } from "react";
import { Search01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "./Icon.js";
import { Kbd } from "./Kbd.js";

export interface SearchButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** What opens it from the keyboard, as `formatShortcut` writes it: "⌘K". */
  shortcut: string;
  /** Only the icon, where there is no room for more. */
  iconOnly?: boolean;
}

/** What opens a search. It looks like the kit's `Input`, because that is what a person looks for, and is a button. */
export function SearchButton({ shortcut, iconOnly = false, className, type = "button", ...rest }: SearchButtonProps) {
  return (
    <button
      type={type}
      className={[iconOnly ? "ck-iconbtn ck-iconbtn--quiet" : "ck-input ck-searchbtn", className].filter(Boolean).join(" ")}
      {...(iconOnly ? { "aria-label": "Search", title: `Search (${shortcut})` } : {})}
      {...rest}
    >
      <Icon icon={Search01Icon} />
      {iconOnly ? null : (
        <>
          <span className="ck-searchbtn__label">Search</span>
          <Kbd>{shortcut}</Kbd>
        </>
      )}
    </button>
  );
}
