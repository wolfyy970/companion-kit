import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Add01Icon, ArrowUpDownIcon, ComputerIcon, Delete02Icon, Folder01Icon, Layers01Icon, PencilEdit01Icon, ServerStack01Icon, Tick01Icon } from "@hugeicons/core-free-icons";
import type { ShellConnection, ShellSwitcher, ShellSwitcherAction, ShellSwitcherItem } from "./types.js";
import { Button } from "../primitives/Button.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { useOutOfSight } from "../primitives/out-of-sight.js";

/** What a saved connection's forget button says it does, without the name. */
const savedForgetLabel = (name: string) => `Remove ${name} from saved connections`;

/** The icon beside a row: the one that is open is checked, and the rest say what they are. */
export const switcherIcon = (kind: ShellSwitcherItem["kind"]): IconSvgElement => {
  switch (kind) {
    case "way":
      return ComputerIcon;
    case "all":
      return Folder01Icon;
    case "item":
      return Layers01Icon;
    default:
      return ServerStack01Icon;
  }
};

/**
 * The switcher the connection's saved connections make, when the app passed none of its own. It is there when there
 * are saved connections and a way to open one.
 */
export function switcherOf(connection: Pick<ShellConnection, "saved" | "onSwitch" | "serverId" | "onChangeServer" | "onRename" | "onForget">): ShellSwitcher | undefined {
  const saved = connection.saved;
  if (!saved || saved.length === 0 || !connection.onSwitch) return undefined;
  return {
    activeId: connection.serverId,
    items: saved.map((entry) => ({
      id: entry.id,
      name: entry.name,
      ...(entry.address && entry.address !== entry.name ? { detail: entry.address } : {}),
      kind: entry.kind === "way" ? ("way" as const) : ("server" as const),
    })),
    onSelect: connection.onSwitch,
    onAdd: connection.onChangeServer,
    addLabel: "Open another…",
    addDetail: "Find a server or enter an address",
    onRename: connection.onRename,
    onForget: connection.onForget,
    forgetLabel: savedForgetLabel,
  };
}

export type ShellProject = Pick<ShellSwitcherItem, "id" | "name" | "detail" | "badge" | "icon">;

export interface ProjectSwitcherOptions {
  projects: ReadonlyArray<ShellProject>;
  /** Defaults to the All row, or the first project when All is disabled. */
  activeId?: string | null;
  onSelect: (id: string) => void;
  label?: string;
  allLabel?: string | null;
  allId?: string;
  allBadge?: string;
  onAddProject?: () => void;
  addProjectLabel?: string;
  addProjectDetail?: string;
  connection?: ShellConnection;
  changeServerLabel?: string;
}

/** Project ids must be distinct from allId and the reserved server:<id> rows. */
export function projectSwitcher({
  projects, activeId, onSelect, label = "Switch project", allLabel = "All projects", allId = "all", allBadge,
  onAddProject, addProjectLabel = "Add a project…", addProjectDetail, connection, changeServerLabel = "Open another server…",
}: ProjectSwitcherOptions): ShellSwitcher | undefined {
  const saved = connection && switcherOf(connection);
  const others = saved?.items.filter((item) => item.id !== connection?.serverId) ?? [];
  const changeServer = connection?.onChangeServer;
  if (!projects.length && !onAddProject && !others.length && !changeServer) return undefined;

  const fixed = { canRename: false, canForget: false };
  const items: ShellSwitcherItem[] = [];
  if (allLabel !== null) items.push({ id: allId, name: allLabel, badge: allBadge, kind: "all", ...fixed });
  for (const project of projects) items.push({ ...project, kind: "item", ...fixed });
  const current = activeId ?? items[0]?.id;
  const servers = new Map<string, string>();
  const last = items.at(-1);
  if (others.length && last) last.dividerAfter = true;
  for (const server of others) {
    const id = `server:${server.id}`;
    servers.set(id, server.id);
    items.push({ ...server, id });
  }
  return {
    label,
    items,
    activeId: current,
    onSelect(id) {
      const server = servers.get(id);
      if (server !== undefined) saved?.onSelect(server);
      else onSelect(id);
    },
    onRename: servers.size && saved?.onRename ? (id, name) => {
      const server = servers.get(id);
      if (server !== undefined) saved.onRename?.(server, name);
    } : undefined,
    onForget: servers.size && saved?.onForget ? (id) => {
      const server = servers.get(id);
      if (server !== undefined) saved.onForget?.(server);
    } : undefined,
    onAdd: onAddProject ?? changeServer,
    addLabel: onAddProject ? addProjectLabel : changeServer ? changeServerLabel : undefined,
    addDetail: onAddProject ? addProjectDetail : undefined,
    extraActions: onAddProject && changeServer
      ? [{ id: "open-server", label: changeServerLabel, icon: ServerStack01Icon, onSelect: changeServer }]
      : undefined,
  };
}

/** Keep menu and palette action order, wording and icons identical. */
export function switcherActions(menu: ShellSwitcher): ShellSwitcherAction[] {
  const actions: ShellSwitcherAction[] = [];
  if (menu.onAdd) actions.push({ id: "add", label: menu.addLabel ?? "Add another…", detail: menu.addDetail, icon: Add01Icon, onSelect: menu.onAdd });
  for (const action of menu.extraActions ?? []) actions.push({ ...action, id: `extra:${action.id}` });
  return actions;
}

/** Id takes precedence because different rows can have the same name. */
export function activeSwitcherItem(menu: ShellSwitcher, current?: string) {
  return menu.items.find((item) => menu.activeId !== undefined ? item.id === menu.activeId : item.name === current);
}

export interface AppSwitcherProps {
  /** The app name for the menu and accessible button label. */
  app: string;
  /** What the switcher switches between. */
  switcher: ShellSwitcher;
  /** Fallback name when no active id matches. */
  current?: string | undefined;
  /** Icon only, for a collapsed sidebar. */
  compact?: boolean;
  className?: string;
}

/**
 * The App Switcher: one press on the arrows opens the list, and one press on a row opens that one. The one that is
 * open is checked. It is a menu, so the keyboard goes to it when it opens, moves with the arrows, and Escape or a press
 * outside closes it. Nothing switches by itself: only a press switches.
 */
export function AppSwitcher({ app, switcher, current, compact, className }: AppSwitcherProps) {
  const outOfSight = useOutOfSight();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const cancelConfirm = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const { items, onSelect, onRename, onForget } = switcher;
  const forgetWords = switcher.forgetLabel ?? savedForgetLabel;
  const rowCanRename = (item: ShellSwitcherItem) => Boolean(onRename) && item.canRename !== false;
  const rowCanForget = (item: ShellSwitcherItem) => Boolean(onForget) && item.canForget !== false;
  const activeRename = renaming && items.some((item) => item.id === renaming && rowCanRename(item)) ? renaming : null;
  const activeConfirm = confirming && items.some((item) => item.id === confirming && rowCanForget(item)) ? confirming : null;

  const close = (back = true) => {
    setOpen(false);
    setRenaming(null);
    setConfirming(null);
    if (back && typeof document !== "undefined") button.current?.focus();
  };

  // Opened: the focus goes to the first row, and the rest of the window is a press away from closing it.
  useEffect(() => {
    if (!open || outOfSight) return;
    const away = (e: MouseEvent) => {
      if (root.current && e.target instanceof Node && root.current.contains(e.target)) return;
      setOpen(false);
      setRenaming(null);
      setConfirming(null);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open, outOfSight]);

  // The first row that can be used. With a key: the rows are the only things that take it.
  useEffect(() => {
    if (!open || outOfSight || activeRename || activeConfirm || typeof document === "undefined") return;
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])];
    (rows.find((row) => row.getAttribute("aria-checked") !== "true") ?? rows[0])?.focus();
  }, [open, outOfSight, activeRename, activeConfirm]);

  useEffect(() => {
    if (activeRename) field.current?.select();
  }, [activeRename]);

  useEffect(() => {
    if (activeConfirm) cancelConfirm.current?.focus();
  }, [activeConfirm]);

  if (outOfSight) return null;

  const menuRows = () => [...(menu.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])];
  const focusRow = (id: string) => {
    requestAnimationFrame(() => {
      const same = [...(menu.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])].find((row) => row.getAttribute("data-id") === id);
      same?.focus();
    });
  };
  const cancelRemove = (id: string) => {
    setConfirming(null);
    focusRow(id);
  };
  const move = (by: 1 | -1) => {
    const rows = menuRows();
    if (!rows.length) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = at === -1 ? (by === 1 ? rows[0]! : rows.at(-1)!) : rows[(at + by + rows.length) % rows.length]!;
    next.focus();
  };

  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (activeRename) {
        setRenaming(null);
        return;
      }
      if (activeConfirm) {
        cancelRemove(activeConfirm);
        return;
      }
      close();
    } else if (activeRename) {
      return;
    } else if (activeConfirm) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") e.preventDefault();
      return;
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      menuRows()[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      menuRows().at(-1)?.focus();
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  const pick = (id: string) => {
    close(false);
    onSelect(id);
  };

  const keepName = (item: ShellSwitcherItem) => {
    const name = draft.trim();
    setRenaming(null);
    if (name && name !== item.name && rowCanRename(item)) onRename?.(item.id, name);
    // The focus goes back to that row, which is where it was and is still there.
    focusRow(item.id);
  };

  const activeItem = activeSwitcherItem(switcher, current);
  const openLabel = activeItem?.name ?? current;
  const actions = switcherActions(switcher);
  const triggerLabel = switcher.label
    ? openLabel
      ? `${switcher.label}, ${openLabel} is open`
      : switcher.label
    : `${app}${openLabel ? `: ${openLabel}` : ""}. Switch connection`;

  return (
    <div className={`ck-switcher${className ? ` ${className}` : ""}`} ref={root} onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        className="ck-switcher__button"
        data-compact={compact || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={triggerLabel}
        title={openLabel ? `${app} · ${openLabel}` : app}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <Icon icon={activeItem?.icon ?? switcherIcon(activeItem?.kind)} size={16} className="ck-switcher__current-icon" />
        {!compact && (
          <>
            <span className="ck-switcher__current">{openLabel ?? switcher.label ?? app}</span>
            {activeItem?.badge ? <span className="ck-switcher__badge">{activeItem.badge}</span> : null}
            <Icon icon={ArrowUpDownIcon} size={14} className="ck-switcher__glyph" />
          </>
        )}
      </button>
      {open ? (
        <div className="ck-switcher__menu" id={listId} ref={menu} role="menu" aria-label={`Switch ${app}`}>
          <div className="ck-switcher__head" aria-hidden="true">
            {switcher.label ?? `Switch ${app}`}
          </div>
          {items.map((item) => {
            const here = item === activeItem;
            const icon = item.icon ?? switcherIcon(item.kind);
            const showRename = rowCanRename(item);
            const showForget = rowCanForget(item);
            if (activeRename === item.id) {
              return (
                <form
                  key={item.id}
                  className="ck-switcher__rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    keepName(item);
                  }}
                >
                  <input
                    ref={field}
                    className="ck-input ck-switcher__field"
                    aria-label={`Name for ${item.name}`}
                    value={draft}
                    maxLength={60}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setRenaming(null);
                      }
                    }}
                  />
                  <button type="submit" className="ck-iconbtn ck-iconbtn--sm" aria-label="Save name">
                    <Icon icon={Tick01Icon} size={14} />
                  </button>
                </form>
              );
            }
            if (activeConfirm === item.id) {
              return (
                <div key={item.id} className="ck-switcher__entry">
                  <div className="ck-switcher__confirm" role="group" aria-label={`Remove ${item.name} and its key?`}>
                    <span className="ck-switcher__confirm-text">Remove {item.name} and its key?</span>
                    <div className="ck-switcher__confirm-acts">
                      <Button ref={cancelConfirm} variant="quiet" size="sm" onClick={() => cancelRemove(item.id)}>
                        Cancel
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setConfirming(null);
                          onForget?.(item.id);
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                  {item.dividerAfter ? <div className="ck-switcher__divider" role="separator" /> : null}
                </div>
              );
            }
            return (
              <div key={item.id} className="ck-switcher__entry">
                <div className="ck-switcher__row" data-current={here || undefined}>
                  <div
                    role="menuitemradio"
                    tabIndex={-1}
                    aria-checked={here}
                    data-switcher-row=""
                    data-id={item.id}
                    className="ck-switcher__item"
                    onClick={() => (here ? close() : pick(item.id))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (here) close();
                        else pick(item.id);
                      }
                    }}
                  >
                    <span className="ck-switcher__icon">
                      <Icon icon={here ? Tick01Icon : icon} size={16} />
                    </span>
                    <span className="ck-switcher__names">
                      <span className="ck-switcher__name">{item.name}</span>
                      {item.detail ? <span className="ck-switcher__address ck-mono">{item.detail}</span> : null}
                    </span>
                    {item.badge ? <span className="ck-switcher__badge">{item.badge}</span> : null}
                    {here ? <span className="ck-visually-hidden">, open now</span> : null}
                  </div>
                  {(showRename || showForget) && (
                    <span className="ck-switcher__acts">
                      {showRename ? (
                        <button
                          type="button"
                          className="ck-iconbtn ck-iconbtn--sm ck-switcher__act"
                          aria-label={`Rename ${item.name}`}
                          onClick={() => {
                            setConfirming(null);
                            setDraft(item.name);
                            setRenaming(item.id);
                          }}
                        >
                          <Icon icon={PencilEdit01Icon} size={14} />
                        </button>
                      ) : null}
                      {showForget ? (
                        <button
                          type="button"
                          className="ck-iconbtn ck-iconbtn--sm ck-switcher__act"
                          aria-label={forgetWords(item.name)}
                          onClick={() => {
                            setRenaming(null);
                            setConfirming(item.id);
                          }}
                        >
                          <Icon icon={Delete02Icon} size={14} />
                        </button>
                      ) : null}
                    </span>
                  )}
                </div>
                {item.dividerAfter ? <div className="ck-switcher__divider" role="separator" /> : null}
              </div>
            );
          })}
          {actions.length ? (
            <div className="ck-switcher__foot">
              {actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  role="menuitem"
                  className="ck-switcher__item ck-switcher__other"
                  data-switcher-row=""
                  onClick={() => {
                    close(false);
                    action.onSelect();
                  }}
                >
                  <span className="ck-switcher__icon">{action.icon && <Icon icon={action.icon} />}</span>
                  <span className="ck-switcher__names">
                    <span className="ck-switcher__name">{action.label}</span>
                    {action.detail ? <span className="ck-switcher__address">{action.detail}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
