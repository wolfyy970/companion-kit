import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  Cancel01Icon,
  Key01Icon,
  Menu01Icon,
  RefreshIcon,
  Settings01Icon,
  SidebarLeftIcon,
} from "@hugeicons/core-free-icons";
import { activeSwitcherItem, AppSwitcher, switcherActions, switcherIcon, switcherOf } from "./AppSwitcher.js";
import { Inspector } from "./Inspector.js";
import { NarrowContext, useNarrow } from "./narrow.js";
import type { ShellBrand, ShellConnection, ShellInspector, ShellPlace, ShellSwitcher, WaitingForOwner } from "./types.js";
import { CommandPalette, type CommandItem } from "../command/CommandPalette.js";
import { detectPlatform, dispatchShortcut, formatShortcut, isEditableTarget } from "../command/shortcuts.js";
import { Icon } from "../primitives/Icon.js";
import { IconButton } from "../primitives/Button.js";
import { isUnderADialog } from "../primitives/on-top.js";
import { useOutOfSight } from "../primitives/out-of-sight.js";
import { SearchButton } from "../primitives/SearchButton.js";
import { DEFAULT_SECRET_LABEL } from "../open/words.js";
import { ConnectionBanner } from "../status/ConnectionBanner.js";
import { ServerState } from "../status/ServerState.js";
import { EmptyState } from "../status/States.js";

export interface AppShellProps<Id extends string> {
  brand: ShellBrand;
  places: ReadonlyArray<ShellPlace<NoInfer<Id>>>;
  /** The place that is open, "settings", or null when it is none of them. */
  activeId: Id | "settings" | null;
  onSelect: (id: Id | "settings") => void;
  connection: ShellConnection;
  /**
   * What the App Switcher switches between, when it isn't the connection's saved servers. Without it, saved
   * connections and a way to open one make the switcher by themselves.
   */
  switcher?: ShellSwitcher;
  /** Settings itself is always there. Only for an address of its own, or for something in it that waits. */
  settings?: { href?: string; waiting?: WaitingForOwner };
  /** What else can be found with Cmd+K. The places, Settings and Refresh are already in it. */
  commands?: ReadonlyArray<CommandItem>;
  searchPlaceholder?: string;
  /** Cmd+R. */
  onRefresh?: () => void;
  /** The shell is a Mac app's window without a title bar: it fills the window, and keeps clear of its buttons. */
  desktopChrome?: boolean;
  /** The details of one thing, beside the page. Nothing while none is picked. */
  inspector?: ShellInspector | null;
  children: ReactNode;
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

/**
 * What is left once the server has refused the access key: the ways around the app, and
 * Settings, where that can be put right. Everything that was read with the key goes.
 */
function withoutWhatWasRead<Id extends string>(props: AppShellProps<Id>): AppShellProps<Id> {
  const { brand, places, activeId, connection, settings, children } = props;
  const label = connection.secretLabel ?? DEFAULT_SECRET_LABEL;
  const secret = label.toLowerCase();
  const accepted = label === DEFAULT_SECRET_LABEL ? "a key" : `the ${secret}`;
  // What was read goes: the saved connections too, and the switcher with them.
  const { saved: _saved, onSwitch: _onSwitch, onRename: _onRename, onForget: _onForget, ...alone } = connection;
  const { switcher: _switcher, ...rest } = props;
  return {
    ...rest,
    connection: alone,
    brand: { ...brand, open: undefined },
    places: places.map((p) => ({ ...p, waiting: undefined })),
    settings: { ...settings, waiting: undefined },
    commands: undefined,
    inspector: undefined,
    children:
      activeId === "settings" ? (
        children
      ) : (
        <EmptyState
          icon={Key01Icon}
          title={`Hidden while the ${secret} is refused`}
          description={`What was read from ${connection.serverLabel ?? "the server"} comes back once it accepts ${accepted}.`}
        />
      ),
  };
}

/** Kept while an app puts up a new shell for each of its pages. */
let lastCollapsed = false;

/**
 * The frame of every app: the sidebar with the state of the server, Refresh, Search and the
 * places, what is wrong if something is, and the page. It is drawn from facts alone. Offline,
 * all of it stays, with its age. In a browser the shell itself hides what was read once the
 * access key is refused; in a Mac app there is no shell then, only `FirstScreen`.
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
  switcher: givenSwitcher,
  settings,
  commands,
  searchPlaceholder,
  onRefresh,
  desktopChrome = false,
  inspector,
  children,
}: AppShellProps<Id>) {
  const shellRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const narrow = useNarrow(shellRef);
  // While another server is chosen, `FirstScreen` keeps the app out of sight. Its keys are not the person's then.
  const outOfSight = useOutOfSight();
  const [railCollapsed, setRailCollapsed] = useState(lastCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [platform, setPlatform] = useState<"mac" | "other">("mac");
  useEffect(() => setPlatform(detectPlatform()), []);

  const collapsed = railCollapsed && !narrow;
  const drawer = drawerOpen && narrow && !outOfSight;
  // The types refuse a place called "settings" unless an id is any string. This is for there.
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
  // The app's own switcher, or the one the saved connections make. Only a menu, and never what was read is in it
  // once the key is refused: `withoutWhatWasRead` takes the prop away with the saved list.
  const menu = useMemo(() => givenSwitcher ?? switcherOf(connection), [givenSwitcher, connection]);
  const current = givenSwitcher ? brand.open ?? connection.serverLabel : connection.serverLabel ?? brand.open;
  const activeItem = menu && activeSwitcherItem(menu, current);
  const brandOpen = menu && brand.open === (activeItem?.name ?? current) ? undefined : brand.open;
  const openSearch = () => {
    setDrawerOpen(false);
    setSearching(true);
  };

  const toggleRail = useCallback(() => {
    if (narrow) return setDrawerOpen((v) => !v);
    setRailCollapsed((v) => (lastCollapsed = !v));
  }, [narrow]);

  useEffect(() => {
    if (outOfSight) return;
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
  }, [onRefresh, openSettings, outOfSight, places, select, toggleRail]);

  // Esc closes the drawer first, then the inspector. A dialog or a menu that took the key keeps it.
  const closeInspector = inspector?.onClose;
  useEffect(() => {
    if (outOfSight) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isUnderADialog()) return;
      if (drawer) setDrawerOpen(false);
      else closeInspector?.();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [drawer, closeInspector, outOfSight]);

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
    const switches: CommandItem[] = [];
    if (menu) {
      for (const item of menu.items) {
        if (item === activeItem) continue;
        switches.push({
          id: `switch:${item.id}`,
          group: "Switch",
          label: `Switch to ${item.name}`,
          detail: item.detail,
          icon: <Icon icon={item.icon ?? switcherIcon(item.kind)} />,
          keywords: ["switch", "connection", "server", item.detail ?? "", item.badge ?? ""],
          onSelect: () => menu.onSelect(item.id),
        });
      }
      for (const action of switcherActions(menu)) {
        switches.push({
          id: `switch-action:${action.id}`,
          group: "Switch",
          label: action.label,
          detail: action.detail,
          icon: action.icon && <Icon icon={action.icon} />,
          onSelect: action.onSelect,
        });
      }
    }
    return [
      ...go,
      { id: "place:settings", group: "Go to", label: "Settings", icon: <Icon icon={Settings01Icon} />, shortcut: "Meta+,", onSelect: openSettings },
      ...(commands ?? []),
      ...switches,
      ...(onRefresh ? [{ id: "shell:refresh", group: "Window", label: "Refresh", icon: <Icon icon={RefreshIcon} />, shortcut: "Meta+R", onSelect: onRefresh }] : []),
      { id: "shell:sidebar", group: "Window", label: collapsed ? "Expand the sidebar" : "Collapse the sidebar", icon: <Icon icon={SidebarLeftIcon} />, shortcut: "Meta+\\", onSelect: toggleRail },
    ];
  }, [activeItem, collapsed, commands, menu, onRefresh, openSettings, places, select, toggleRail]);

  const refresh = onRefresh ? <IconButton label="Refresh" icon={RefreshIcon} size="sm" onClick={onRefresh} /> : null;
  const shortcut = formatShortcut("Meta+K", platform);
  const search = <SearchButton iconOnly={collapsed} shortcut={shortcut} onClick={openSearch} />;
  const switcher = menu ? <AppSwitcher app={brand.name} switcher={menu} current={current} compact={collapsed} /> : null;
  const rail = (
    <nav id="ck-rail" className="ck-rail" data-collapsed={collapsed || undefined} aria-label="Main">
      <div className="ck-rail__brand">
        <span className="ck-rail__mark" aria-hidden="true">
          {brand.mark}
        </span>
        <span className="ck-rail__brand-text">
          <span className="ck-rail__brand-name">{brand.name}</span>
          {brandOpen ? <span className="ck-rail__brand-open">{brandOpen}</span> : null}
        </span>
        {narrow ? <IconButton label="Close navigation" icon={Cancel01Icon} size="sm" onClick={() => setDrawerOpen(false)} /> : null}
      </div>
      {switcher && <div className="ck-rail__switcher">{switcher}</div>}
      <div className="ck-rail__status">
        <ServerState connection={connection} iconOnly={collapsed} />
        {refresh}
        {collapsed ? search : null}
      </div>
      {collapsed ? null : <div className="ck-rail__search">{search}</div>}
      <ul className="ck-rail__places">
        {places.map((p) => (
          <li key={p.id}>
            <Row place={p} active={p.id === activeId} collapsed={collapsed} onSelect={() => select(p.id)} />
          </li>
        ))}
      </ul>
      <div className="ck-rail__foot">
        <Row place={{ id: "settings", label: "Settings", icon: Settings01Icon, ...settings }} active={activeId === "settings"} collapsed={collapsed} onSelect={openSettings} />
      </div>
    </nav>
  );

  return (
    <div
      ref={shellRef}
      className="ck-shell"
      data-narrow={narrow || undefined}
      data-desktop-chrome={desktopChrome || undefined}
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
            <span className="ck-topbar__brand-text ck-rail__brand-text">
              <span className="ck-rail__brand-name">{brand.name}</span>
              {brandOpen ? <span className="ck-rail__brand-open">{brandOpen}</span> : null}
            </span>
            {switcher ? <div className="ck-topbar__switch">{switcher}</div> : null}
            <ServerState connection={connection} iconOnly />
            {refresh}
            <SearchButton iconOnly shortcut={shortcut} onClick={openSearch} />
          </header>
        ) : (
          <div className="ck-topstrip">
            <IconButton label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"} icon={SidebarLeftIcon} size="sm" aria-expanded={!collapsed} aria-controls="ck-rail" onClick={toggleRail} />
          </div>
        )}
        <ConnectionBanner {...connection} onOpenSettings={activeId === "settings" ? undefined : openSettings} />
        <div className="ck-shell__body">
          <main className="ck-shell__content">
            <NarrowContext.Provider value={narrow}>{children}</NarrowContext.Provider>
          </main>
          {inspector ? <Inspector {...inspector} /> : null}
        </div>
      </div>
      <CommandPalette open={searching} onOpenChange={setSearching} items={found} placeholder={searchPlaceholder} />
    </div>
  );
}
