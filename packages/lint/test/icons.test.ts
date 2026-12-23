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

describe("icons rule", () => {
  test("flags a lucide-react default import", () => {
    const r = repo();
    r.write("packages/ui/src/Icon.tsx", "import { Bell } from \"lucide-react\";\nexport const Icon = Bell;\n");
    const hits = byCode(lintRepo(r.root), "banned-icon-package");
    expect(hits.length).toBe(1);
    expect(hits[0]?.rule).toBe("icons");
    expect(hits[0]?.message).toContain("@hugeicons/core-free-icons");
  });

  test("flags a lucide-react named import and a deep path import", () => {
    const r = repo();
    r.write("src/a.ts", "import { Search } from 'lucide-react';\n");
    r.write("src/b.ts", "import Home from \"lucide-react/dist/esm/icons/home\";\n");
    expect(byCode(lintRepo(r.root), "banned-icon-package").length).toBe(2);
  });

  test("flags dynamic import and require of the banned package", () => {
    const r = repo();
    r.write("src/a.ts", "const mod = await import(\"lucide-react\");\n");
    r.write("src/b.js", "const mod = require('lucide-react');\n");
    expect(byCode(lintRepo(r.root), "banned-icon-package").length).toBe(2);
  });

  test("flags the lucide-react-native and lucide package specifiers", () => {
    const r = repo();
    r.write("src/a.tsx", "import { X } from \"lucide-react-native\";\n");
    r.write("src/b.ts", "import { X } from \"lucide\";\n");
    expect(byCode(lintRepo(r.root), "banned-icon-package").length).toBe(2);
  });

  test("does not flag a file that only mentions the package in a comment", () => {
    const r = repo();
    r.write("src/a.ts", "// migrated off lucide-react to hugeicons\nimport { Search01Icon } from \"@hugeicons/core-free-icons\";\n");
    expect(byRule(lintRepo(r.root), "icons")).toEqual([]);
  });

  test("allows @hugeicons/core-free-icons imports", () => {
    const r = repo();
    r.write("src/Icon.tsx", "import { Bell01Icon } from \"@hugeicons/core-free-icons\";\nexport const Icon = Bell01Icon;\n");
    expect(byRule(lintRepo(r.root), "icons")).toEqual([]);
  });

  test("a file matching allowedIconFiles is exempt", () => {
    const r = repo();
    r.write("src/legacy-icons.ts", "import { X } from \"lucide-react\";\n");
    expect(byCode(lintRepo(r.root), "banned-icon-package").length).toBe(1);
    expect(byRule(lintRepo(r.root, { allowedIconFiles: ["src/legacy-icons.ts"] }), "icons")).toEqual([]);
  });

  test("does not scan markdown or json", () => {
    const r = repo();
    r.write("docs/notes.md", "We no longer import from lucide-react.\n");
    r.write("data.json", "{\"icon\": \"lucide-react\"}");
    expect(byRule(lintRepo(r.root), "icons")).toEqual([]);
  });

  test("flags import with the package name in the middle of a specifier path only at the root", () => {
    const r = repo();
    r.write("src/a.ts", "import x from \"some-wrapper\";\nimport { y } from \"@scope/lucide-react-port\";\n");
    expect(byRule(lintRepo(r.root), "icons")).toEqual([]);
  });
});
