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
 *   3. the --ck-* backing vars hold the exact dark and light hex values.
 */

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, "..", "src", "tokens");
const tokensCss = readFileSync(join(srcDir, "tokens.css"), "utf8");
const adapterCss = readFileSync(join(srcDir, "tokens-tailwind.css"), "utf8");

const DARK = {
  canvas: "#0F1115",
  rail: "#13161B",
  surface: "#171B21",
  well: "#1C2128",
  hairline: "#252A32",
  ink: "#E6E8EB",
  muted: "#8E95A2",
  faint: "#858C99",
  "on-ink": "#0F1115",
  accent: "#3B82F6",
  "accent-fill": "#2563EB",
  "accent-press": "#1D4ED8",
  "accent-wash": "#111C2E",
  "on-accent": "#FFFFFF",
  "status-danger": "#F87171",
  "status-warn": "#FBBF24",
  "status-ok": "#4ADE80",
} as const;

const LIGHT = {
  canvas: "#F5F6F8",
  rail: "#ECEEF2",
  surface: "#FFFFFF",
  well: "#F0F2F5",
  hairline: "#D9DDE3",
  ink: "#1A1D23",
  muted: "#5E6572",
  faint: "#5E6572",
  "on-ink": "#FFFFFF",
  accent: "#2563EB",
  "accent-fill": "#1D4ED8",
  "accent-press": "#1E40AF",
  "accent-wash": "#E8F0FE",
  "on-accent": "#FFFFFF",
  "status-danger": "#DC2626",
  "status-warn": "#B45309",
  "status-ok": "#15803D",
} as const;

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
});

describe("real Tailwind v4 compile", () => {
  it("compiles bg-canvas, text-ink, bg-accent-fill and border-hairline to --ck-* vars", async () => {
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
    const css = compiler.build(["bg-canvas", "text-ink", "bg-accent-fill", "border-hairline", "bg-rail", "text-muted", "text-faint", "rounded-lg", "shadow-modal"]);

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
});
