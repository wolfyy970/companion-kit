import type { PermissionView } from "./types.js";
import { buildNavigationRules, isViewsUrl } from "../host/window.js";

/** The part of Electrobun's `BrowserWindow` that the guide needs. */
export interface GuideWindow {
  setAlwaysOnTop(on: boolean): void;
  setVisibleOnAllWorkspaces(on: boolean): void;
  /** Shows it, and leaves the focus where it is. */
  showInactive(): void;
  close(): void;
  on(event: "close", heard: () => void): void;
}

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of Electrobun's `Screen` that the guide needs. */
export interface GuideScreen {
  getPrimaryDisplay(): { workArea: Area };
  getAllDisplays(): { bounds: Area; workArea: Area }[];
  getCursorScreenPoint(): { x: number; y: number };
}

export interface GuideWindowOptions {
  title: string;
  url: string;
  frame: Area;
  titleBarStyle: "hiddenInset";
  trafficLightOffset: { x: number; y: number };
  styleMask: { Miniaturizable: false; Resizable: false };
  hidden: true;
  activate: false;
  allowedProtocols: { views: boolean; appData: false };
  navigationRules: string;
  /** Its page talks to the app, as the main window's does: see `CompanionWindowOptions`. */
  sandbox: false;
}

export interface SettingsGuideOptions {
  /** What people call the app. */
  app: string;
  /** The page that draws `SettingsGuide`. Asked each time the window opens, so it may be an unlock address. */
  url: () => string;
  /** The proxy's origin, for an app whose pages come from one. */
  proxyOrigin?: string;
  /** `(options) => new BrowserWindow(options)` */
  open: (options: GuideWindowOptions) => GuideWindow;
  screen: GuideScreen;
}

const SIZE = { width: 340, height: 336 };
/** From the edge of the screen. */
const MARGIN = 16;

/**
 * Where the guide stands: at the right edge of the screen the pointer is on, in the middle of its height. macOS tells
 * where System Settings is only to native code, so it isn't placed by that. System Settings opens near the middle, and
 * is 715 points wide.
 */
export function guideFrame(screen: GuideScreen): Area {
  const at = screen.getCursorScreenPoint();
  const on = screen.getAllDisplays().find(({ bounds: b }) => at.x >= b.x && at.x < b.x + b.width && at.y >= b.y && at.y < b.y + b.height);
  const { x, y, width, height } = (on ?? screen.getPrimaryDisplay()).workArea;
  return { ...SIZE, x: Math.round(x + width - SIZE.width - MARGIN), y: Math.round(y + Math.max(0, (height - SIZE.height) / 2)) };
}

/**
 * The small window beside System Settings. Give `show` every view, of a permission or of the connection: it is there
 * while the app waits for a switch in System Settings, and at no other time. It stays above other windows and never
 * takes the focus. Once it was closed, by somebody or with `close`, it stays away until they press the button for System
 * Settings again.
 */
export function createSettingsGuide(o: SettingsGuideOptions) {
  let window: GuideWindow | null = null;
  /** The press that led to System Settings last, and the one whose guide was closed: `sent` of the view. */
  let sent: number | undefined;
  let dismissed: number | undefined | null = null;

  function open(): void {
    const url = o.url();
    const views = isViewsUrl(url);
    const mine = o.open({
      title: o.app,
      url,
      frame: guideFrame(o.screen),
      titleBarStyle: "hiddenInset",
      trafficLightOffset: { x: 4, y: 4 },
      styleMask: { Miniaturizable: false, Resizable: false },
      hidden: true,
      activate: false,
      allowedProtocols: { views, appData: false },
      navigationRules: JSON.stringify(buildNavigationRules(views, o.proxyOrigin)),
      sandbox: false,
    });
    window = mine;
    mine.on("close", () => {
      if (window !== mine) return;
      window = null;
      dismissed = sent;
    });
    mine.setAlwaysOnTop(true);
    mine.setVisibleOnAllWorkspaces(true);
    mine.showInactive();
  }

  function hide(): void {
    const mine = window;
    window = null;
    mine?.close();
  }

  return {
    show(view: PermissionView | undefined): void {
      if (view?.state === "waiting" && view.waitsFor === "settings") {
        sent = view.sent;
        if (!window && sent !== dismissed) open();
        return;
      }
      hide();
    },
    /** With the main window, and when quitting. */
    close(): void {
      dismissed = sent;
      hide();
    },
  };
}
