import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogContent } from "@ui-sdk/react/dialog";
import { Cancel01Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "../primitives/Icon.js";
import { IconButton } from "../primitives/Button.js";
import { useOutOfSight } from "../primitives/out-of-sight.js";
import { formatShortcut } from "./shortcuts.js";

export interface CommandItem {
  id: string;
  /** e.g. "Go to", "Projects", "Create" */
  group: string;
  label: string;
  /** A few words on the right. */
  detail?: string;
  keywords?: string[];
  /** "Meta+1", shown as ⌘1 on a Mac and Ctrl+1 elsewhere. */
  shortcut?: string;
  icon?: ReactNode;
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placeholder?: string;
  items: CommandItem[];
  emptyMessage?: string;
}

/** A keyed match: every query character must appear in order in the haystack. */
export function fuzzyScore(query: string, haystack: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const h = haystack.toLowerCase();
  let score = 0;
  let hi = 0;
  let streak = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]!;
    if (ch === " ") continue;
    const found = h.indexOf(ch, hi);
    if (found === -1) return null;
    // Reward consecutive hits and word-start hits.
    const wordStart = found === 0 || /[\s\-_/.:]/.test(h[found - 1] ?? "");
    streak = found === hi ? streak + 1 : 0;
    score += 1 + streak * 2 + (wordStart ? 4 : 0) - Math.min(found - hi, 6) * 0.25;
    hi = found + 1;
  }
  return score;
}

export interface RankedCommandItem extends CommandItem {
  score: number;
}

/** Filter and rank commands; the original order breaks ties. */
export function rankCommands(items: ReadonlyArray<CommandItem>, query: string): RankedCommandItem[] {
  if (!query.trim()) return items.map((item) => ({ ...item, score: 0 }));
  const ranked: Array<RankedCommandItem & { order: number }> = [];
  items.forEach((item, order) => {
    const fields = [item.label, item.group, item.detail ?? "", ...(item.keywords ?? [])];
    let best: number | null = null;
    for (let i = 0; i < fields.length; i++) {
      const s = fuzzyScore(query, fields[i]!);
      if (s === null) continue;
      // Label hits weigh the most, then keywords, then group/detail.
      const weight = i === 0 ? 3 : i === 1 ? 1 : i === 2 ? 0.5 : 1.5;
      const weighted = s * weight;
      if (best === null || weighted > best) best = weighted;
    }
    if (best !== null) ranked.push({ ...item, score: best, order });
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.map(({ order: _order, ...rest }) => rest);
}

/** Group ranked items while preserving the group's first-seen order. */
export function groupCommands(items: ReadonlyArray<RankedCommandItem>): Array<{ group: string; items: RankedCommandItem[] }> {
  const out: Array<{ group: string; items: RankedCommandItem[] }> = [];
  const byName = new Map<string, { group: string; items: RankedCommandItem[] }>();
  for (const item of items) {
    let bucket = byName.get(item.group);
    if (!bucket) {
      bucket = { group: item.group, items: [] };
      byName.set(item.group, bucket);
      out.push(bucket);
    }
    bucket.items.push(item);
  }
  return out;
}

/**
 * The native Cmd+K palette. Grouped fuzzy search over `items`, arrow keys move
 * the highlight, Enter runs it, Esc closes. Focus trap comes from @ui-sdk/react.
 * There is deliberately no assistant-chat row.
 */
export function CommandPalette({ open, onOpenChange, placeholder = "Type a command or search", items, emptyMessage = "No matching commands" }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const outOfSight = useOutOfSight();

  const ranked = useMemo(() => rankCommands(items, query), [items, query]);
  const groups = useMemo(() => groupCommands(ranked), [ranked]);

  // Reset whenever the palette opens.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [open]);

  // Keep the highlight inside the result count.
  useEffect(() => {
    setActiveIndex((i) => (ranked.length === 0 ? 0 : Math.min(i, ranked.length - 1)));
  }, [ranked.length]);

  // Scroll the highlighted row into view.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  const run = useCallback(
    (item: RankedCommandItem | undefined) => {
      if (!item) return;
      close();
      // Let the close happen before the action (which may open another dialog).
      queueMicrotask(() => item.onSelect());
    },
    [close],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open || outOfSight) return; // It is still there for a moment after it was closed, with the focus in it.
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (ranked.length) setActiveIndex((i) => (i + 1) % ranked.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (ranked.length) setActiveIndex((i) => (i - 1 + ranked.length) % ranked.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(Math.max(0, ranked.length - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(ranked[activeIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  let cursor = -1;

  return (
    <Dialog open={open && !outOfSight} onOpenChange={(next) => onOpenChange(next)} modal closeOnOutsidePress>
      <DialogBackdrop className="ck-palette-backdrop" />
      <DialogContent className="ck-palette" aria-label="Command palette" onKeyDown={onKeyDown}>
        <div className="ck-palette__head">
          <Icon icon={Search01Icon} size={16} className="ck-palette__glyph" />
          <input
            ref={inputRef}
            autoFocus
            className="ck-palette__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={ranked.length ? `ck-cmd-${activeIndex}` : undefined}
            aria-autocomplete="list"
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
          />
          <IconButton label="Close" icon={Cancel01Icon} size="sm" onClick={close} />
        </div>
        <div ref={listRef} id={listId} className="ck-palette__list" role="listbox" aria-label="Commands">
          {ranked.length === 0 ? (
            <p className="ck-palette__empty">{emptyMessage}</p>
          ) : (
            groups.map((g) => (
              <div key={g.group} className="ck-palette__group" role="group" aria-label={g.group}>
                <div className="ck-palette__group-label">{g.group}</div>
                {g.items.map((item) => {
                  cursor++;
                  const index = cursor;
                  const active = index === activeIndex;
                  return (
                    <div
                      key={item.id}
                      id={`ck-cmd-${index}`}
                      data-index={index}
                      role="option"
                      aria-selected={active}
                      className="ck-palette__item"
                      data-active={active || undefined}
                      onMouseMove={() => {
                        if (!active) setActiveIndex(index);
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => run(item)}
                    >
                      {item.icon ? <span className="ck-palette__icon">{item.icon}</span> : null}
                      <span className="ck-palette__label">{item.label}</span>
                      {item.detail ? <span className="ck-palette__detail">{item.detail}</span> : null}
                      {item.shortcut ? <kbd className="ck-kbd">{formatShortcut(item.shortcut)}</kbd> : null}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="ck-palette__foot">
          <span>
            <kbd className="ck-kbd">ArrowUp</kbd> <kbd className="ck-kbd">ArrowDown</kbd> move
          </span>
          <span>
            <kbd className="ck-kbd">Enter</kbd> run
          </span>
          <span>
            <kbd className="ck-kbd">Esc</kbd> close
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
