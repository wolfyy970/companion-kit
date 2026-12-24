import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Icon, type IconSvgElement } from "./Icon.js";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger" | "inverted";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconSvgElement;
  iconRight?: IconSvgElement;
  pending?: boolean;
  children?: ReactNode;
}

/**
 * The one button. Every surface is token bound:
 * - primary: --color-accent-fill with --color-on-accent text
 * - secondary: --color-surface with a hairline border
 * - quiet: transparent until hovered (--color-well)
 * - inverted: --color-ink background with --color-on-ink text (confirm actions)
 * - danger: inverted as well; danger is never a background fill, only a 6px dot
 *   beside the label is not used here either: the label carries the words.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, iconRight, pending = false, disabled, className, children, type = "button", ...rest },
  ref,
) {
  const classes = ["ck-btn", `ck-btn--${variant}`, `ck-btn--${size}`, className].filter(Boolean).join(" ");
  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-pending={pending || undefined}
      {...rest}
    >
      {pending ? <span className="ck-spinner ck-spinner--sm" aria-hidden="true" /> : icon ? <Icon icon={icon} size={size === "sm" ? 14 : 16} /> : null}
      {children !== undefined && children !== null ? <span className="ck-btn__label">{children}</span> : null}
      {iconRight && !pending ? <Icon icon={iconRight} size={size === "sm" ? 14 : 16} /> : null}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible name; also the tooltip text. */
  label: string;
  icon: IconSvgElement;
  variant?: "quiet" | "secondary" | "inverted";
  size?: "sm" | "md";
  /** What it does is under way. It keeps the focus, so it is for the app not to do it twice. */
  pending?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = "quiet", size = "md", pending = false, className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={["ck-iconbtn", `ck-iconbtn--${variant}`, `ck-iconbtn--${size}`, className].filter(Boolean).join(" ")}
      aria-label={label}
      title={label}
      aria-busy={pending || undefined}
      {...rest}
    >
      {pending ? <span className="ck-spinner ck-spinner--sm" aria-hidden="true" /> : <Icon icon={icon} size={size === "sm" ? 14 : 16} />}
    </button>
  );
});
