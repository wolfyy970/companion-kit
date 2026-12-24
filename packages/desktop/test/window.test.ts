import { describe, expect, test } from "bun:test";
import {
  APP_MENU_ACCELERATORS,
  APP_MENU_ACTIONS,
  VIEWS_SCHEME,
  buildAppMenuTemplate,
  buildMainWindowOptions,
  buildNavigationRules,
  isViewsUrl,
} from "../src/host/index.js";

const CONFIG = {
  appName: "Acme",
  defaultWindowSize: { width: 1000, height: 700 },
  trafficLightOffset: { x: 10, y: 10 },
};

function rulesOf(opts: { navigationRules: string }): string[] {
  return JSON.parse(opts.navigationRules) as string[];
}

describe("views:// protocol (Profile A)", () => {
  test("a views:// start URL enables allowedProtocols.views, keeps appData denied, and allows views://* after the catch-all", () => {
    const opts = buildMainWindowOptions({ config: CONFIG, url: "views://ui/index.html" });

    expect(opts.url).toBe("views://ui/index.html");
    expect(opts.allowedProtocols).toEqual({ views: true, appData: false });
    expect(opts.allowedProtocols.appData).toBe(false);

    const rules = rulesOf(opts);
    expect(rules).toContain(`${VIEWS_SCHEME}*`);
    expect(rules).toContain("^*");
    // Electrobun is last-match-wins: the catch-all block stays first so the
    // views allow-rule after it overrides the block.
    expect(rules[0]).toBe("^*");
    expect(rules.indexOf("^*")).toBeLessThan(rules.indexOf(`${VIEWS_SCHEME}*`));
    // Arbitrary external navigation stays blocked: no http(s) allow-rule is added.
    const httpAllowRules = rules.filter((rule) => rule.startsWith("http://") || rule.startsWith("https://"));
    expect(httpAllowRules).toEqual([]);
  });

  test("explicit allowViews: true enables the scheme for a non-views start URL", () => {
    const opts = buildMainWindowOptions({
      config: CONFIG,
      url: "about:blank",
      allowViews: true,
    });

    expect(opts.allowedProtocols).toEqual({ views: true, appData: false });
    const rules = rulesOf(opts);
    expect(rules).toContain(`${VIEWS_SCHEME}*`);
    expect(rules[0]).toBe("^*");
    expect(rules.indexOf("^*")).toBeLessThan(rules.indexOf(`${VIEWS_SCHEME}*`));
  });

  test("explicit allowViews: false overrides a views:// start URL", () => {
    const opts = buildMainWindowOptions({
      config: CONFIG,
      url: "views://ui/index.html",
      allowViews: false,
    });

    expect(opts.allowedProtocols).toEqual({ views: false, appData: false });
    const rules = rulesOf(opts);
    expect(rules).not.toContain(`${VIEWS_SCHEME}*`);
    expect(rules).toEqual(["^*"]);
  });

  test("a loopback proxy URL keeps views off and omits views://*", () => {
    const opts = buildMainWindowOptions({
      config: CONFIG,
      url: "http://127.0.0.1:8788/_desktop/unlock?code=abc",
      proxyOrigin: "http://127.0.0.1:8788",
    });

    expect(opts.allowedProtocols).toEqual({ views: false, appData: false });
    const rules = rulesOf(opts);
    expect(rules).not.toContain(`${VIEWS_SCHEME}*`);
    expect(rules).toEqual(["^*", "http://127.0.0.1:8788/*"]);
    expect(rules[0]).toBe("^*");
  });

  test("views plus proxy origin keeps both allow-rules after the catch-all", () => {
    const opts = buildMainWindowOptions({
      config: CONFIG,
      url: "views://ui/index.html",
      proxyOrigin: "http://127.0.0.1:8788",
    });

    expect(opts.allowedProtocols).toEqual({ views: true, appData: false });
    const rules = rulesOf(opts);
    expect(rules).toEqual(["^*", `${VIEWS_SCHEME}*`, "http://127.0.0.1:8788/*"]);
    expect(rules[0]).toBe("^*");
  });

  test("isViewsUrl matches only the views scheme", () => {
    expect(isViewsUrl("views://ui/index.html")).toBe(true);
    expect(isViewsUrl("VIEWS://ui/index.html")).toBe(true);
    expect(isViewsUrl("http://127.0.0.1:8788/")).toBe(false);
    expect(isViewsUrl("https://example.com/views://")).toBe(false);
    expect(isViewsUrl("about:blank")).toBe(false);
    expect(isViewsUrl("")).toBe(false);
  });

  test("buildNavigationRules validates the proxy origin and orders rules", () => {
    expect(buildNavigationRules(false)).toEqual(["^*"]);
    expect(buildNavigationRules(true)).toEqual(["^*", `${VIEWS_SCHEME}*`]);
    expect(buildNavigationRules(false, "http://127.0.0.1:5000")).toEqual(["^*", "http://127.0.0.1:5000/*"]);
    expect(buildNavigationRules(true, "http://127.0.0.1:5000")).toEqual([
      "^*",
      `${VIEWS_SCHEME}*`,
      "http://127.0.0.1:5000/*",
    ]);
    expect(() => buildNavigationRules(false, "http://127.0.0.1:5000/path")).toThrow(/exact origin/);
    expect(() => buildNavigationRules(false, "not a url")).toThrow(/Invalid proxy origin/);
  });
});

describe("main window frame defaults", () => {
  test("keeps hiddenInset chrome, default traffic-light offset and background", () => {
    const opts = buildMainWindowOptions({ config: CONFIG, url: "views://ui/index.html" });

    expect(opts.title).toBe("Acme");
    expect(opts.titleBarStyle).toBe("hiddenInset");
    expect(opts.trafficLightOffset).toEqual({ x: 10, y: 10 });
    expect(opts.frame).toEqual({ width: 1000, height: 700 });
    expect(opts.activate).toBe(true);
    expect(opts.backgroundColor).toMatch(/^#[0-9A-F]{6}$/);
    // Without this the title bar's lane doesn't move the window.
    expect(opts.sandbox).toBe(false);
  });

  test("honors explicit bounds above the minimum and falls back below it", () => {
    const sized = buildMainWindowOptions({
      config: CONFIG,
      url: "views://ui/index.html",
      bounds: { x: 12, y: 24, width: 1280, height: 800 },
    });
    expect(sized.frame).toEqual({ width: 1280, height: 800, x: 12, y: 24 });

    const tooSmall = buildMainWindowOptions({
      config: CONFIG,
      url: "views://ui/index.html",
      bounds: { width: 100, height: 100 },
    });
    expect(tooSmall.frame).toEqual({ width: 1000, height: 700 });
  });
});

describe("app menu template (Cmd+Q and friends)", () => {
  type Item = { label?: string; role?: string; action?: string; accelerator?: string; type?: string; submenu?: Item[] };
  const find = (items: Item[], match: (i: Item) => boolean): Item | undefined => {
    for (const item of items) {
      if (match(item)) return item;
      if (item.submenu) {
        const hit = find(item.submenu, match);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  const menu = buildAppMenuTemplate("Acme") as unknown as Item[];

  test("Quit carries an explicit Cmd+Q accelerator and a host action (roles do not auto-bind quit)", () => {
    const quit = find(menu, (i) => i.action === APP_MENU_ACTIONS.quit);
    expect(quit).toBeDefined();
    expect(quit!.label).toBe("Quit Acme");
    expect(quit!.accelerator).toBe("CommandOrControl+Q");
    expect(quit!.role).toBeUndefined();
    // No bare `role: "quit"` item remains (Electrobun 2.0.8 never binds it).
    expect(find(menu, (i) => i.role === "quit")).toBeUndefined();
  });

  test("Hide, Hide Others, Minimize, Close Window, Reload and Full Screen carry explicit accelerators", () => {
    expect(find(menu, (i) => i.role === "hide")?.accelerator).toBe("CommandOrControl+H");
    expect(find(menu, (i) => i.role === "hideOthers")?.accelerator).toBe("CommandOrControl+Option+H");
    expect(find(menu, (i) => i.role === "minimize")?.accelerator).toBe("CommandOrControl+M");
    expect(find(menu, (i) => i.role === "close")?.accelerator).toBe("CommandOrControl+W");
    expect(find(menu, (i) => i.role === "toggleFullScreen")?.accelerator).toBe("Control+Command+F");
    const reload = find(menu, (i) => i.action === APP_MENU_ACTIONS.reload);
    expect(reload?.accelerator).toBe("CommandOrControl+R");
    expect(reload?.role).toBeUndefined();
  });

  test("keeps the family menu order (app, Edit, View, Window) and native Edit roles", () => {
    expect(menu.map((m) => m.label)).toEqual(["Acme", "Edit", "View", "Window"]);
    for (const role of ["cut", "copy", "paste", "selectAll"]) {
      expect(find(menu, (i) => i.role === role)).toBeDefined();
    }
    expect(APP_MENU_ACCELERATORS.quit).toBe("CommandOrControl+Q");
  });
});
