/**
 * Color scheme controller for Companion Kit: `system | dark | light`.
 *
 * The resolved scheme is written to `<html data-theme="dark" | "light">`,
 * which tokens.css switches on. When `syncDarkClass` is on, a host app that
 * still uses Tailwind's `.dark` class gets a matching `dark` class too.
 */

export type ColorSchemePreference = "system" | "dark" | "light";
export type ResolvedColorScheme = "dark" | "light";

export interface CompanionColorSchemeOptions {
  /** Initial preference. Defaults to "system". */
  initial?: ColorSchemePreference;
  /** Element to write data-theme on. Defaults to document.documentElement. */
  target?: HTMLElement | null;
  /** Also toggle the host Tailwind `dark` class on the target. */
  syncDarkClass?: boolean;
  /** Storage key for the saved preference. Pass null to skip persistence. */
  storageKey?: string | null;
  /** Called whenever the resolved scheme changes. */
  onChange?: (resolved: ResolvedColorScheme, preference: ColorSchemePreference) => void;
}

export interface CompanionColorScheme {
  getPreference: () => ColorSchemePreference;
  getResolved: () => ResolvedColorScheme;
  setPreference: (preference: ColorSchemePreference) => void;
  /** Re-read the OS preference and re-apply. */
  refresh: () => ResolvedColorScheme;
  /** Remove listeners and the applied attributes. */
  dispose: () => void;
}

const DEFAULT_STORAGE_KEY = "companion-ui.color-scheme";

function isPreference(value: unknown): value is ColorSchemePreference {
  return value === "system" || value === "dark" || value === "light";
}

function mediaQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  try {
    return window.matchMedia("(prefers-color-scheme: light)");
  } catch {
    return null;
  }
}

function readStored(key: string | null): ColorSchemePreference | null {
  if (!key || typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(key);
    return isPreference(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeStored(key: string | null, preference: ColorSchemePreference): void {
  if (!key || typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, preference);
  } catch {
    // Private mode or a locked-down webview: the preference still lives in memory.
  }
}

export function createCompanionColorScheme(options: CompanionColorSchemeOptions = {}): CompanionColorScheme {
  const storageKey = options.storageKey === undefined ? DEFAULT_STORAGE_KEY : options.storageKey;
  const syncDarkClass = options.syncDarkClass === true;
  const mq = mediaQuery();

  let preference: ColorSchemePreference = options.initial ?? readStored(storageKey) ?? "system";
  let resolved: ResolvedColorScheme = computeResolved(preference);
  let disposed = false;

  function target(): HTMLElement | null {
    if (options.target) return options.target;
    if (typeof document === "undefined") return null;
    return document.documentElement;
  }

  function computeResolved(pref: ColorSchemePreference): ResolvedColorScheme {
    if (pref === "dark" || pref === "light") return pref;
    return mq?.matches ? "light" : "dark";
  }

  function apply(): void {
    const el = target();
    resolved = computeResolved(preference);
    if (el) {
      el.setAttribute("data-theme", resolved);
      if (syncDarkClass) {
        if (resolved === "dark") el.classList.add("dark");
        else el.classList.remove("dark");
      }
    }
    options.onChange?.(resolved, preference);
  }

  const onMediaChange = (): void => {
    if (disposed || preference !== "system") return;
    const next = computeResolved("system");
    if (next !== resolved) apply();
    else options.onChange?.(resolved, preference);
  };
  if (mq) {
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", onMediaChange);
    else if (typeof (mq as unknown as { addListener?: (fn: () => void) => void }).addListener === "function") {
      (mq as unknown as { addListener: (fn: () => void) => void }).addListener(onMediaChange);
    }
  }

  apply();

  return {
    getPreference: () => preference,
    getResolved: () => resolved,
    setPreference(next: ColorSchemePreference) {
      if (!isPreference(next)) return;
      preference = next;
      writeStored(storageKey, next);
      apply();
    },
    refresh() {
      apply();
      return resolved;
    },
    dispose() {
      disposed = true;
      if (mq) {
        if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", onMediaChange);
        else if (typeof (mq as unknown as { removeListener?: (fn: () => void) => void }).removeListener === "function") {
          (mq as unknown as { removeListener: (fn: () => void) => void }).removeListener(onMediaChange);
        }
      }
      const el = target();
      if (el) {
        el.removeAttribute("data-theme");
        if (syncDarkClass) el.classList.remove("dark");
      }
    },
  };
}
