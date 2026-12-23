import { afterEach, describe, expect, test } from "bun:test";
import { byCode, byRule, lintRepo, makeTempRepo } from "./helpers.js";
import type { TempRepo } from "./helpers.js";

const repos: TempRepo[] = [];
function repo(): TempRepo {
  const r = makeTempRepo();
  repos.push(r);
  return r;
}

afterEach(() => {
  while (repos.length > 0) repos.pop()?.clean();
});

describe("tokens rule: raw color literals", () => {
  test("flags hex colors in CSS outside tokens.css", () => {
    const r = repo();
    r.write("src/app.css", ".card { color: #FF00AA; border-color: #123456; }\n");
    const result = lintRepo(r.root);
    const hits = byCode(result, "raw-hex-color");
    expect(hits.length).toBe(2);
    expect(hits[0]?.line).toBe(1);
    expect(hits.map((h) => h.snippet).join(" ")).toContain("#FF00AA");
  });

  test("flags 3, 4, 6 and 8 digit hex forms", () => {
    const r = repo();
    r.write("src/a.css", ".a { color: #abc; }\n.b { color: #abcd; }\n.c { color: #aabbcc; }\n.d { color: #aabbccdd; }\n");
    expect(byCode(lintRepo(r.root), "raw-hex-color").length).toBe(4);
  });

  test("does not flag id selectors or URL fragments that are not colors", () => {
    const r = repo();
    r.write("src/a.css", "#main-nav { color: var(--color-ink); }\n.link { background-image: url(icon.svg#a); }\n");
    expect(byCode(lintRepo(r.root), "raw-hex-color").length).toBe(0);
  });

  test("flags rgb(), rgba(), hsl(), oklch() in TSX", () => {
    const r = repo();
    r.write(
      "src/Widget.tsx",
      [
        "export function Widget() {",
        "  return <div style={{ color: \"rgb(255, 0, 0)\", background: \"rgba(0,0,0,0.5)\" }} />;",
        "}",
        "const a = \"hsl(210 50% 40%)\";",
        "const b = \"oklch(0.7 0.1 250)\";",
      ].join("\n"),
    );
    const hits = byCode(lintRepo(r.root), "raw-color-function");
    expect(hits.length).toBe(4);
    expect(hits.map((h) => h.snippet).join(" ")).toContain("oklch(");
  });

  test("flags color literals in TypeScript source and .js", () => {
    const r = repo();
    r.write("src/theme.ts", "export const accent = \"#3B82F6\";\n");
    r.write("src/legacy.js", "const c = 'hsl(0, 0%, 0%)';\n");
    expect(byCode(lintRepo(r.root), "raw-hex-color").length).toBe(1);
    expect(byCode(lintRepo(r.root), "raw-color-function").length).toBe(1);
  });

  test("allows raw colors inside tokens.css (allowedTokenFiles)", () => {
    const r = repo();
    r.write("packages/ui/src/tokens/tokens.css", ":root { --color-canvas: #0F1115; }\n");
    const result = lintRepo(r.root);
    expect(byRule(result, "tokens")).toEqual([]);
  });

  test("custom allowedTokenFiles replaces the default list", () => {
    const r = repo();
    r.write("src/palette.css", ":root { --color-canvas: #0F1115; }\n");
    r.write("src/other.css", ".card { color: #fff; }\n");
    const result = lintRepo(r.root, { allowedTokenFiles: ["palette.css"] });
    const hits = byCode(result, "raw-hex-color");
    expect(hits.length).toBe(1);
    expect(hits[0]?.file).toBe("src/other.css");
  });

  test("allows raw colors inside .icon vector assets", () => {
    const r = repo();
    r.write("assets/App.icon/Assets/logo.svg", "<svg fill=\"#ffffff\"></svg>");
    expect(byRule(lintRepo(r.root), "tokens")).toEqual([]);
  });

  test("ignoreColorFiles exempts a named file from the color literal check", () => {
    const r = repo();
    r.write("docs/snippets.css", ".x { color: #ff0000; }\n");
    expect(byRule(lintRepo(r.root), "tokens").length).toBe(1);
    expect(byRule(lintRepo(r.root, { ignoreColorFiles: ["docs/snippets.css"] }), "tokens")).toEqual([]);
  });

  test("block comments are masked so a hex in a comment is not flagged", () => {
    const r = repo();
    r.write("src/a.css", "/* legacy color #ff00ff */\n.card { color: var(--color-ink); }\n");
    expect(byRule(lintRepo(r.root), "tokens")).toEqual([]);
  });

  test("does not flag color tokens written as var(--color-*)", () => {
    const r = repo();
    r.write("src/a.css", ".x { color: var(--color-accent); background: var(--color-surface); }\n");
    expect(byRule(lintRepo(r.root), "tokens")).toEqual([]);
  });
});

describe("tokens rule: status token backgrounds", () => {
  test("flags --color-status-* used as background or background-color", () => {
    const r = repo();
    r.write(
      "src/Banner.css",
      ".ok { background: var(--color-status-ok); }\n.warn { background-color: var(--color-status-warn); }\n",
    );
    const hits = byCode(lintRepo(r.root), "status-token-background");
    expect(hits.length).toBe(2);
    expect(hits[0]?.line).toBe(1);
  });

  test("flags --ck-status-* used as background", () => {
    const r = repo();
    r.write("src/Banner.css", ".danger { background-color: var(--ck-status-danger); }\n");
    expect(byCode(lintRepo(r.root), "status-token-background").length).toBe(1);
  });

  test("flags JSX backgroundColor with a status token", () => {
    const r = repo();
    r.write(
      "src/Dot.tsx",
      "export const Dot = () => <span style={{ backgroundColor: \"var(--color-status-danger)\" }} />;\n",
    );
    expect(byCode(lintRepo(r.root), "status-token-background").length).toBe(1);
  });

  test("flags Tailwind arbitrary bg utility on a status token", () => {
    const r = repo();
    r.write("src/Dot.tsx", "export const Dot = () => <span className=\"bg-[var(--color-status-ok)]\" />;\n");
    expect(byCode(lintRepo(r.root), "status-token-background").length).toBe(1);
  });

  test("allows status tokens for color, border-color, fill and inline error text", () => {
    const r = repo();
    r.write(
      "src/Dot.css",
      ".dot { color: var(--color-status-ok); border-color: var(--color-status-danger); }\n.error { color: var(--color-status-danger); }\n",
    );
    expect(byCode(lintRepo(r.root), "status-token-background")).toEqual([]);
  });

  test("does not flag a background using a non-status token", () => {
    const r = repo();
    r.write("src/Card.css", ".card { background-color: var(--color-surface); }\n");
    expect(byRule(lintRepo(r.root), "tokens")).toEqual([]);
  });
});

describe("tokens rule: box-shadow", () => {
  test("flags box-shadow values that are not var(--shadow-modal) or none", () => {
    const r = repo();
    r.write(
      "src/Card.css",
      ".a { box-shadow: 0 2px 8px rgba(0,0,0,0.25); }\n.b { box-shadow: 0 0 0 2px blue; }\n",
    );
    const hits = byCode(lintRepo(r.root), "box-shadow-not-modal");
    expect(hits.length).toBeGreaterThanOrEqual(2);
    // The rgba() literal is itself a raw color literal, so both families may co-report.
    expect(hits.every((h) => h.rule === "tokens")).toBe(true);
  });

  test("allows box-shadow: var(--shadow-modal) and none", () => {
    const r = repo();
    r.write(
      "src/Modal.css",
      ".modal { box-shadow: var(--shadow-modal); }\n.flat { box-shadow: none; }\n",
    );
    expect(byRule(lintRepo(r.root), "tokens")).toEqual([]);
  });

  test("flags JSX boxShadow style values other than the modal token", () => {
    const r = repo();
    r.write("src/Card.tsx", "export const Card = () => <div style={{ boxShadow: \"0 4px 12px black\" }} />;\n");
    expect(byCode(lintRepo(r.root), "box-shadow-not-modal").length).toBe(1);
  });

  test("allows JSX boxShadow: 'var(--shadow-modal)'", () => {
    const r = repo();
    r.write("src/Card.tsx", "export const Card = () => <div style={{ boxShadow: \"var(--shadow-modal)\" }} />;\n");
    expect(byCode(lintRepo(r.root), "box-shadow-not-modal")).toEqual([]);
  });
});
