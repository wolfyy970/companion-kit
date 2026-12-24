import type { HTMLAttributes, ReactNode } from "react";
import { Icon, type IconSvgElement } from "./Icon.js";

export type BadgeTone = "neutral" | "accent" | "info" | "warn" | "danger" | "ok";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** Shows a 6px status dot in the tone color (the only status fill allowed). */
  dot?: boolean;
  icon?: IconSvgElement;
  children: ReactNode;
}

/**
 * A neutral pill by default (--color-well). Tone tints use --color-accent-wash
 * or a 6px dot; status colors are never used as pill backgrounds.
 */
export function Badge({ tone = "neutral", dot = false, icon, className, children, ...rest }: BadgeProps) {
  return (
    <span className={["ck-badge", `ck-badge--${tone}`, className].filter(Boolean).join(" ")} data-tone={tone} {...rest}>
      {dot ? <span className="ck-dot" data-tone={tone} aria-hidden="true" /> : icon ? <Icon icon={icon} size={12} /> : null}
      <span className="ck-badge__label">{children}</span>
    </span>
  );
}

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Elevation is never decorative; only "flat" (default) and "well". */
  tone?: "surface" | "well";
  padded?: boolean;
}

export function Card({ tone = "surface", padded = true, className, children, ...rest }: CardProps) {
  return (
    <div className={["ck-card", `ck-card--${tone}`, padded ? "ck-card--padded" : "", className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </div>
  );
}

export interface CardHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  /** Short card title. */
  title?: ReactNode;
  /** Optional supporting line under the title. */
  description?: ReactNode;
  /** Optional trailing slot (badge, button). */
  actions?: ReactNode;
}

/** Card header row: title and description on the left, an optional trailing slot on the right. */
export function CardHeader({ title, description, actions, className, children, ...rest }: CardHeaderProps) {
  return (
    <div className={["ck-card__header", className].filter(Boolean).join(" ")} {...rest}>
      <div className="ck-card__header-text">
        {title !== undefined && title !== null ? <div className="ck-card__title">{title}</div> : null}
        {description !== undefined && description !== null ? <div className="ck-card__desc">{description}</div> : null}
        {children}
      </div>
      {actions ? <div className="ck-card__header-actions">{actions}</div> : null}
    </div>
  );
}

export interface CardContentProps extends HTMLAttributes<HTMLDivElement> {}

/** Card body region: vertical stack of content with the standard card gap. */
export function CardContent({ className, children, ...rest }: CardContentProps) {
  return (
    <div className={["ck-card__content", className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </div>
  );
}

export function Spinner({ size = 16, label = "Loading" }: { size?: number; label?: string }) {
  return <span className="ck-spinner" style={{ width: size, height: size }} role="status" aria-label={label} />;
}

/** A 6-8px status dot. The dot is the only place status colors are filled. */
export function StatusDot({ tone = "neutral", label }: { tone?: "ok" | "warn" | "danger" | "neutral" | "accent"; label?: string }) {
  return <span className="ck-dot" data-tone={tone} aria-hidden={label ? undefined : true} aria-label={label} role={label ? "img" : undefined} />;
}
