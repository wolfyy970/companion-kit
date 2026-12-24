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

describe("pro-boundary rule: vendored file paths", () => {
  test("flags a vendored app-shell component file", () => {
    const r = repo();
    r.write("packages/ui/src/vendor/app-shell.tsx", "export const X = 1;\n");
    const hits = byCode(lintRepo(r.root), "pro-vendored-file");
    expect(hits.length).toBe(1);
    expect(hits[0]?.rule).toBe("pro-boundary");
    expect(hits[0]?.file).toBe("packages/ui/src/vendor/app-shell.tsx");
  });

  test("flags command-menu, kanban and setup-guide file paths and directories", () => {
    const r = repo();
    r.write("src/components/command-menu.tsx", "export const A = 1;\n");
    r.write("src/kanban/Board.tsx", "export const Board = 1;\n");
    r.write("src/setup-guide/index.ts", "export const g = 1;\n");
    expect(byCode(lintRepo(r.root), "pro-vendored-file").length).toBe(3);
  });

  test("flags PascalCase and snake_case file names too", () => {
    const r = repo();
    r.write("src/AppShell.tsx", "export const A = 1;\n");
    r.write("src/setup_guide.ts", "export const g = 1;\n");
    expect(byCode(lintRepo(r.root), "pro-vendored-file").length).toBe(2);
  });

  test("does not flag unrelated files that merely contain the word shell or menu", () => {
    const r = repo();
    r.write("src/shell/ShellFrame.tsx", "export const ShellFrame = () => null;\n");
    r.write("src/menu/Menu.tsx", "export const Menu = () => null;\n");
    expect(byCode(lintRepo(r.root), "pro-vendored-file")).toEqual([]);
  });
});

describe("pro-boundary rule: imports and identifiers", () => {
  test("flags an import from a pro component path", () => {
    const r = repo();
    r.write("src/page.tsx", "import { AppShell } from \"@scope/ui/app-shell\";\nexport default AppShell;\n");
    const hits = byCode(lintRepo(r.root), "pro-component-import");
    expect(hits.length).toBe(1);
    expect(hits[0]?.message).toContain("app-shell");
  });

  test("flags a relative import of a command-menu module", () => {
    const r = repo();
    r.write("src/page.tsx", "import { CommandMenu } from \"./command-menu\";\n");
    expect(byCode(lintRepo(r.root), "pro-component-import").length).toBe(1);
  });

  test("flags re-exports in barrel files", () => {
    const r = repo();
    r.write("src/index.ts", "export { Kanban } from \"./kanban\";\nexport * from \"./setup-guide\";\n");
    expect(byCode(lintRepo(r.root), "pro-component-import").length).toBe(2);
  });

  test("flags dynamic import and require of a pro component", () => {
    const r = repo();
    r.write("src/a.ts", "const m = await import(\"@scope/ui/kanban\");\n");
    r.write("src/b.js", "const m = require(\"./setup-guide\");\n");
    expect(byCode(lintRepo(r.root), "pro-component-import").length).toBe(2);
  });

  test("flags PascalCase component identifiers in JSX and code", () => {
    const r = repo();
    r.write(
      "src/page.tsx",
      "export function Page() { return <SetupGuide />; }\nconst k = <KanbanBoard />;\n",
    );
    const hits = byCode(lintRepo(r.root), "pro-component-identifier");
    expect(hits.length).toBe(2);
  });

  test("the shell may be imported from the kit by its name, and from nowhere else", () => {
    const r = repo();
    r.write("src/kit.tsx", 'import { AppShell, type AppShellProps } from "@companion/ui";\nexport const A = (p: AppShellProps<string>) => <AppShell {...p} />;\n');
    r.write("src/other.tsx", 'import { AppShell } from "@other/ui";\n');
    expect(byCode(lintRepo(r.root), "pro-component-identifier").map((v) => v.file)).toEqual(["src/other.tsx"]);
  });

  test("flags string literals naming a pro component", () => {
    const r = repo();
    r.write("src/registry.ts", "export const name = \"command-menu\";\n");
    expect(byCode(lintRepo(r.root), "pro-component-string").length).toBe(1);
  });

  test("does not flag prose in comments mentioning the English words", () => {
    const r = repo();
    r.write(
      "src/page.tsx",
      "// We replaced the old app-shell and command-menu with native primitives.\n/* kanban and setup-guide are gone */\nexport const Page = () => null;\n",
    );
    expect(byRule(lintRepo(r.root), "pro-boundary")).toEqual([]);
  });

  test("the canonical native AppShell path is reported unless allowedProPaths lists it", () => {
    const r = repo();
    r.write(
      "packages/ui/src/shell/AppShell.tsx",
      "export interface AppShellProps { children: React.ReactNode }\nexport function AppShell({ children }: AppShellProps) { return <div>{children}</div>; }\n",
    );
    // Default: the file path matches the banned `app-shell` spelling, so it is reported.
    expect(byCode(lintRepo(r.root), "pro-vendored-file").length).toBe(1);
    // companion-kit's own config allows the canonical native replacement path.
    const allowed = lintRepo(r.root, { allowedProPaths: ["packages/ui/src/shell/AppShell.tsx"] });
    expect(byRule(allowed, "pro-boundary")).toEqual([]);
  });

  test("allowedProPaths only exempts the path check, not imports or identifiers", () => {
    const r = repo();
    r.write("packages/ui/src/shell/AppShell.tsx", "export function AppShell() { return null; }\nimport { CommandMenu } from \"./command-menu\";\n");
    const result = lintRepo(r.root, { allowedProPaths: ["packages/ui/src/shell"] });
    expect(byCode(result, "pro-vendored-file")).toEqual([]);
    expect(byCode(result, "pro-component-import").length).toBe(1);
  });

  test("custom proComponents list controls what is banned", () => {
    const r = repo();
    r.write("src/kanban.tsx", "export const Kanban = 1;\n");
    const custom = lintRepo(r.root, { proComponents: ["billing-drawer"] });
    expect(byRule(custom, "pro-boundary")).toEqual([]);
  });
});

describe("pro-boundary rule: committed registry JSON", () => {
  test("flags a registry JSON entry naming a pro component", () => {
    const r = repo();
    r.write(
      "packages/ui/registry/components.json",
      JSON.stringify({ components: [{ name: "app-shell", path: "src/app-shell.tsx" }] }, null, 2),
    );
    const hits = byCode(lintRepo(r.root), "pro-registry-entry");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]?.file).toContain("components.json");
  });

  test("flags a registry item whose path ends with a pro component directory", () => {
    const r = repo();
    r.write("registry.json", JSON.stringify({ items: [{ type: "component", path: "ui/command-menu/index.tsx" }] }));
    expect(byCode(lintRepo(r.root), "pro-registry-entry").length).toBe(1);
  });

  test("a clean registry JSON passes", () => {
    const r = repo();
    r.write(
      "registry.json",
      JSON.stringify({ items: [{ type: "component", name: "inspector-drawer", path: "ui/inspector-drawer.tsx" }] }),
    );
    expect(byRule(lintRepo(r.root), "pro-boundary")).toEqual([]);
  });

  test("invalid JSON does not crash the rule", () => {
    const r = repo();
    r.write("registry.json", "{ not valid json");
    expect(() => lintRepo(r.root)).not.toThrow();
    expect(byRule(lintRepo(r.root), "pro-boundary")).toEqual([]);
  });
});
