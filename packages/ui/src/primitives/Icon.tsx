/**
 * One icon component, always 1.5px stroke Hugeicons. Lucide is never used.
 *
 * Kept in a single file so every component imports the same 16px default and
 * the same currentColor contract.
 */
import type { CSSProperties } from "react";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

export type { IconSvgElement };

export interface IconProps {
  icon: IconSvgElement;
  size?: number;
  strokeWidth?: number;
  className?: string;
  color?: string;
  style?: CSSProperties;
  title?: string;
}

export function Icon({ icon, size = 16, strokeWidth = 1.5, className, color = "currentColor", style, title }: IconProps) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={size}
      strokeWidth={strokeWidth}
      color={color}
      className={className ? `ck-icon ${className}` : "ck-icon"}
      style={style ? { flex: "none", ...style } : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      role={title ? "img" : undefined}
    />
  );
}
