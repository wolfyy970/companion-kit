import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown01Icon, ArrowUpDownIcon, CheckmarkCircle02Icon, ComputerIcon, Delete02Icon, PencilEdit01Icon, ServerStack01Icon, Tick01Icon } from "@hugeicons/core-free-icons";
import type { ShellConnection, ShellSaved } from "./types.js";
import { Icon } from "../primitives/Icon.js";
import { useOutOfSight } from "../primitives/out-of-sight.js";

/** What it takes for the switcher to be there: saved connections, and a way to open one. */
export const switcherOf = (connection: Pick<ShellConnection, "saved" | "onSwitch">): ReadonlyArray<ShellSaved> | undefined =>
  connection.saved && connection.saved.length > 0 && connection.onSwitch ? connection.saved : undefined;

export interface AppSwitcherProps {
  /** The app's own name: the switcher says so, and it is the app that is switched, not the server. */
  app: string;
  /** The name of the server that is open now, as the shell shows it. */
  current?: string | undefined;
  saved: ReadonlyArray<ShellSaved>;
  onSwitch: (id: string) => void;
  onRename?: (id: string, name: string) => void;
  onForget?: (id: string) => void;
  /** "Open another…": the first screen, where another is chosen. */
  onChangeServer?: (() => void) | undefined;
  /** Where the button is: beside the brand in the sidebar, or the top bar in a narrow window. */
  className?: string;
}

/**
 * The App Switcher: one press on the app's name opens the list of saved connections, and one press on a row opens
 * that one. The one that is open is checked. It is a menu, so the keyboard goes to it when it opens, moves with the
 * arrows, and Escape or a press outside closes it. Nothing switches by itself: only a press switches.
 */
export function AppSwitcher({ app, current, saved, onSwitch, onRename, onForget, onChangeServer, className }: AppSwitcherProps) {
  const outOfSight = useOutOfSight();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const listId = useId();

  const close = (back = true) => {
    setOpen(false);
    setRenaming(null);
    if (back && typeof document !== "undefined") button.current?.focus();
  };

  // Opened: the focus goes to the first row, and the rest of the window is a press away from closing it.
  useEffect(() => {
    if (!open || outOfSight) return;
    const away = (e: MouseEvent) => {
      if (root.current && e.target instanceof Node && root.current.contains(e.target)) return;
      setOpen(false);
      setRenaming(null);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open, outOfSight]);

  // The first row that can be used. With a key: the rows are the only things that take it.
  useEffect(() => {
    if (!open || outOfSight || renaming || typeof document === "undefined") return;
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])];
    (rows.find((row) => row.getAttribute("aria-checked") !== "true") ?? rows[0])?.focus();
  }, [open, outOfSight, renaming]);

  useEffect(() => {
    if (renaming) field.current?.select();
  }, [renaming]);

  if (outOfSight) return null;

  const rows = [...(menu.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])];
  const move = (by: 1 | -1) => {
    if (!rows.length) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[(at + by + rows.length) % rows.length]!;
    next.focus();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (renaming) {
        setRenaming(null);
        return;
      }
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      rows[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      rows.at(-1)?.focus();
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  const pick = (id: string) => {
    close(false);
    onSwitch(id);
  };

  const keepName = (entry: ShellSaved) => {
    const name = draft.trim();
    setRenaming(null);
    if (name && name !== entry.name) onRename?.(entry.id, name);
    // The focus goes back to that row, which is where it was and is still there.
    requestAnimationFrame(() => {
      const same = [...(menu.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])].find((row) => row.getAttribute("data-id") === entry.id);
      same?.focus();
    });
  };

  return (
    <div className={`ck-switcher${className ? ` ${className}` : ""}`} ref={root} onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        className="ck-switcher__button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${app}${current ? `: ${current}` : ""}. Switch connection`}
        title={current ? `${app} · ${current}` : app}
        onClick={() => setOpen((v) => !v)}
      >
        <ArrowUpDownIcon size={14} className="ck-switcher__glyph" />
      </button>
      {open ? (
        <div className="ck-switcher__menu" id={listId} ref={menu} role="menu" aria-label={`Switch ${app}`}>
          <div className="ck-switcher__head" aria-hidden="true">
            Switch {app}
          </div>
          {saved.map((entry) => {
            const here = entry.name === current;
            const icon = entry.kind === "way" ? ComputerIcon : ServerStack01Icon;
            if (renaming === entry.id) {
              return (
                <form
                  key={entry.id}
                  className="ck-switcher__rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    keepName(entry);
                  }}
                >
                  <input
                    ref={field}
                    className="ck-input ck-switcher__field"
                    aria-label={`Name for ${entry.name}`}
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
            return (
              <div key={entry.id} className="ck-switcher__row" data-current={here || undefined}>
                <div
                  role="menuitemradio"
                  tabIndex={-1}
                  aria-checked={here}
                  data-switcher-row=""
                  data-id={entry.id}
                  className="ck-switcher__item"
                  onClick={() => (here ? close() : pick(entry.id))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (here) close();
                      else pick(entry.id);
                    }
                  }}
                >
                  <span className="ck-switcher__icon">
                    <Icon icon={here ? CheckmarkCircle02Icon : icon} size={16} />
                  </span>
                  <span className="ck-switcher__names">
                    <span className="ck-switcher__name">{entry.name}</span>
                    {entry.address && entry.address !== entry.name ? <span className="ck-switcher__address ck-mono">{entry.address}</span> : null}
                  </span>
                  {here ? <span className="ck-visually-hidden">, open now</span> : null}
                </div>
                {(

                  <span className="ck-switcher__acts">
                    {onRename ? (
                      <button
                        type="button"
                        className="ck-iconbtn ck-iconbtn--sm ck-switcher__act"
                        aria-label={`Rename ${entry.name}`}
                        onClick={() => {
                          setDraft(entry.name);
                          setRenaming(entry.id);
                        }}
                      >
                        <Icon icon={PencilEdit01Icon} size={14} />
                      </button>
                    ) : null}
                    {onForget ? (
                      <button
                        type="button"
                        className="ck-iconbtn ck-iconbtn--sm ck-switcher__act"
                        aria-label={`Remove ${entry.name} from saved connections`}
                        onClick={() => {
                          setGone(entry.id);
                          onForget(entry.id);
                        }}
                      >
                        <Icon icon={Delete02Icon} size={14} />
                      </button>
                    ) : null}
                  </span>
                )}
              </div>
            );
          })}
          {onChangeServer ? (
            <div className="ck-switcher__foot">
              <button
                type="button"
                role="menuitem"
                className="ck-switcher__item ck-switcher__other"
                data-switcher-row=""
                onClick={() => {
                  close(false);
                  onChangeServer();
                }}
              >
                <span className="ck-switcher__icon">
                  <Icon icon={ArrowDown01Icon} size={16} />
                </span>
                <span className="ck-switcher__names">
                  <span className="ck-switcher__name">Open another…</span>
                  <span className="ck-switcher__address">Find a server or enter an address</span>
                </span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
