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

const UI_FILE = "packages/ui/src/shell/AppShell.tsx";
const UI_TS = "packages/ui/src/shell/AppShell.ts";

describe("transport-boundary rule: electrobun imports under uiRoots", () => {
  test("flags a static electrobun import under packages/ui/src", () => {
    const r = repo();
    r.write(UI_TS, "import { BrowserView } from \"electrobun\";\nexport const x = BrowserView;\n");
    const hits = byCode(lintRepo(r.root), "forbidden-transport-import");
    expect(hits.length).toBe(1);
    expect(hits[0]?.rule).toBe("transport-boundary");
    expect(hits[0]?.file).toBe(UI_TS);
  });

  test("flags side-effect, deep-path, dynamic import and require of electrobun", () => {
    const r = repo();
    r.write("packages/ui/src/a.ts", "import \"electrobun\";\n");
    r.write("packages/ui/src/b.ts", "import x from \"electrobun/bun\";\n");
    r.write("packages/ui/src/c.ts", "const m = await import(\"electrobun\");\n");
    r.write("packages/ui/src/d.ts", "const m = require('electrobun');\n");
    expect(byCode(lintRepo(r.root), "forbidden-transport-import").length).toBe(4);
  });

  test("allows electrobun imports outside the uiRoots (e.g. packages/desktop)", () => {
    const r = repo();
    r.write("packages/desktop/src/host/window.ts", "import { BrowserWindow } from \"electrobun\";\nexport const w = BrowserWindow;\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
  });

  test("custom uiRoots changes which directories are protected", () => {
    const r = repo();
    r.write("apps/web/src/App.tsx", "import { x } from \"electrobun\";\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
    const withRoot = lintRepo(r.root, { uiRoots: ["apps/web/src"] });
    expect(byCode(withRoot, "forbidden-transport-import").length).toBe(1);
  });

  test("a filename that merely contains electrobun is not flagged", () => {
    const r = repo();
    r.write(UI_TS, "export const electrobunAdapter = null;\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
  });
});

describe("transport-boundary rule: global fetch under uiRoots", () => {
  test("flags a direct global fetch( call", () => {
    const r = repo();
    r.write(UI_TS, "export async function load() { return fetch(\"/api/topics\"); }\n");
    const hits = byCode(lintRepo(r.root), "forbidden-transport-global");
    expect(hits.length).toBe(1);
    expect(hits[0]?.message).toContain("fetch(");
  });

  test("flags fetch( with whitespace before the paren and inside arrow bodies", () => {
    const r = repo();
    r.write(UI_TS, "const go = () => fetch ('/api/x');\n");
    expect(byCode(lintRepo(r.root), "forbidden-transport-global").length).toBe(1);
  });

  test("does not flag method calls like client.fetch( or adapter.fetchData(", () => {
    const r = repo();
    r.write(UI_TS, "client.fetch(\"/x\");\nconst y = adapter.fetchData();\nconst z = window.fetch;\n");
    expect(byCode(lintRepo(r.root), "forbidden-transport-global")).toEqual([]);
  });

  test("does not flag a fetch call outside the uiRoots", () => {
    const r = repo();
    r.write("packages/desktop/src/host/update-check.ts", "export const go = () => fetch(\"https://example.com\");\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
  });

  test("a comment mentioning fetch( is not flagged", () => {
    const r = repo();
    r.write(UI_TS, "/* never call fetch( here */\nexport const ok = true;\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
  });

  test("custom forbiddenTransportGlobals lets a repo ban another global", () => {
    const r = repo();
    r.write(UI_TS, "export const ws = new XMLHttpRequest();\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
    const custom = lintRepo(r.root, { forbiddenTransportGlobals: ["XMLHttpRequest"] });
    expect(byCode(custom, "forbidden-transport-global").length).toBe(1);
  });

  test("does not scan CSS or markdown under the uiRoots", () => {
    const r = repo();
    r.write("packages/ui/src/styles/note.md", "Do not call fetch( in components.\n");
    expect(byRule(lintRepo(r.root), "transport-boundary")).toEqual([]);
  });

  test("applies to files nested under the uiRoots at any depth", () => {
    const r = repo();
    r.write("packages/ui/src/conversation/internal/deep/client.ts", "export const go = () => fetch(\"/x\");\n");
    expect(byCode(lintRepo(r.root), "forbidden-transport-global").length).toBe(1);
  });
});
