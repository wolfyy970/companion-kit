/**
 * Optional resident tray state and menu builder.
 * App-neutral: every label is derived from the injected app name and state.
 */

export type ConnectionState = "live" | "reconnecting" | "offline" | "unauthorized" | "unknown";

export interface TrayMenuItem {
  type: "normal" | "separator";
  label?: string;
  action?: string;
  enabled?: boolean;
  checked?: boolean;
}

export interface TrayState {
  connection: ConnectionState;
  serverLabel?: string;
  pendingCount?: number;
  trayEnabled?: boolean;
  updatesAvailable?: string | null;
  cachedAt?: string;
}

export function formatTrayAge(cachedAt: string | undefined, now: Date = new Date()): string | null {
  if (!cachedAt) return null;
  const ts = Date.parse(cachedAt);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((now.getTime() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatTrayTitle(appName: string, state: TrayState, now: Date = new Date()): string {
  if (state.connection === "live") {
    return state.pendingCount && state.pendingCount > 0
      ? `${appName}: ${state.pendingCount} pending`
      : `${appName}: Live`;
  }
  if (state.connection === "offline") {
    const age = formatTrayAge(state.cachedAt, now);
    return age ? `${appName}: Offline (${age})` : `${appName}: Offline`;
  }
  if (state.connection === "unauthorized") return `${appName}: Sign in required`;
  if (state.connection === "reconnecting") return `${appName}: Reconnecting`;
  return `${appName}: Connecting`;
}

export function buildTrayMenuItems(appName: string, state: TrayState): TrayMenuItem[] {
  const items: TrayMenuItem[] = [
    { type: "normal", label: "Open Now", action: "open-now", enabled: true },
    { type: "normal", label: formatTrayTitle(appName, state), action: "status", enabled: false },
    { type: "separator" },
    { type: "normal", label: "Refresh", action: "refresh", enabled: true },
  ];
  if (state.updatesAvailable) {
    items.push({ type: "normal", label: `Update available (${state.updatesAvailable})`, action: "open-updates", enabled: true });
  }
  items.push({ type: "normal", label: "Settings", action: "open-settings", enabled: true });
  items.push({ type: "separator" });
  items.push({ type: "normal", label: `Quit ${appName}`, action: "quit", enabled: true });
  return items;
}

export interface TrayElectrobunLike {
  setTitle(title: string): void;
  setMenu(items: TrayMenuItem[]): void;
}

/** Thin adapter over an injected Electrobun Tray-like object; no native import. */
export function createTrayController(
  appName: string,
  tray: TrayElectrobunLike | null,
  onAction: (action: string) => void,
): { update(state: TrayState): void; destroy(): void } {
  let current: TrayState = { connection: "unknown" };
  return {
    update(state: TrayState): void {
      current = state;
      if (!tray) return;
      tray.setTitle(formatTrayTitle(appName, current));
      tray.setMenu(buildTrayMenuItems(appName, current));
    },
    destroy(): void {
      onAction("destroy");
    },
  };
}
