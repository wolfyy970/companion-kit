import { afterEach, describe, expect, test } from "bun:test";
import { byCode, byRule, lintRepo, makeTempRepo } from "./helpers.js";
import type { TempRepo } from "./helpers.js";
import { ownVersion } from "../src/rules/kit.js";

const repos: TempRepo[] = [];
function repo(files: Record<string, string>): TempRepo {
  const r = makeTempRepo();
  repos.push(r);
  for (const [path, content] of Object.entries(files)) r.write(path, content);
  return r;
}
afterEach(() => {
  while (repos.length > 0) repos.pop()?.clean();
});
const hits = (code: string, files: Record<string, string>, options = {}) => byCode(lintRepo(repo(files).root, options), code);

describe("kit rule: the kit's own classes", () => {
  test("fails a stylesheet that changes them, in whatever way it selects them", () => {
    const css = [
      ".app .ck-rail { width: 300px; }",
      ".pane > .ck-settings__field { width: 100%; }",
      ".ck-shell__main:has(> .ck-topstrip) .head { padding: 0; }",
      '[class*="ck-rail"] { color: red; }',
      ":root { --rail-width: 300px; }",
    ];
    for (const line of css) expect(hits("kit-class", { "src/app.css": line })).toHaveLength(1);
  });

  test("fails a Tailwind variant and a rule written in a string", () => {
    expect(hits("kit-class", { "src/a.tsx": 'export const c = "[&_.ck-rail]:hidden";\n' })).toHaveLength(1);
    expect(hits("kit-class", { "src/a.tsx": "export const c = `\n.ck-rail { display: none }\n`;\n" })).toHaveLength(1);
  });

  test("leaves alone the app's own classes, the kit's measures where they are read, and a test that looks for a class", () => {
    const files = {
      "src/app.css": "/* over the .ck-rail */\n.stick-nav { width: var(--rail-width); }\n",
      "test/a.test.ts": 'document.querySelector(".ck-rail");\n',
    };
    expect(byRule(lintRepo(repo(files).root), "kit")).toEqual([]);
  });

  test("lets a real exception through only with its reason", () => {
    expect(hits("kit-class", { "a.css": "/* companion-lint-allow kit-class: this page is printed */\n.ck-rail { display: none; }\n" })).toEqual([]);
    expect(hits("kit-class", { "a.css": ".ck-rail { display: none; } /* companion-lint-allow kit-class: it is printed */\n" })).toEqual([]);
    expect(hits("kit-class", { "a.css": "/* companion-lint-allow kit-class: */\n.ck-rail { display: none; }\n" })).toHaveLength(1);
    expect(hits("kit-class", { "a.css": "/* companion-lint-allow kit-class: it is printed */\n.a { color: red; }\n.ck-rail { display: none; }\n" })).toHaveLength(1);
  });
});

describe("kit rule: a second Settings", () => {
  test("fails a place called Settings, as an object or through a helper", () => {
    expect(hits("own-settings", { "a.tsx": 'const nav = [{ id: "prefs", label: "Settings", icon: <Glyph icon={Gear} /> }];\n' })).toHaveLength(1);
    expect(hits("own-settings", { "a.tsx": 'item("settings", "Settings", settingsHref(base), Gear);\n' })).toHaveLength(1);
  });

  test("leaves alone a command, a section, and a button that says Settings", () => {
    const code = [
      'const command = { id: "x", group: "Go to", label: "Settings", icon: <Gear />, onSelect };',
      'const section = { label: "Settings", icon: Gear, pane: <p /> };',
      'const button = { label: "Settings", onClick };',
    ].join("\n");
    expect(hits("own-settings", { "a.tsx": code })).toEqual([]);
  });
});

describe("kit rule: one release", () => {
  const asks = (version: string, extra = "") => `{${extra}"dependencies": {"@companion/ui": "https://host.example/v${version}/companion-ui-${version}.tgz"}}`;

  test("fails a package.json that asks for another release than this check, wherever it is", () => {
    const found = hits("kit-version", { "web/package.json": asks("0.0.1") }, { ignorePaths: ["web/package.json"] });
    expect(found).toHaveLength(1);
    expect(found[0]!.file).toBe("web/package.json");
    expect(found[0]!.message).toContain("0.0.1");
  });

  test("passes the same release, a copy from this repository, and an exception with a reason", () => {
    const files = {
      "a/package.json": asks(ownVersion()),
      "b/package.json": '{"dependencies": {"@companion/ui": "workspace:*"}}',
      "c/package.json": asks("0.0.1", '"//": "companion-lint-allow kit-version: moves next week", '),
      "node_modules/x/package.json": asks("0.0.1"),
    };
    expect(hits("kit-version", files)).toEqual([]);
  });
});
