/**
 * The one shortcut registry every Companion Kit app shares.
 *
 * A shortcut spec is written as "Meta+K" or "Meta+1", where Meta is Cmd on
 * macOS and Ctrl elsewhere. Matching is layout-independent (`code` for digits
 * and backslash, `key.toLowerCase()` otherwise) so Shift and Alt variants of
 * the same key never fire a plain binding.
 */

export type ShortcutId =
  | "commandPalette"
  | "nav1"
  | "nav2"
  | "nav3"
  | "nav4"
  | "nav5"
  | "nav6"
  | "nav7"
  | "nav8"
  | "nav9"
  | "settings"
  | "toggleRail"
  | "refresh"
  | "escape"
  | "help";

export interface ShortcutDef {
  id: ShortcutId;
  /** Canonical spec, e.g. "Meta+K". */
  spec: string;
  /** Display label, e.g. "Cmd+K". */
  label: string;
  description: string;
  /** Whether pressing it while a text field is focused should still fire. */
  fireInFields: boolean;
  /** Whether the browser default must be prevented. */
  preventDefault: boolean;
}

const META_SPECS: Array<Omit<ShortcutDef, "label">> = [
  { id: "commandPalette", spec: "Meta+K", description: "Open the command palette", fireInFields: true, preventDefault: true },
  { id: "nav1", spec: "Meta+1", description: "Go to the first view", fireInFields: true, preventDefault: true },
  { id: "nav2", spec: "Meta+2", description: "Go to the second view", fireInFields: true, preventDefault: true },
  { id: "nav3", spec: "Meta+3", description: "Go to the third view", fireInFields: true, preventDefault: true },
  { id: "nav4", spec: "Meta+4", description: "Go to the fourth view", fireInFields: true, preventDefault: true },
  { id: "nav5", spec: "Meta+5", description: "Go to the fifth view", fireInFields: true, preventDefault: true },
  { id: "nav6", spec: "Meta+6", description: "Go to the sixth view", fireInFields: true, preventDefault: true },
  { id: "nav7", spec: "Meta+7", description: "Go to the seventh view", fireInFields: true, preventDefault: true },
  { id: "nav8", spec: "Meta+8", description: "Go to the eighth view", fireInFields: true, preventDefault: true },
  { id: "nav9", spec: "Meta+9", description: "Go to the ninth view", fireInFields: true, preventDefault: true },
  { id: "settings", spec: "Meta+,", description: "Open Settings", fireInFields: true, preventDefault: true },
  { id: "toggleRail", spec: "Meta+\\", description: "Collapse or expand the rail", fireInFields: true, preventDefault: true },
  { id: "refresh", spec: "Meta+R", description: "Refresh the current view", fireInFields: true, preventDefault: true },
  { id: "escape", spec: "Escape", description: "Close the top overlay", fireInFields: true, preventDefault: false },
  { id: "help", spec: "?", description: "Show all shortcuts", fireInFields: false, preventDefault: false },
];

/** Convert a Meta+X spec to the platform's display label. */
export function formatShortcut(spec: string, platform: "mac" | "other" = detectPlatform()): string {
  const parts = spec.split("+");
  const key = parts[parts.length - 1] ?? "";
  const mods = parts.slice(0, -1).map((m) => {
    if (m === "Meta") return platform === "mac" ? "Cmd" : "Ctrl";
    return m;
  });
  return [...mods, key].join("+");
}

export function detectPlatform(): "mac" | "other" {
  if (typeof navigator === "undefined") return "mac";
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(p) ? "mac" : "other";
}

export const SHORTCUTS: ReadonlyArray<ShortcutDef> = META_SPECS.map((s) => ({
  ...s,
  label: formatShortcut(s.spec, "mac"),
}));

export const SHORTCUT_BY_ID: Readonly<Record<ShortcutId, ShortcutDef>> = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s])) as Record<
  ShortcutId,
  ShortcutDef
>;

export interface ShortcutEventLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Resolve a keyboard event to a shortcut id, or null.
 * `platform` decides whether Meta alone or Ctrl alone is "the modifier".
 * On "other" platforms, Meta still works in case a Mac keyboard is attached.
 */
export function matchShortcut(event: ShortcutEventLike, platform: "mac" | "other" = detectPlatform()): ShortcutDef | null {
  if (event.altKey) return null;
  const mod = platform === "mac" ? event.metaKey : event.ctrlKey || event.metaKey;
  const anyMod = event.metaKey || event.ctrlKey;

  if (!anyMod) {
    if (event.key === "Escape") return SHORTCUT_BY_ID.escape;
    if (event.key === "?" && !event.shiftKey) return SHORTCUT_BY_ID.help;
    return null;
  }
  if (!mod) return null;
  // A shifted modifier combo is reserved for app-specific bindings.
  if (event.shiftKey) return null;

  const lower = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (event.code && /^Digit[1-9]$/.test(event.code)) {
    return SHORTCUT_BY_ID[`nav${event.code.slice(5)}` as ShortcutId] ?? null;
  }
  if (lower === "k") return SHORTCUT_BY_ID.commandPalette;
  if (lower === ",") return SHORTCUT_BY_ID.settings;
  if (lower === "\\" || event.code === "Backslash") return SHORTCUT_BY_ID.toggleRail;
  if (lower === "r") return SHORTCUT_BY_ID.refresh;
  return null;
}

/** True when the event target is a text entry field. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as HTMLElement;
  const tag = el.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    const type = (el as HTMLInputElement).type?.toLowerCase();
    return !["checkbox", "radio", "button", "submit", "range", "color"].includes(type ?? "");
  }
  return el.isContentEditable === true;
}

export interface ShortcutBindingHandlers {
  [id: string]: (() => void) | undefined;
}

/**
 * Dispatch a shortcut event against a handler map. Returns true when a
 * handler ran (and the event should be considered consumed).
 */
export function dispatchShortcut(event: ShortcutEventLike, handlers: ShortcutBindingHandlers, options: { platform?: "mac" | "other"; editable?: boolean } = {}): ShortcutDef | null {
  const def = matchShortcut(event, options.platform);
  if (!def) return null;
  if (options.editable && !def.fireInFields) return null;
  const handler = handlers[def.id];
  if (!handler) return null;
  handler();
  return def;
}

/** A human list for a Help / shortcuts screen. */
export function shortcutHelp(): ReadonlyArray<{ label: string; description: string }> {
  return SHORTCUTS.map((s) => ({ label: s.label, description: s.description }));
}
