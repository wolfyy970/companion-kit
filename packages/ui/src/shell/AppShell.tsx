import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import {
  Cancel01Icon,
  Key01Icon,
  Menu01Icon,
  RefreshIcon,
  Search01Icon,
  Settings01Icon,
  SidebarLeftIcon,
  WifiOff01Icon,
} from "@hugeicons/core-free-icons";
import { STATE_WORDS, type ConnectionState, type ShellBrand, type ShellConnection, type ShellPlace, type WaitingForOwner } from "./types.js";
import { AccessRequests, type AccessRequestsProps } from "../access/AccessScreens.js";
import { CommandPalette, type CommandItem } from "../command/CommandPalette.js";
import { detectPlatform, dispatchShortcut, formatShortcut, isEditableTarget } from "../command/shortcuts.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { Button, IconButton } from "../primitives/Button.js";
import { ConnectionBanner } from "../status/ConnectionBanner.js";
import { EmptyState } from "../status/States.js";
import { When } from "../time.js";

export interface AppShellProps<Id extends string> {
  brand: ShellBrand;
  places: ReadonlyArray<ShellPlace<NoInfer<Id>>>;
  /** The place that is open, "settings", or null when it is none of them. */
  activeId: Id | "settings" | null;
  onSelect: (id: Id | "settings") => void;
  connection: ShellConnection;
  /** Settings itself is always there. Only for an address of its own, or for something in it that waits. */
  settings?: { href?: string; waiting?: WaitingForOwner };
  /** Agents that ask to be let in (contract/access.md). They are shown above the page. */
  accessRequests?: Omit<AccessRequestsProps, "app">;
  /** What else can be found with Cmd+K. The places, Settings and Refresh are already in it. */
  commands?: ReadonlyArray<CommandItem>;
  searchPlaceholder?: string;
  /** Cmd+R. */
  onRefresh?: () => void;
  /** The shell is a Mac app's window without a title bar: it fills the window, and keeps clear of its buttons. */
  desktopChrome?: boolean;
  /** Optional 380px right-hand InspectorDrawer. */
  inspector?: ReactNode;
  inspectorOpen?: boolean;
  onCloseInspector?: () => void;
  children: ReactNode;
}

/** The width of the shell itself, not of the window, at which the sidebar becomes a drawer. */
const NARROW_PX = 680;

function useNarrow(ref: RefObject<HTMLElement | null>): boolean {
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

const waitingWords = (w: WaitingForOwner) => `${w.count} to ${w.todo}`;
const waitingNumber = (w: WaitingForOwner) => (w.count > 99 ? "99+" : String(w.count));

/** A plain press is the app's to answer. One with Cmd, Shift or another button is the browser's, by the address. */
const pressed = (act: () => void) => (e: MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  act();
};

/**
 * One row of the sidebar. A number that leads somewhere is a link of its own after the
 * row's, so the keyboard and a screen reader reach both, and each says where it goes.
 */
function Row({ place, active, collapsed, onSelect }: { place: ShellPlace; active: boolean; collapsed: boolean; onSelect: () => void }) {
  const waiting = place.waiting && place.waiting.count > 0 ? place.waiting : undefined;
  const words = waiting && waitingWords(waiting);
  const lead = collapsed ? undefined : waiting?.leadsTo;
  return (
    <div className="ck-rail__row">
      <a
        href={place.href ?? `#${place.id}`}
        className="ck-rail__item"
        data-active={active || undefined}
        data-testid={place.testId}
        aria-current={active ? "page" : undefined}
        title={collapsed ? [place.label, words].filter(Boolean).join(", ") : undefined}
        onClick={pressed(onSelect)}
      >
        <Icon icon={place.icon} />
        <span className="ck-rail__label">{place.label}</span>
        {waiting && !lead ? (
          <>
            <span className="ck-rail__waiting" data-urgent={waiting.urgent || undefined} title={words} aria-hidden="true">
              {waitingNumber(waiting)}
            </span>
            <span className="ck-visually-hidden">, {words}</span>
          </>
        ) : null}
      </a>
      {waiting && lead ? (
        <a
          href={lead.href ?? `#${place.id}`}
          className="ck-rail__waiting"
          data-urgent={waiting.urgent || undefined}
          title={words}
          aria-label={`${words}, ${place.label}`}
          onClick={pressed(lead.onSelect)}
        >
          {waitingNumber(waiting)}
        </a>
      ) : null}
    </div>
  );
}

const STATE_ICON: Record<Exclude<ConnectionState, "live">, IconSvgElement> = {
  reconnecting: RefreshIcon,
  offline: WifiOff01Icon,
  unauthorized: Key01Icon,
  unknown: RefreshIcon,
};

/** Where the app is connected: a dot and a name while all is well, and the state in words when it isn't. */
function Connection({ connection, onOpen }: { connection: ShellConnection; onOpen: () => void }) {
  const { state, serverLabel, readOnly, lastReadAt } = connection;
  const live = state === "live";
  return (
    <button type="button" className="ck-rail__connection" data-state={state} onClick={onOpen} title={`${STATE_WORDS[state]}${serverLabel ? `: ${serverLabel}` : ""}`}>
      {live ? <span className="ck-dot" data-tone="ok" aria-hidden="true" /> : <Icon icon={STATE_ICON[state]} size={14} />}
      <span className="ck-rail__connection-text">
        {live && serverLabel ? <span className="ck-visually-hidden">Connected to </span> : null}
        <span className="ck-rail__connection-state">{live ? (serverLabel ?? STATE_WORDS.live) : STATE_WORDS[state]}</span>
        {!live && serverLabel ? <span>{serverLabel}</span> : null}
        {!live && lastReadAt ? (
          <span>
            Last read <When iso={lastReadAt} />
          </span>
        ) : null}
        {readOnly ? <span>Read only</span> : null}
      </span>
    </button>
  );
}

/**
 * What is left once the server has refused the access key: the ways around the app, and
 * Settings, where that can be put right. Everything that was read with the key goes.
 */
function withoutWhatWasRead<Id extends string>(props: AppShellProps<Id>): AppShellProps<Id> {
  const { brand, places, activeId, connection, settings, children } = props;
  return {
    ...props,
    brand: { ...brand, open: undefined },
    places: places.map((p) => ({ ...p, waiting: undefined })),
    settings: { ...settings, waiting: undefined },
    accessRequests: undefined,
    commands: undefined,
    inspector: undefined,
    children:
      activeId === "settings" ? (
        children
      ) : (
        <EmptyState
          icon={Key01Icon}
          title="Hidden while the access key is refused"
          description={`What was read from ${connection.serverLabel ?? "the server"} comes back once it accepts a key.`}
        />
      ),
  };
}

/** Kept while an app puts up a new shell for each of its pages. */
let lastCollapsed = false;

/**
 * The frame of every app: the sidebar, the strip with Search and Refresh, what is wrong if
 * something is, and the page. It is drawn from facts alone. Offline, all of it stays, with
 * its age. When the access key is refused, the shell itself hides what was read.
 */
export function AppShell<Id extends string>(props: AppShellProps<Id>) {
  return <Frame {...(props.connection.state === "unauthorized" ? withoutWhatWasRead(props) : props)} />;
}

function Frame<Id extends string>({
  brand,
  places: given,
  activeId,
  onSelect,
  connection,
  settings,
  accessRequests,
  commands,
  searchPlaceholder,
  onRefresh,
  desktopChrome = false,
  inspector,
  inspectorOpen = false,
  onCloseInspector,
  children,
}: AppShellProps<Id>) {
  const shellRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const narrow = useNarrow(shellRef);
  const [railCollapsed, setRailCollapsed] = useState(lastCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [platform, setPlatform] = useState<"mac" | "other">("mac");
  useEffect(() => setPlatform(detectPlatform()), []);

  const collapsed = railCollapsed && !narrow;
  const drawer = drawerOpen && narrow;
  // The types refuse a place called "settings" where the app's ids are known. This is for where they aren't.
  const places = useMemo(() => given.filter((p) => (p.id as string) !== "settings"), [given]);

  const select = useCallback(
    (id: Id | "settings") => {
      setDrawerOpen(false);
      setSearching(false);
      onSelect(id);
    },
    [onSelect],
  );
  const openSettings = useCallback(() => select("settings"), [select]);

  const toggleRail = useCallback(() => {
    if (narrow) return setDrawerOpen((v) => !v);
    setRailCollapsed((v) => (lastCollapsed = !v));
  }, [narrow]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const handlers: Record<string, (() => void) | undefined> = {
        toggleRail,
        refresh: onRefresh,
        commandPalette: () => setSearching((v) => !v),
        settings: openSettings,
      };
      places.forEach((p, i) => (handlers[`nav${i + 1}`] = () => select(p.id)));
      const def = dispatchShortcut(e, handlers, { editable: isEditableTarget(e.target) });
      if (def?.preventDefault) e.preventDefault();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onRefresh, openSettings, places, select, toggleRail]);

  // Esc closes the drawer first, then the inspector.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (drawer) setDrawerOpen(false);
      else if (inspectorOpen) onCloseInspector?.();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [drawer, inspectorOpen, onCloseInspector]);

  // While the drawer is open the focus is in it and the page behind it stays put. Afterwards both are as before.
  useEffect(() => {
    if (!drawer) return;
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    drawerRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    return () => {
      document.body.style.overflow = overflow;
      menuRef.current?.focus();
    };
  }, [drawer]);

  const found = useMemo<CommandItem[]>(() => {
    const go = places.flatMap((p, i): CommandItem[] => {
      const waiting = p.waiting && p.waiting.count > 0 ? p.waiting : undefined;
      const place: CommandItem = {
        id: `place:${p.id}`,
        group: "Go to",
        label: p.label,
        icon: <Icon icon={p.icon} />,
        shortcut: i < 9 ? `Meta+${i + 1}` : undefined,
        detail: waiting && !waiting.leadsTo ? waitingWords(waiting) : undefined,
        onSelect: () => select(p.id),
      };
      if (!waiting?.leadsTo) return [place];
      return [place, { id: `waiting:${p.id}`, group: "Go to", label: waitingWords(waiting), detail: p.label, icon: <Icon icon={p.icon} />, onSelect: waiting.leadsTo.onSelect }];
    });
    return [
      ...go,
      { id: "place:settings", group: "Go to", label: "Settings", icon: <Icon icon={Settings01Icon} />, shortcut: "Meta+,", onSelect: openSettings },
      ...(commands ?? []),
      ...(onRefresh ? [{ id: "shell:refresh", group: "Window", label: "Refresh", icon: <Icon icon={RefreshIcon} />, shortcut: "Meta+R", onSelect: onRefresh }] : []),
      { id: "shell:sidebar", group: "Window", label: collapsed ? "Expand the sidebar" : "Collapse the sidebar", icon: <Icon icon={SidebarLeftIcon} />, shortcut: "Meta+\\", onSelect: toggleRail },
    ];
  }, [collapsed, commands, onRefresh, openSettings, places, select, toggleRail]);

  const rail = (
    <nav id="ck-rail" className="ck-rail" data-collapsed={collapsed || undefined} aria-label="Main">
      <div className="ck-rail__brand">
        <span className="ck-rail__mark" aria-hidden="true">
          {brand.mark}
        </span>
        <span className="ck-rail__brand-text">
          <span className="ck-rail__brand-name">{brand.name}</span>
          {brand.open ? <span className="ck-rail__brand-open">{brand.open}</span> : null}
        </span>
        {narrow ? <IconButton label="Close navigation" icon={Cancel01Icon} size="sm" onClick={() => setDrawerOpen(false)} /> : null}
      </div>
      <ul className="ck-rail__places">
        {places.map((p) => (
          <li key={p.id}>
            <Row place={p} active={p.id === activeId} collapsed={collapsed} onSelect={() => select(p.id)} />
          </li>
        ))}
      </ul>
      <div className="ck-rail__foot">
        <Connection connection={connection} onOpen={openSettings} />
        <Row place={{ id: "settings", label: "Settings", icon: Settings01Icon, ...settings }} active={activeId === "settings"} collapsed={collapsed} onSelect={openSettings} />
      </div>
    </nav>
  );

  // Without the foot's words on the screen they are said up here, unless the banner says them.
  const quiet = connection.state === "reconnecting" || connection.state === "unknown";
  const notice = quiet ? STATE_WORDS[connection.state] : connection.readOnly ? "Read only" : null;
  const status = notice && (narrow || collapsed) ? <span className="ck-shell__status">{notice}</span> : null;
  const showInspector = inspectorOpen && Boolean(inspector);

  return (
    <div
      ref={shellRef}
      className="ck-shell"
      data-collapsed={collapsed || undefined}
      data-narrow={narrow || undefined}
      data-desktop-chrome={desktopChrome || undefined}
      data-inspector-open={showInspector || undefined}
    >
      {desktopChrome ? (
        <div className="ck-titlebar">
          <div className="ck-titlebar__drag electrobun-webkit-app-region-drag" data-electrobun-drag="" />
        </div>
      ) : null}
      {narrow ? null : rail}
      {drawer ? (
        <>
          <div className="ck-drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <div className="ck-drawer" ref={drawerRef} role="dialog" aria-modal="true" aria-label="Navigation">
            {rail}
          </div>
        </>
      ) : null}
      <div className="ck-shell__main" inert={drawer}>
        {narrow ? (
          <header className="ck-topbar">
            <IconButton ref={menuRef} label="Open navigation" icon={Menu01Icon} onClick={() => setDrawerOpen(true)} aria-expanded={drawer} />
            <span className="ck-rail__mark" aria-hidden="true">
              {brand.mark}
            </span>
            <span className="ck-rail__brand-name">{brand.name}</span>
            {status}
            <IconButton label="Search" icon={Search01Icon} onClick={() => setSearching(true)} />
            {onRefresh ? <IconButton label="Refresh" icon={RefreshIcon} onClick={onRefresh} /> : null}
          </header>
        ) : (
          <div className="ck-topstrip">
            <IconButton label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"} icon={SidebarLeftIcon} size="sm" aria-expanded={!collapsed} aria-controls="ck-rail" onClick={toggleRail} />
            {status}
            <span className="ck-topstrip__spacer" />
            <Button variant="quiet" size="sm" icon={Search01Icon} onClick={() => setSearching(true)}>
              Search <kbd className="ck-kbd">{formatShortcut("Meta+K", platform)}</kbd>
            </Button>
            {onRefresh ? <IconButton label="Refresh" icon={RefreshIcon} size="sm" onClick={onRefresh} /> : null}
          </div>
        )}
        <ConnectionBanner {...connection} onOpenSettings={activeId === "settings" ? undefined : openSettings} />
        {accessRequests && accessRequests.requests.length > 0 ? (
          <div className="ck-shell__asks">
            <AccessRequests app={brand.name} {...accessRequests} />
          </div>
        ) : null}
        <div className="ck-shell__body">
          <main className="ck-shell__content">{children}</main>
          {showInspector ? inspector : null}
        </div>
      </div>
      <CommandPalette open={searching} onOpenChange={setSearching} items={found} placeholder={searchPlaceholder} />
    </div>
  );
}
