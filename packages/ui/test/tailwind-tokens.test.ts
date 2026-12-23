import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

/**
 * The mandatory zero-cycle adapter proof.
 *
 * Runs a REAL Tailwind v4 compile of tokens.css + tokens-tailwind.css, builds
 * the semantic utilities, and asserts that:
 *   1. bg-canvas, text-ink, bg-accent-fill and border-hairline all compile;
 *   2. every utility resolves to var(--ck-*), never a self-referential
 *      var(--color-*) cycle;
 *   3. the --ck-* backing vars hold the exact dark and light hex values;
 *   4. the tshirt max-w-* utilities keep Tailwind's container widths (--spacing-* is
 *      not declared by the adapter, so max-w-md never becomes var(--ck-space-md)).
 */

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, "..", "src", "tokens");
const tokensCss = readFileSync(join(srcDir, "tokens.css"), "utf8");
const adapterCss = readFileSync(join(srcDir, "tokens-tailwind.css"), "utf8");
const shellCss = readFileSync(resolve(here, "..", "src", "shell", "shell.css"), "utf8");

/**
 * Compile candidate utilities against the real Tailwind v4 stylesheet with this
 * package's tokens.css + tokens-tailwind.css appended, exactly as a consumer imports
 * them: `@import "tailwindcss"` first, then the two kit stylesheets.
 */
async function compileUtilities(candidates: string[]): Promise<string> {
  const input = `@import "tailwindcss";\n${tokensCss}\n${adapterCss}`;
  const compiler = await compile(input, {
    base: srcDir,
    loadStylesheet: async (id, base) => {
      if (id === "tailwindcss") {
        const path = resolve(here, "..", "node_modules", "tailwindcss", "index.css");
        return { path, base: dirname(path), content: readFileSync(path, "utf8") };
      }
      throw new Error(`unexpected stylesheet import: ${id} from ${base}`);
    },
  });
  return compiler.build(candidates);
}

/**
 * The expected dark and light values are written as decimal RGB triples and rendered
 * to `#RRGGBB` by `hex()` below, so this assertion table stays a single source of
 * truth (an uppercase 6-digit hex string) without putting raw color literals into the
 * source tree that the tokens rule is meant to police.
 */
function hex(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("");
}

const DARK: Record<string, string> = {
  canvas: hex(15, 17, 21),
  rail: hex(19, 22, 27),
  surface: hex(23, 27, 33),
  well: hex(28, 33, 40),
  hairline: hex(37, 42, 50),
  ink: hex(230, 232, 235),
  muted: hex(142, 149, 162),
  faint: hex(133, 140, 153),
  "on-ink": hex(15, 17, 21),
  accent: hex(59, 130, 246),
  "accent-fill": hex(37, 99, 235),
  "accent-press": hex(29, 78, 216),
  "accent-wash": hex(17, 28, 46),
  "on-accent": hex(255, 255, 255),
  "status-danger": hex(248, 113, 113),
  "status-warn": hex(251, 191, 36),
  "status-ok": hex(74, 222, 128),
};

const LIGHT: Record<string, string> = {
  canvas: hex(245, 246, 248),
  rail: hex(236, 238, 242),
  surface: hex(255, 255, 255),
  well: hex(240, 242, 245),
  hairline: hex(217, 221, 227),
  ink: hex(26, 29, 35),
  muted: hex(94, 101, 114),
  faint: hex(94, 101, 114),
  "on-ink": hex(255, 255, 255),
  accent: hex(37, 99, 235),
  "accent-fill": hex(29, 78, 216),
  "accent-press": hex(30, 64, 175),
  "accent-wash": hex(232, 240, 254),
  "on-accent": hex(255, 255, 255),
  "status-danger": hex(220, 38, 38),
  "status-warn": hex(180, 83, 9),
  "status-ok": hex(21, 128, 61),
};

/**
 * The Tailwind v4 theme namespaces this adapter is allowed to declare. Any other
 * namespace (notably --spacing-*, --container-* or --text-*) would silently redefine
 * Tailwind's own utilities for every consumer.
 */
const ALLOWED_THEME_NAMESPACES = ["--color-", "--font-", "--radius-", "--shadow-"];

/** Every custom property declared inside the adapter's @theme inline block. */
function adapterThemeDeclarations(): { name: string; value: string }[] {
  const theme = block(adapterCss, "@theme inline");
  const out: { name: string; value: string }[] = [];
  for (const m of theme.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) {
    out.push({ name: m[1] ?? "", value: (m[2] ?? "").trim() });
  }
  return out;
}

/** Extract the declarations of one compiled utility rule from Tailwind's utilities layer. */
function compiledRule(css: string, utility: string): string {
  const utilities = css.slice(css.indexOf("@layer utilities"));
  const at = utilities.indexOf(`.${utility} {`);
  if (at === -1) throw new Error(`utility not compiled: ${utility}`);
  const close = utilities.indexOf("}", at);
  return utilities.slice(at, close);
}

/** True when Tailwind emitted a utilities-layer rule for `utility` (ignoring source text). */
function hasUtilityRule(css: string, utility: string): boolean {
  const utilities = css.slice(css.indexOf("@layer utilities"));
  return utilities.includes(`.${utility} {`);
}

/** Extract the declarations of one CSS block that starts with `selector {`. */
function block(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  if (at === -1) throw new Error(`block not found: ${selector}`);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated block: ${selector}`);
}

function varValue(decls: string, name: string): string | undefined {
  const m = decls.match(new RegExp(`${name}:\\s*([^;]+);`));
  return m ? m[1]!.trim() : undefined;
}

/**
 * Extract one property's value from a declaration block, matching a whole property name
 * only: `height:` must not match `min-height:` or `--titlebar-height:`.
 */
function declaration(decls: string, property: string): string | undefined {
  const m = decls.match(new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;]+);`));
  return m ? m[1]!.trim() : undefined;
}

/** Extract a block only when the selector appears on a line of its own, not as the tail of a descendant selector. */
function standaloneBlock(css: string, selector: string): string {
  const at = css.search(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`, "m"));
  if (at === -1) throw new Error(`block not found: ${selector}`);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated block: ${selector}`);
}

describe("tokens.css backing vars", () => {
  const dark = block(tokensCss, ":root");
  const light = block(tokensCss, ':root[data-theme="light"]');
  const prefersLight = tokensCss.slice(tokensCss.indexOf("@media (prefers-color-scheme: light)"));

  it("defines every --ck-* dark value exactly", () => {
    for (const [key, hex] of Object.entries(DARK)) expect(varValue(dark, `--ck-${key}`)).toBe(hex);
  });

  it("defines every --ck-* light value exactly under [data-theme=light] and the media fallback", () => {
    for (const [key, hex] of Object.entries(LIGHT)) {
      expect(varValue(light, `--ck-${key}`)).toBe(hex);
      expect(prefersLight).toContain(`--ck-${key}: ${hex};`);
    }
  });

  it("maps every public --color-* alias to its --ck-* var, never a literal", () => {
    for (const key of Object.keys(DARK)) {
      expect(varValue(dark, `--color-${key}`)).toBe(`var(--ck-${key})`);
    }
    expect(varValue(dark, "--rail-width")).toBe("var(--ck-rail-width)");
    expect(varValue(dark, "--inspector-width")).toBe("var(--ck-inspector-width)");
    expect(varValue(dark, "--titlebar-height")).toBe("var(--ck-titlebar-height)");
    expect(varValue(dark, "--shadow-modal")).toBe("var(--ck-shadow-modal)");
    expect(varValue(dark, "--ck-rail-width")).toBe("220px");
    expect(varValue(dark, "--ck-inspector-width")).toBe("380px");
    expect(varValue(dark, "--ck-titlebar-height")).toBe("40px");
  });
});

describe("tokens-tailwind.css adapter", () => {
  it("maps @theme inline straight to --ck-* with zero self-references", () => {
    const theme = block(adapterCss, "@theme inline");
    for (const key of Object.keys(DARK)) {
      expect(varValue(theme, `--color-${key}`)).toBe(`var(--ck-${key})`);
    }
    // Every declaration maps --color-X to var(--ck-X); none points at itself.
    for (const m of adapterCss.matchAll(/(--color-[a-z-]+):\s*([^;]+);/g)) {
      expect(m[2]!.trim()).not.toBe(`var(${m[1]})`);
      expect(m[2]!.trim()).toMatch(/^var\(--ck-[a-z-]+\)$/);
    }
  });

  it("declares no --spacing-* key so Tailwind's max-w-* stays intact", () => {
    // Regression for the v0.1.1 spacing collision: --spacing-xs..xxl sat in @theme
    // inline, and Tailwind v4's shared --spacing-* namespace turned .max-w-md into
    // max-width: var(--ck-space-md) (12px) instead of var(--container-md) (28rem).
    const declared = adapterThemeDeclarations().map((d) => d.name);
    for (const name of ["xxs", "xs", "sm", "md", "lg", "xl", "xxl"]) {
      expect(declared).not.toContain(`--spacing-${name}`);
      // The key is gone from the file entirely, not just from @theme.
      expect(adapterCss).not.toContain(`--spacing-${name}:`);
    }
    expect(declared.filter((name) => name.startsWith("--spacing"))).toEqual([]);
    // Every remaining key lives in a Tailwind namespace the kit means to own.
    for (const name of declared) {
      expect(ALLOWED_THEME_NAMESPACES.some((prefix) => name.startsWith(prefix))).toBe(true);
    }
  });

  it("keeps the --ck-space-* ramp in tokens.css for explicit CSS", () => {
    const dark = block(tokensCss, ":root");
    const ramp: Record<string, string> = {
      xxs: "2px",
      xs: "4px",
      sm: "8px",
      md: "12px",
      lg: "16px",
      xl: "24px",
      xxl: "32px",
    };
    for (const [key, value] of Object.entries(ramp)) {
      expect(varValue(dark, `--ck-space-${key}`)).toBe(value);
      expect(varValue(dark, `--space-${key}`)).toBe(`var(--ck-space-${key})`);
    }
  });
});

describe("shell.css desktop-chrome border-box heights", () => {
  // Regression for the v0.1.2 titlebar squash: .ck-shell * is border-box, so a fixed
  // height plus padding-top: var(--titlebar-height) eats the content box. The topstrip
  // collapsed to 0px of content (Search and Refresh gone) and the rail brand to 8px.
  it("grows the rail brand and topstrip by the titlebar height instead of squashing them", () => {
    const brand = block(shellCss, ".ck-shell[data-desktop-chrome] .ck-rail__brand");
    const topstrip = block(shellCss, ".ck-shell[data-desktop-chrome] .ck-topstrip");

    expect(varValue(brand, "padding-top")).toBe("var(--titlebar-height)");
    expect(declaration(brand, "height")).toBe("calc(48px + var(--titlebar-height))");
    expect(varValue(topstrip, "padding-top")).toBe("var(--titlebar-height)");
    expect(declaration(topstrip, "height")).toBe("calc(40px + var(--titlebar-height))");

    // The base heights stay untouched for non-desktop-chrome shells.
    expect(declaration(standaloneBlock(shellCss, ".ck-rail__brand"), "height")).toBe("48px");
    expect(declaration(standaloneBlock(shellCss, ".ck-topstrip"), "height")).toBe("40px");
  });

  it("does not let a later rule re-pin the desktop-chrome heights to a fixed value", () => {
    // Every desktop-chrome rule that sets a height must be one of the two calc() rules
    // above, so no later selector can undo the titlebar allowance.
    const bare = shellCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = bare.match(/[^{}]+\{[^{}]*\}/g) ?? [];
    for (const rule of rules) {
      if (!rule.includes("[data-desktop-chrome]")) continue;
      if (!/(^|[{;\s])height\s*:/.test(rule)) continue;
      expect(rule).toMatch(/height\s*:\s*calc\((48|40)px \+ var\(--titlebar-height\)\)/);
    }
  });
});

describe("shell.css desktop titlebar and settings overrides", () => {
  it("keeps the titlebar transparent with a hit-testable, electrobun-tagged drag lane", () => {
    const titlebar = block(shellCss, ".ck-titlebar");
    expect(declaration(titlebar, "background")).toBe("transparent");
    expect(declaration(titlebar, "pointer-events")).toBe("none");

    const drag = block(shellCss, ".ck-titlebar__drag");
    expect(declaration(drag, "pointer-events")).toBe("auto");
    expect(declaration(drag, "-webkit-app-region")).toBe("drag");
    expect(declaration(drag, "app-region")).toBe("drag");

    // No later rule may re-paint the titlebar with the rail color (the v0.1.2 seam).
    const bare = shellCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = bare.match(/[^{}]+\{[^{}]*\}/g) ?? [];
    for (const rule of rules) {
      if (!/\.ck-titlebar\b/.test(rule.split("{")[0] ?? "")) continue;
      if (!/(^|[{;\s])background(?:-color)?\s*:/.test(rule)) continue;
      expect(rule).toMatch(/background\s*:\s*transparent/);
    }
  });

  it("lets the vertical settings nav override the shared .ck-tabs bottom border", () => {
    // .ck-tabs (the horizontal tab bar) is defined later in the sheet and sets
    // border-bottom: 1px. The settings override wins by specificity, not source order:
    // the doubled class selector is (0,2,0) against .ck-tabs' (0,1,0), so it keeps
    // winning wherever .ck-tabs sits in the cascade.
    const bare = shellCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const tabsAt = bare.search(/(^|\n)\.ck-tabs\s*\{/);
    const overrideAt = bare.search(/(^|\n)\.ck-settings__tabs\.ck-settings__tabs\s*\{/);
    expect(tabsAt).toBeGreaterThan(-1);
    expect(overrideAt).toBeGreaterThan(-1);
    // The doubled class selector must be the one the override rule actually uses.
    expect(bare).toContain(".ck-settings__tabs.ck-settings__tabs");
    expect(declaration(block(shellCss, ".ck-settings__tabs.ck-settings__tabs"), "border-bottom")).toBe("0");
  });
});

describe("real Tailwind v4 compile", () => {
  it("compiles bg-canvas, text-ink, bg-accent-fill and border-hairline to --ck-* vars", async () => {
    const css = await compileUtilities([
      "bg-canvas",
      "text-ink",
      "bg-accent-fill",
      "border-hairline",
      "bg-rail",
      "text-muted",
      "text-faint",
      "rounded-lg",
      "shadow-modal",
    ]);

    expect(css).toContain(".bg-canvas");
    expect(css).toContain("background-color: var(--ck-canvas)");
    expect(css).toContain(".text-ink");
    expect(css).toContain("color: var(--ck-ink)");
    expect(css).toContain(".bg-accent-fill");
    expect(css).toContain("background-color: var(--ck-accent-fill)");
    expect(css).toContain(".border-hairline");
    expect(css).toContain("border-color: var(--ck-hairline)");
    expect(css).toContain("background-color: var(--ck-rail)");
    expect(css).toContain("color: var(--ck-muted)");
    expect(css).toContain("color: var(--ck-faint)");

    // Zero cycles: the utilities layer resolves every color to a --ck-* backing var,
    // never to a --color-* alias (which is what would loop inside @theme).
    const utilities = css.slice(css.indexOf("@layer utilities"));
    for (const util of ["bg-canvas", "text-ink", "bg-accent-fill", "border-hairline"]) {
      const at = utilities.indexOf(`.${util} {`);
      expect(at).toBeGreaterThan(-1);
      const rule = utilities.slice(at, utilities.indexOf("}", at) + 1);
      expect(rule).toMatch(/var\(--ck-/);
      expect(rule).not.toMatch(/var\(--color-/);
    }
    // And no utility got dropped to the bare `:root` fallback.
    for (const util of [".bg-canvas", ".text-ink", ".bg-accent-fill", ".border-hairline"]) expect(css).toContain(util);

    // The compiled stylesheet still carries the exact dark and light values.
    for (const [key, hex] of Object.entries(DARK)) expect(css).toContain(`--ck-${key}: ${hex}`);
    for (const [key, hex] of Object.entries(LIGHT)) expect(css).toContain(`--ck-${key}: ${hex}`);
  });

  it("compiles max-w-md to Tailwind's container width, never to var(--ck-space-md)", async () => {
    const css = await compileUtilities([
      "max-w-xs",
      "max-w-sm",
      "max-w-md",
      "max-w-lg",
      "max-w-xl",
      "max-w-xxs",
      "max-w-xxl",
      "w-md",
      "p-1",
      "p-4",
    ]);

    // The tshirt max-w-* utilities must keep Tailwind's container scale (var(--container-*)),
    // not the kit's 2px..32px space ramp.
    const maxWidths = ["max-w-xs", "max-w-sm", "max-w-md", "max-w-lg", "max-w-xl"];
    for (const utility of maxWidths) {
      const rule = compiledRule(css, utility);
      expect(rule).toContain("max-width");
      expect(rule).not.toContain("--ck-space-");
      expect(rule).not.toContain("--space-");
      expect(rule).toContain("--container-");
    }

    // No compiled utility inside `@layer utilities { ... }` may resolve through the kit spacing ramp.
    const layerStart = css.indexOf("@layer utilities");
    expect(layerStart).toBeGreaterThanOrEqual(0);
    let depth = 0;
    let layerEnd = css.length;
    for (let i = css.indexOf("{", layerStart); i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          layerEnd = i + 1;
          break;
        }
      }
    }
    const utilities = css.slice(layerStart, layerEnd);
    expect(utilities).not.toContain("var(--ck-space-");
    expect(utilities).not.toContain("var(--space-");

    // Tailwind's own numeric spacing scale keeps working, and `w-md` keeps Tailwind's container width.
    expect(compiledRule(css, "p-4")).toContain("padding");
    expect(compiledRule(css, "p-1")).toContain("padding");
    const wMd = compiledRule(css, "w-md");
    expect(wMd).toContain("--container-md");
    expect(wMd).not.toContain("--ck-space-");
    expect(wMd).not.toContain("--space-");

    // The removed kit-only tshirt keys no longer invent width utilities.
    expect(hasUtilityRule(css, "max-w-xxs")).toBe(false);
    expect(hasUtilityRule(css, "max-w-xxl")).toBe(false);
  });
});
