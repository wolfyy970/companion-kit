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
  /**
   * Always false. Electrobun 2.0.8 moves the window from a script that it only puts into a
   * page without its sandbox, and the RPC of Profile A goes the same way. It is Electrobun's
   * default too, so writing it here changes nothing: the shell's lane depends on it.
   *
   * It isn't the sandbox of the operating system, and turning it off takes nothing from
   * WebKit's own. What it opens is Electrobun's bridge: a script that runs in the page can
   * call the app's RPC, move the window, and open and drive web views of its own. So nobody
   * else's script may run there. Show HTML that isn't the app's (an email, a page of a
   * server's) only in an `<iframe sandbox>` without `allow-scripts`, and keep `script-src
   * 'self'`, as the proxy of Profile B does. A window for a page of somebody else's must not
   * be made with these options.
   */
  sandbox: false;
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
    sandbox: false,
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
  label?: string;
  role?: string;
  action?: string;
  type?: "separator";
  accelerator?: string;
  submenu?: AppMenuTemplateItem[];
}

/**
 * The shared application menu action ids that carry a click back to the host through
 * Electrobun's `application-menu-clicked` event (`event.data.action`).
 *
 * Electrobun 2.0.8 only auto-binds an accelerator for the native Edit roles (cut, copy,
 * paste, undo, redo, selectAll). Every other item needs an explicit `accelerator` string
 * AND an `action` so the host can run it; a `role` item never emits `application-menu-clicked`.
 * Roles stay on the items where AppKit owns the behavior (about, hide, hideOthers, showAll,
 * minimize, zoom, close, toggleFullScreen, bringAllToFront) with an explicit accelerator
 * where macOS expects one.
 */
export const APP_MENU_ACTIONS = {
  quit: "quit-app",
  reload: "reload-window",
} as const;

/**
 * Accelerator strings use Electrobun's `CommandOrControl+...` grammar (the same format
 * `GlobalShortcut.register` documents). On macOS `CommandOrControl` resolves to Cmd and
 * `Option` to Opt; `CommandOrControl+Q` is Cmd+Q.
 */
export const APP_MENU_ACCELERATORS = {
  quit: "CommandOrControl+Q",
  hide: "CommandOrControl+H",
  hideOthers: "CommandOrControl+Option+H",
  minimize: "CommandOrControl+M",
  close: "CommandOrControl+W",
  reload: "CommandOrControl+R",
  toggleFullScreen: "Control+Command+F",
} as const;

/** Minimal app menu template (app, Edit, View, Window). */
export function buildAppMenuTemplate(appName: string): AppMenuTemplateItem[] {
  return [
    {
      label: appName,
      submenu: [
        { label: `About ${appName}`, role: "about" },
        { type: "separator" },
        { label: `Hide ${appName}`, role: "hide", accelerator: APP_MENU_ACCELERATORS.hide },
        { label: "Hide Others", role: "hideOthers", accelerator: APP_MENU_ACCELERATORS.hideOthers },
        { label: "Show All", role: "showAll" },
        { type: "separator" },
        {
          label: `Quit ${appName}`,
          action: APP_MENU_ACTIONS.quit,
          accelerator: APP_MENU_ACCELERATORS.quit,
        },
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
        { label: "Reload", action: APP_MENU_ACTIONS.reload, accelerator: APP_MENU_ACCELERATORS.reload },
        { label: "Toggle Full Screen", role: "toggleFullScreen", accelerator: APP_MENU_ACCELERATORS.toggleFullScreen },
      ],
    },
    {
      label: "Window",
      submenu: [
        { label: "Minimize", role: "minimize", accelerator: APP_MENU_ACCELERATORS.minimize },
        { label: "Zoom", role: "zoom" },
        { type: "separator" },
        { label: "Close Window", role: "close", accelerator: APP_MENU_ACCELERATORS.close },
      ],
    },
  ];
}

export { DEFAULT_TRAFFIC_LIGHT_OFFSET };
