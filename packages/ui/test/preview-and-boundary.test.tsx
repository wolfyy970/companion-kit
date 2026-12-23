import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { PreviewHarness, PREVIEW_SCENARIOS, PREVIEW_VIEWPORTS, previewWidthFor } from "../src/preview/PreviewHarness";
import { createCompanionColorScheme } from "../src/tokens/color-scheme";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const src = join(pkgRoot, "src");

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const sourceFiles = walk(src);

describe("PreviewHarness", () => {
  it("covers the eight deterministic scenarios and three viewports", () => {
    expect([...PREVIEW_SCENARIOS]).toEqual(["populated", "empty", "loading", "offline", "auth", "error", "conversation", "settings"]);
    expect(PREVIEW_VIEWPORTS.map((v) => [v.id, v.width])).toEqual([["desktop", 1360], ["compact", 900], ["phone", 375]]);
    expect(previewWidthFor("phone")).toBe(375);
  });

  it("renders each scenario inside the shell with the floating toolbar", () => {
    for (const state of PREVIEW_SCENARIOS) {
      const html = renderToStaticMarkup(<PreviewHarness scenario={state} />);
      expect(html).toContain("ck-preview");
      expect(html).toContain(`data-scenario="${state}"`);
      expect(html).toContain("ck-preview__bar");
      expect(html).toContain('aria-label="Scenario"');
    }
  });

  it("maps honest connection states per scenario", () => {
    expect(renderToStaticMarkup(<PreviewHarness scenario="offline" />)).toContain('data-state="offline"');
    expect(renderToStaticMarkup(<PreviewHarness scenario="auth" />)).toContain("Sign in needed");
    expect(renderToStaticMarkup(<PreviewHarness scenario="loading" />)).toContain('data-state="unknown"');
    const error = renderToStaticMarkup(<PreviewHarness scenario="error" />);
    expect(text(error)).toContain("could not read");
    expect(error).toContain('role="alert"');
  });

  it("settings scenario renders the five-section shell; conversation renders the board", () => {
    const settings = renderToStaticMarkup(<PreviewHarness scenario="settings" />);
    expect(text(settings)).toContain("Server & Connection");
    expect(text(settings)).toContain("Desktop & Alerts");
    const conv = renderToStaticMarkup(<PreviewHarness scenario="conversation" />);
    expect(text(conv)).toContain("Conversations");
    expect(text(conv)).toContain("Needs you");
  });

  it("overlayOnly skips the shell chrome and renders scenario content plus the toolbar", () => {
    const html = renderToStaticMarkup(<PreviewHarness scenario="populated" overlayOnly />);
    expect(html).toContain("ck-preview");
    expect(html).toContain("ck-preview__overlay");
    expect(html).toContain('data-mode="overlay"');
    expect(html).not.toContain("ck-shell");
    expect(html).not.toContain("ck-rail");
    expect(html).not.toContain("ck-titlebar");
    expect(html).not.toContain("ck-topbar");
    expect(html).toContain("ck-preview__bar");
    expect(text(html)).toContain("Overview");
    // The default mode still renders the full shell.
    expect(renderToStaticMarkup(<PreviewHarness scenario="populated" />)).toContain("ck-shell");
  });

  it("lets the host override scenario content and hide the toolbar", () => {
    const html = renderToStaticMarkup(<PreviewHarness scenario="empty" hideToolbar renderScenario={() => <p>Custom empty</p>} />);
    expect(text(html)).toContain("Custom empty");
    expect(html).not.toContain("ck-preview__bar");
  });
});

describe("createCompanionColorScheme", () => {
  function fakeDocument() {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const el = {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => attrs.delete(k),
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
    };
    return { el, attrs, classes };
  }

  function withFakeWindow<T>(prefersLight: boolean, fn: (doc: ReturnType<typeof fakeDocument>, store: Map<string, string>) => T): T {
    const { el, attrs, classes } = fakeDocument();
    const store = new Map<string, string>();
    const listeners: Array<() => void> = [];
    const g = globalThis as unknown as Record<string, unknown>;
    // Snapshot presence as well as value: a key this environment never had must be
    // deleted again, not restored as an own `undefined` property. A leftover
    // `window` or `document` makes `typeof window !== "undefined"` true in other
    // test files, which flips `@ui-sdk/core`'s cached `isBrowser` and takes the
    // popup layer down a DOM path this environment cannot support.
    const hadWindow = Object.prototype.hasOwnProperty.call(g, "window");
    const hadDocument = Object.prototype.hasOwnProperty.call(g, "document");
    const prevWindow = g.window;
    const prevDocument = g.document;
    g.window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
      matchMedia: () => ({
        matches: prefersLight,
        media: "(prefers-color-scheme: light)",
        addEventListener: (_e: string, cb: () => void) => listeners.push(cb),
        removeEventListener: () => undefined,
      }),
    };
    g.document = { documentElement: el };
    try {
      const result = fn({ el, attrs, classes }, store);
      return result;
    } finally {
      if (hadDocument) g.document = prevDocument;
      else delete g.document;
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
    }
  }

  it("defaults to dark when the OS is dark and writes data-theme", () => {
    withFakeWindow(false, ({ attrs }) => {
      const cs = createCompanionColorScheme({ storageKey: null });
      expect(cs.getPreference()).toBe("system");
      expect(cs.getResolved()).toBe("dark");
      expect(attrs.get("data-theme")).toBe("dark");
      cs.dispose();
      expect(attrs.has("data-theme")).toBe(false);
    });
  });

  it("follows a light OS preference under system and flips on setPreference", () => {
    withFakeWindow(true, ({ attrs, classes }, store) => {
      const cs = createCompanionColorScheme({ syncDarkClass: true, storageKey: "ck.theme" });
      expect(attrs.get("data-theme")).toBe("light");
      expect(classes.has("dark")).toBe(false);
      cs.setPreference("dark");
      expect(attrs.get("data-theme")).toBe("dark");
      expect(classes.has("dark")).toBe(true);
      expect(store.get("ck.theme")).toBe("dark");
      cs.setPreference("light");
      expect(attrs.get("data-theme")).toBe("light");
      expect(classes.has("dark")).toBe(false);
      cs.dispose();
    });
  });
});

describe("transport and hygiene boundary", () => {
  const code = sourceFiles.filter((f) => [".ts", ".tsx", ".css"].includes(extname(f)));
  const tsx = sourceFiles.filter((f) => [".ts", ".tsx"].includes(extname(f)));

  it("has zero electrobun imports and zero fetch( calls anywhere in packages/ui/src", () => {
    for (const file of tsx) {
      const body = readFileSync(file, "utf8");
      expect(body).not.toMatch(/from\s+["']electrobun/);
      expect(body).not.toMatch(/import\(\s*["']electrobun/);
      expect(body).not.toMatch(/\bfetch\s*\(/);
      expect(body).not.toMatch(/XMLHttpRequest|WebSocket\s*\(/);
    }
  });

  it("uses zero lucide-react, zero Affect UI Pro components, zero sibling-app names", () => {
    for (const file of code) {
      const body = readFileSync(file, "utf8");
      const stripped = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
      expect(stripped).not.toMatch(/lucide-react/);
      // Banned Pro component spellings are assembled from parts so this test file does not
      // itself contain a bare Pro component literal (companion-lint self-lint).
      const proSpellings = new RegExp(["app", "command", "setup"].map((p, i) => `${p}-${["shell", "menu", "guide"][i]}`).join("|") + "|" + ["kan", "ban"].join(""), "i");
      expect(stripped).not.toMatch(proSpellings);
      expect(stripped).not.toMatch(/@affect\/ui-pro|affect-ui-pro/i);
      // Sibling app names are assembled from parts so this test file never carries a literal.
      const siblingNames = [
        ["clear", "way"].join(""),
        ["watch", "tower"].join(""),
        ["mail", "kit"].join(""),
        ["at", "las"].join("") + "(?!\\.example)",
      ].join("|");
      expect(body).not.toMatch(new RegExp(siblingNames, "i"));
    }
  });

  it("has no Unicode em/en dashes in code or CSS", () => {
    for (const file of code) {
      const body = readFileSync(file, "utf8");
      // Built from code points so this test file itself carries no dash glyphs.
      expect(body.includes(String.fromCharCode(0x2014))).toBe(false);
      expect(body.includes(String.fromCharCode(0x2013))).toBe(false);
    }
  });

  it("uses zero raw hex/rgb/hsl/oklch literals outside tokens.css", () => {
    for (const file of code) {
      if (file.endsWith(join("tokens", "tokens.css"))) continue;
      const body = readFileSync(file, "utf8");
      // Strip comments so a sentence mentioning a token name is not a hit.
      const stripped = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
      expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(stripped).not.toMatch(/\brgba?\(/);
      expect(stripped).not.toMatch(/\bhsla?\(/);
      expect(stripped).not.toMatch(/\boklch\(/);
    }
  });

  it("uses only var(--shadow-modal) for box-shadow, never a raw shadow", () => {
    for (const file of code) {
      if (!file.endsWith(".css")) continue;
      const body = readFileSync(file, "utf8");
      const shadowRe = new RegExp(["box", "shadow"].join("-") + ":\\s*([^;]+);", "g");
      const shadows = [...body.matchAll(shadowRe)].map((m) => m[1]!.trim());
      for (const s of shadows) expect(s === "var(--shadow-modal)" || s === "none").toBe(true);
    }
  });

  /** Parse a stylesheet into selector -> own declarations (only top-level-ish rules). */
  function rules(css: string): Array<{ selector: string; body: string }> {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const out: Array<{ selector: string; body: string }> = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(bare))) out.push({ selector: m[1]!.trim(), body: m[2]! });
    return out;
  }

  it("never uses a status token as a background on cards, buttons, pills, tracks or banners", () => {
    for (const file of code) {
      if (!file.endsWith(".css")) continue;
      const all = rules(readFileSync(file, "utf8"));
      all.forEach((rule, i) => {
        const bg = /background(?:-color)?:\s*([^;]+);/.exec(rule.body);
        if (!bg || !bg[1]!.includes("--color-status-")) return;
        // Surgical only: a 6-8px dot or marker may fill with a status color.
        const size = /(?:^|;|\s)(width|height):\s*[678]px/.exec(rule.body);
        const prev = all[i - 1];
        const prevSize = prev && /(::before|::after)/.test(prev.selector) ? /(?:^|;|\s)(width|height):\s*[678]px/.exec(prev.body) : null;
        const isDot = /(\.ck-dot|\.ck-banner__dot|\.conv-mark|\.conv-status__mark)|(::before|::after)/.test(rule.selector);
        if (!(isDot || size || prevSize)) throw new Error(`status background outside a 6-8px dot: ${file} :: ${rule.selector} => ${bg[1]}`);
      });
    }
  });

  it("prints the exact banner in compiled source via var(--color-*) tokens", () => {
    const css = readFileSync(join(src, "shell", "shell.css"), "utf8");
    expect(css).toContain("var(--color-canvas)");
    expect(css).toContain("var(--color-accent-fill)");
    expect(css).toContain("var(--color-hairline)");
  });
});
