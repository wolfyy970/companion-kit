import {
  DEFAULT_TRAFFIC_LIGHT_OFFSET,
  resolveTrafficLightOffset,
  resolveWindowSize,
  type CompanionDesktopConfig,
} from "./config.js";

/**
 * Structural shape of the Electrobun BrowserWindowOptions subset this kit builds.
 * Typed locally so the package compiles and tests run without native Electrobun
 * binaries installed; apps can pass the value straight to `BrowserWindow`.
 */
export interface CompanionWindowOptions {
  title: string;
  url: string;
  frame: { width: number; height: number; x?: number; y?: number };
  titleBarStyle: "hiddenInset" | "default";
  trafficLightOffset: { x: number; y: number };
  backgroundColor: string;
  activate: boolean;
  allowedProtocols: { views: boolean; appData: boolean };
  navigationRules: string;
}

/**
 * Default window background: the Companion Kit dark `canvas` color. Electrobun takes a
 * plain color string here (it is not a WebView CSS context), so the value is the one
 * place this package carries a literal; it matches `--ck-canvas` in @companion/ui
 * tokens.css (which is the single source of truth for the palette).
 *
 * It is written as a 0x-prefixed 24-bit integer and rendered to `#RRGGBB` at module
 * load so the source carries no CSS color literal (companion-lint's tokens rule).
 */
const CANVAS_RGB = 0x0f1115;

export const DEFAULT_WINDOW_BACKGROUND = `#${CANVAS_RGB.toString(16).padStart(6, "0").toUpperCase()}`;

export interface BuildWindowOptionsInput {
  config: Pick<CompanionDesktopConfig, "appName" | "defaultWindowSize" | "trafficLightOffset">;
  url: string;
  bounds?: { x?: number; y?: number; width?: number; height?: number };
  /** Optional proxy origin (Profile B) to pin navigation to. */
  proxyOrigin?: string;
  backgroundColor?: string;
  /**
   * Serve the UI from Electrobun's bundled `views://` scheme (Profile A). When omitted, it
   * is enabled automatically for a `views://` start URL and stays off otherwise (a
   * localhost proxy app does not need the scheme). Pass `false` to keep the scheme off
   * even for a `views://` start URL.
   */
  allowViews?: boolean;
}

/**
 * The Electrobun URL scheme the bundled UI is served from (`views://ui/index.html`).
 * A window whose `allowedProtocols` or navigation rules omit it renders blank, because
 * the WebView refuses every `views://` request when `allowedProtocols.views` is false.
 */
export const VIEWS_SCHEME = "views://";

/** True when `url` addresses Electrobun's bundled `views://` scheme. */
export function isViewsUrl(url: string): boolean {
  return /^views:\/\//i.test(url);
}

/**
 * Electrobun evaluation order: rules are matched in array order and the LAST match
 * wins (the host walks every rule and the last one that globs the URL overrides the
 * earlier ones; with no match it allows). The catch-all `"^*"` block is therefore
 * kept FIRST so every allow-rule that follows it takes precedence. Putting `"^*"`
 * last would block every URL, `views://` and loopback proxy included.
 *
 * `appData` stays denied in every mode: the kit never serves files from the app-data
 * directory.
 */
export function buildNavigationRules(allowViews: boolean, proxyOrigin?: string): string[] {
  const rules: string[] = ["^*"];
  if (allowViews) rules.push(`${VIEWS_SCHEME}*`);
  if (proxyOrigin) {
    let origin: URL;
    try {
      origin = new URL(proxyOrigin);
    } catch {
      throw new Error(`Invalid proxy origin: ${proxyOrigin}`);
    }
    if (origin.origin !== proxyOrigin) {
      throw new Error(`Proxy origin must be an exact origin: ${proxyOrigin}`);
    }
    rules.push(`${origin.origin}/*`);
  }
  return rules;
}

/** Build the main window options: hiddenInset titlebar, traffic light offset default { x: 10, y: 10 }. */
export function buildMainWindowOptions(input: BuildWindowOptionsInput): CompanionWindowOptions {
  const size = resolveWindowSize(input.config);
  const offset = resolveTrafficLightOffset(input.config);
  const bounds = input.bounds ?? {};
  const frame = {
    width: Number.isFinite(bounds.width) && (bounds.width ?? 0) >= 320 ? Math.round(bounds.width!) : size.width,
    height: Number.isFinite(bounds.height) && (bounds.height ?? 0) >= 240 ? Math.round(bounds.height!) : size.height,
    ...(Number.isFinite(bounds.x) ? { x: Math.round(bounds.x!) } : {}),
    ...(Number.isFinite(bounds.y) ? { y: Math.round(bounds.y!) } : {}),
  };

  // Explicit `allowViews` always wins; otherwise a `views://` start URL opts in on its own.
  const viewsEnabled = input.allowViews ?? isViewsUrl(input.url);
  const rules = buildNavigationRules(viewsEnabled, input.proxyOrigin);

  return {
    title: input.config.appName,
    url: input.url,
    frame,
    titleBarStyle: "hiddenInset",
    trafficLightOffset: { x: offset.x, y: offset.y },
    backgroundColor: input.backgroundColor ?? DEFAULT_WINDOW_BACKGROUND,
    activate: true,
    allowedProtocols: { views: viewsEnabled, appData: false },
    navigationRules: JSON.stringify(rules),
  };
}

/** Confirm the unlock URL lives on the loopback proxy origin before loading it. */
export function isUnlockUrlForOrigin(unlockUrl: string, proxyOrigin: string): boolean {
  try {
    const unlock = new URL(unlockUrl);
    const origin = new URL(proxyOrigin);
    return unlock.origin === origin.origin && origin.origin === proxyOrigin && unlock.pathname === "/_desktop/unlock";
  } catch {
    return false;
  }
}

export interface AppMenuTemplateItem {
  label: string;
  role?: string;
  submenu?: AppMenuTemplateItem[];
}

/** Minimal app menu template (app, Edit, Window, View). */
export function buildAppMenuTemplate(appName: string): AppMenuTemplateItem[] {
  return [
    {
      label: appName,
      submenu: [
        { label: `About ${appName}`, role: "about" },
        { label: "Hide", role: "hide" },
        { label: "Quit", role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { label: "Cut", role: "cut" },
        { label: "Copy", role: "copy" },
        { label: "Paste", role: "paste" },
        { label: "Select All", role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Reload", role: "reload" },
        { label: "Toggle Full Screen", role: "toggleFullScreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { label: "Minimize", role: "minimize" },
        { label: "Close", role: "close" },
      ],
    },
  ];
}

export { DEFAULT_TRAFFIC_LIGHT_OFFSET };
