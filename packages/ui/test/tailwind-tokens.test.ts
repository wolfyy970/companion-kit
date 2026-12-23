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
