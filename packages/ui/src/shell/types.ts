/** Shared shell types. */
import type { ReactNode } from "react";

export interface ShellNavItem {
  id: string;
  label: string;
  /** 16px @hugeicons stroke 1.5 node. */
  icon: ReactNode;
  badgeCount?: number;
  badgeTone?: "neutral" | "warn" | "danger";
  /** Cmd+1..9. */
  shortcutIndex?: number;
  /** Optional link target. When set, the item renders as a real anchor so host routers can own navigation. */
  href?: string;
  /** Optional data-testid applied to the item anchor. */
  testId?: string;
}

export interface ShellNavGroup {
  id: string;
  /** Uppercase micro-heading in --color-faint. */
  heading?: string;
  /** Right-aligned tabular count. */
  count?: number;
  collapsible?: boolean;
  items: ShellNavItem[];
}

export interface AppShellBrand {
  name: string;
  mark: ReactNode;
  /** Optional quiet second line under the brand name. */
  subtitle?: string;
}

export type ConnectionState = "live" | "reconnecting" | "offline" | "unauthorized" | "unknown";

export interface AppShellConnection {
  state: ConnectionState;
  serverLabel: string;
  lastReadAt?: string;
  onOpenSettings: () => void;
}
