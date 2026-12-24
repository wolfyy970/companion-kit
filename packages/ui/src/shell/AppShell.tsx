import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Menu01Icon,
  RefreshIcon,
  Search01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import type { AppShellBrand, AppShellConnection, ConnectionState, ShellNavGroup } from "./types.js";
import { Icon } from "../primitives/Icon.js";
import { IconButton, Button } from "../primitives/Button.js";
import { dispatchShortcut, isEditableTarget } from "../command/shortcuts.js";

export type { AppShellConnection, AppShellBrand, ConnectionState, ShellNavGroup, ShellNavItem } from "./types.js";

export interface AppShellProps {
  brand: AppShellBrand;
  groups: ShellNavGroup[];
  activeId: string;
  onSelect: (id: string) => void;
  connection: AppShellConnection;
  /** Adds a 40px macOS hiddenInset drag region at the top. */
  desktopChrome?: boolean;
  /** Default true. Cmd+\ toggles the rail between 220px and 56px. */
  collapsibleRail?: boolean;
  /**
   * Force the mobile top bar + drawer layout regardless of the real viewport.
   * Used by PreviewHarness when the phone (375px) viewport is selected so the
   * shell inside the preview frame behaves like it would on a phone.
   */
  forceMobile?: boolean;
  /** Cmd+R trigger in the top strip. */
  onRefresh?: () => void;
  /** Cmd+K trigger. */
  onOpenCommandPalette?: () => void;
  /** ConnectionBanner / switch offer strip. */
  banner?: ReactNode;
  /** Optional quick-action slot rendered at the top of the rail (e.g. a primary CTA). */
  railActions?: ReactNode;
  /** Optional extra content rendered in the rail footer below the connection row. */
  footerExtra?: ReactNode;
  /** Optional 380px right-hand InspectorDrawer. */
  inspector?: ReactNode;
  inspectorOpen?: boolean;
  onCloseInspector?: () => void;
  children: ReactNode;
}

const STATE_LABEL: Record<ConnectionState, string> = {
  live: "Live",
  reconnecting: "Reconnecting",
  offline: "Offline",
  unauthorized: "Sign in needed",
  unknown: "Status unknown",
};

/** The dot tone for a connection state. Only `live` may be green. */
const STATE_TONE: Record<ConnectionState, "ok" | "warn" | "danger" | "neutral"> = {
  live: "ok",
  reconnecting: "warn",
  offline: "danger",
  unauthorized: "danger",
  unknown: "neutral",
};

const MOBILE_QUERY = "(max-width: 680px)";

/**
 * Viewport-driven mobile flag. The initial render is deterministic (false on the
 * server and during hydration) so SSR markup matches the first client pass; the
 * real matchMedia value is read and subscribed to inside an effect only.
 */
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setMobile(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  return mobile;
}

/**
 * The Companion Kit app shell: a 220px collapsible rail, a 40px optional
 * desktop drag strip, an optional 380px inspector, a sticky connection footer,
 * and a mobile top bar with a slide-over drawer at 680px and below.
 */
export function AppShell({
  brand,
  groups,
  activeId,
  onSelect,
  connection,
  desktopChrome = false,
  collapsibleRail = true,
  forceMobile,
  onRefresh,
  onOpenCommandPalette,
  banner,
  railActions,
  footerExtra,
  inspector,
  inspectorOpen = false,
  onCloseInspector,
  children,
}: AppShellProps) {
  const viewportIsMobile = useIsMobile();
  const isMobile = forceMobile ?? viewportIsMobile;
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const drawerRef = useRef<HTMLDivElement>(null);

  const collapsed = collapsibleRail && railCollapsed && !isMobile;

  const select = useCallback(
    (id: string) => {
      onSelect(id);
      setDrawerOpen(false);
    },
    [onSelect],
  );

  const toggleRail = useCallback(() => {
    if (!collapsibleRail) return;
    if (isMobile) setDrawerOpen((v) => !v);
    else setRailCollapsed((v) => !v);
  }, [collapsibleRail, isMobile]);

  const shortcutItems = useMemo(
    () => groups.flatMap((g) => g.items).filter((it) => typeof it.shortcutIndex === "number" && it.shortcutIndex >= 1 && it.shortcutIndex <= 9),
    [groups],
  );

  // Global shortcuts: Cmd+\, Cmd+1..9, Cmd+R, Cmd+K. A matching handler consumes the browser default.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const editable = isEditableTarget(e.target);
      const handlers: Record<string, (() => void) | undefined> = {
        toggleRail,
        refresh: onRefresh,
        commandPalette: onOpenCommandPalette,
        settings: connection.onOpenSettings,
      };
      for (const item of shortcutItems) handlers[`nav${item.shortcutIndex}`] = () => select(item.id);
      const def = dispatchShortcut(e, handlers, { editable });
      if (def && def.preventDefault) e.preventDefault();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [connection.onOpenSettings, onOpenCommandPalette, onRefresh, select, shortcutItems, toggleRail]);

  // Esc closes the mobile drawer first, then the inspector.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (drawerOpen) {
        setDrawerOpen(false);
        return;
      }
      if (inspectorOpen && onCloseInspector) onCloseInspector();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [drawerOpen, inspectorOpen, onCloseInspector]);

  // Lock body scroll while the mobile drawer is open; restore on close.
  useEffect(() => {
    if (!drawerOpen || typeof document === "undefined") return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [drawerOpen]);

  // Move focus into the drawer when it opens.
  useEffect(() => {
    if (drawerOpen) drawerRef.current?.querySelector<HTMLElement>("a,button")?.focus();
  }, [drawerOpen]);

  const toggleGroup = (id: string) => setCollapsedGroups((prev) => ({ ...prev, [id]: !prev[id] }));

  const nav = (
    <nav className="ck-rail__nav" aria-label="Primary">
      {groups.map((group) => {
        const groupCollapsed = collapsedGroups[group.id] === true && group.collapsible !== false;
        const headingId = `ck-group-${group.id}`;
        return (
          <section key={group.id} className="ck-rail__group" data-group={group.id}>
            {group.heading ? (
              <div className="ck-rail__group-head">
                {group.collapsible === false ? (
                  <span className="ck-rail__heading" id={headingId}>
                    {group.heading}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="ck-rail__heading ck-rail__heading--button"
                    aria-expanded={!groupCollapsed}
                    aria-controls={`${headingId}-items`}
                    onClick={() => toggleGroup(group.id)}
                    title={groupCollapsed ? `Expand ${group.heading}` : `Collapse ${group.heading}`}
                  >
                    <Icon icon={groupCollapsed ? ArrowRight01Icon : ArrowDown01Icon} size={12} />
                    <span>{group.heading}</span>
                  </button>
                )}
                {typeof group.count === "number" ? <span className="ck-rail__count ck-num">{group.count}</span> : null}
              </div>
            ) : null}
            {!groupCollapsed ? (
              <ul id={`${headingId}-items`} className="ck-rail__items">
                {group.items.map((item) => {
                  const active = item.id === activeId;
                  return (
                    <li key={item.id}>
                      <a
                        href={item.href ?? `#${item.id}`}
                        className="ck-rail__item"
                        data-active={active || undefined}
                        data-testid={item.testId}
                        aria-current={active ? "page" : undefined}
                        title={collapsed ? item.label : undefined}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                          // A plain hash target is owned by the shell; a real href is owned by the host router.
                          if (item.href === undefined || item.href.startsWith("#")) e.preventDefault();
                          select(item.id);
                        }}
                      >
                        {active ? <span className="ck-rail__marker" aria-hidden="true" /> : null}
                        <span className="ck-rail__icon" aria-hidden="true">
                          {item.icon}
                        </span>
                        <span className="ck-rail__label">{item.label}</span>
                        {typeof item.badgeCount === "number" && item.badgeCount > 0 ? (
                          <span className="ck-rail__badge ck-num" data-tone={item.badgeTone ?? "neutral"}>
                            {item.badgeCount > 999 ? "999+" : item.badgeCount}
                          </span>
                        ) : null}
                        {item.shortcutIndex ? <span className="ck-rail__shortcut ck-kbd">{item.shortcutIndex}</span> : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        );
      })}
    </nav>
  );

  const footer = (
    <div className="ck-rail__footer">
      <button
        type="button"
        className="ck-rail__connection"
        data-state={connection.state}
        onClick={connection.onOpenSettings}
        title={connection.lastReadAt ? `Last read at ${connection.lastReadAt}` : "Open Settings"}
      >
        <span className="ck-dot" data-tone={STATE_TONE[connection.state]} aria-hidden="true" />
        <span className="ck-rail__connection-text">
          <span className="ck-rail__connection-state">{STATE_LABEL[connection.state]}</span>
          <span className="ck-rail__connection-server">{connection.serverLabel}</span>
        </span>
      </button>
      <button
        type="button"
        className="ck-rail__settings"
        data-active={activeId === "settings" || undefined}
        aria-current={activeId === "settings" ? "page" : undefined}
        onClick={connection.onOpenSettings}
      >
        <Icon icon={Settings01Icon} size={16} />
        <span className="ck-rail__label">Settings</span>
        <kbd className="ck-kbd ck-rail__shortcut">Cmd+,</kbd>
      </button>
    </div>
  );

  const rail = (
    <aside id="ck-rail" className="ck-rail" data-collapsed={collapsed || undefined} aria-label="Navigation">
      <div className="ck-rail__brand">
        <span className="ck-rail__mark" aria-hidden="true">
          {brand.mark}
        </span>
        <span className="ck-rail__brand-text">
          <span className="ck-rail__brand-name">{brand.name}</span>
          {brand.subtitle && !collapsed ? <span className="ck-rail__brand-subtitle">{brand.subtitle}</span> : null}
        </span>
        {isMobile ? (
          <IconButton label="Close navigation" icon={Cancel01Icon} size="sm" onClick={() => setDrawerOpen(false)} />
        ) : collapsibleRail ? (
          <IconButton
            label={collapsed ? "Expand rail" : "Collapse rail"}
            icon={ArrowLeft01Icon}
            size="sm"
            className="ck-rail__collapse"
            onClick={() => setRailCollapsed((v) => !v)}
          />
        ) : null}
      </div>
      {railActions ? <div className="ck-rail__actions">{railActions}</div> : null}
      <div className="ck-rail__scroll">{nav}</div>
      {footer}
      {footerExtra ? <div className="ck-rail__footer-extra">{footerExtra}</div> : null}
    </aside>
  );

  const hasTopStrip = !isMobile && Boolean(onOpenCommandPalette || onRefresh);
  const showInspector = inspectorOpen && Boolean(inspector);

  return (
    <div
      className="ck-shell"
      data-collapsed={collapsed || undefined}
      data-mobile={isMobile || undefined}
      data-desktop-chrome={desktopChrome || undefined}
      data-inspector-open={showInspector || undefined}
    >
      {desktopChrome ? (
        <header className="ck-titlebar" aria-label="Window chrome">
          <div className="ck-titlebar__drag electrobun-webkit-app-region-drag" data-electrobun-drag="" />
        </header>
      ) : null}
      {isMobile ? (
        <header className="ck-topbar">
          <IconButton
            label="Open navigation"
            icon={Menu01Icon}
            onClick={() => setDrawerOpen(true)}
            aria-expanded={drawerOpen}
            aria-controls="ck-drawer"
          />
          <span className="ck-topbar__brand">
            <span className="ck-rail__mark" aria-hidden="true">
              {brand.mark}
            </span>
            {brand.name}
          </span>
          <span className="ck-topbar__spacer" />
          {onOpenCommandPalette ? <IconButton label="Search commands" icon={Search01Icon} onClick={onOpenCommandPalette} /> : null}
          {onRefresh ? <IconButton label="Refresh" icon={RefreshIcon} onClick={onRefresh} /> : null}
        </header>
      ) : null}
      {isMobile ? (
        drawerOpen ? (
          <>
            <div className="ck-drawer-backdrop" onClick={() => setDrawerOpen(false)} />
            <div className="ck-drawer" id="ck-drawer" ref={drawerRef} role="dialog" aria-modal="true" aria-label="Navigation">
              {rail}
            </div>
          </>
        ) : null
      ) : (
        rail
      )}
      <div className="ck-shell__main">
        {hasTopStrip ? (
          <div className="ck-topstrip">
            <span className="ck-topstrip__spacer" />
            {onOpenCommandPalette ? (
              <Button variant="quiet" size="sm" icon={Search01Icon} onClick={onOpenCommandPalette} className="ck-topstrip__search">
                <span>Search</span>
                <kbd className="ck-kbd">Cmd+K</kbd>
              </Button>
            ) : null}
            {onRefresh ? <IconButton label="Refresh" icon={RefreshIcon} size="sm" onClick={onRefresh} /> : null}
          </div>
        ) : null}
        {banner ? <div className="ck-shell__banner">{banner}</div> : null}
        <div className="ck-shell__body">
          <main className="ck-shell__content">{children}</main>
          {showInspector ? inspector : null}
        </div>
      </div>
    </div>
  );
}
