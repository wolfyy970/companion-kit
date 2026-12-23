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

const EM = String.fromCharCode(0x2014);
const EN = String.fromCharCode(0x2013);

describe("hygiene rule: banned literals", () => {
  test("flags a case-insensitive banned literal substring", () => {
    const r = repo();
    r.write("src/app.ts", "export const name = \"AcmeWidget Service\";\n");
    const hits = byCode(lintRepo(r.root, { bannedLiterals: ["acmewidget"] }), "banned-literal");
    expect(hits.length).toBe(1);
    expect(hits[0]?.rule).toBe("hygiene");
    expect(hits[0]?.line).toBe(1);
  });

  test("flags every occurrence of the literal", () => {
    const r = repo();
    r.write("src/a.ts", "const a = \"forbidden-literal\";\nconst b = \"FORBIDDEN-LITERAL\";\n");
    expect(byCode(lintRepo(r.root, { bannedLiterals: ["forbidden-literal"] }), "banned-literal").length).toBe(2);
  });

  test("does not flag when the literal is absent", () => {
    const r = repo();
    r.write("src/a.ts", "export const ok = \"fine\";\n");
    expect(byCode(lintRepo(r.root, { bannedLiterals: ["forbidden-literal"] }), "banned-literal")).toEqual([]);
  });

  test("scans CSS, JSON and markdown too", () => {
    const r = repo();
    r.write("src/a.css", ".x { content: \"forbidden-literal\"; }\n");
    r.write("data.json", "{\"name\": \"forbidden-literal\"}");
    r.write("README.md", "See forbidden-literal.\n");
    expect(byCode(lintRepo(r.root, { bannedLiterals: ["forbidden-literal"] }), "banned-literal").length).toBe(3);
  });
});

describe("hygiene rule: banned words", () => {
  test("flags a whole-word match case-insensitively", () => {
    const r = repo();
    r.write("src/a.ts", "// The OldProduct is retired.\nexport const ok = 1;\n");
    const hits = byCode(lintRepo(r.root, { bannedWords: ["oldproduct"] }), "banned-word");
    expect(hits.length).toBe(1);
    expect(hits[0]?.message).toContain("oldproduct");
  });

  test("does not flag a banned word embedded inside another token", () => {
    const r = repo();
    r.write("src/a.ts", "const cookietray = 1;\nconst gardenWall = 2;\n");
    expect(byCode(lintRepo(r.root, { bannedWords: ["cookie", "garden"] }), "banned-word")).toEqual([]);
  });

  test("does not flag a banned word with a hyphen suffix", () => {
    const r = repo();
    r.write("src/a.ts", "const name = \"garden-wall\";\n");
    expect(byCode(lintRepo(r.root, { bannedWords: ["garden"] }), "banned-word")).toEqual([]);
  });

  test("flags a banned word surrounded by punctuation but not an underscore-bounded identifier", () => {
    const r = repo();
    r.write("src/a.ts", "const tag = \"(siblingleak)\";\nconst other = \"_siblingleak_\";\n");
    // Parentheses are word boundaries; an underscore is an identifier character, so the
    // snake_case token is treated as embedded rather than a standalone word.
    expect(byCode(lintRepo(r.root, { bannedWords: ["siblingleak"] }), "banned-word").length).toBe(1);
  });

  test("flags a banned word configured twice in different case as two words", () => {
    const r = repo();
    r.write("src/a.ts", "const x = \"Acme\";\n");
    expect(byCode(lintRepo(r.root, { bannedWords: ["acme", "ACME"] }), "banned-word").length).toBe(2);
  });
});

describe("hygiene rule: personal home paths", () => {
  test("flags a macOS personal home path", () => {
    const r = repo();
    const p = ["/Users", "forbidden-host", "Library", "Application Support", "x"].join("/");
    r.write("src/a.ts", `export const dir = "${p}";\n`);
    const hits = byCode(lintRepo(r.root), "personal-home-path");
    expect(hits.length).toBe(1);
    expect(hits[0]?.rule).toBe("hygiene");
  });

  test("flags a Linux personal home path", () => {
    const r = repo();
    const p = ["/home", "alice", ".config", "x"].join("/");
    r.write("src/a.ts", `export const dir = "${p}";\n`);
    expect(byCode(lintRepo(r.root), "personal-home-path").length).toBe(1);
  });

  test("flags a Windows personal home path", () => {
    const r = repo();
    const p = ["C:", "Users", "alice", "AppData", "Roaming"].join("\\");
    r.write("src/a.ts", `export const dir = "${p}";\n`);
    expect(byCode(lintRepo(r.root), "personal-home-path").length).toBe(1);
  });

  test("does not flag documented placeholder paths", () => {
    const r = repo();
    const lines = [
      `~/Library/Application Support/app`,
      `${["/Users", "yourname", "x"].join("/")}`,
      `${["/Users", "username", "x"].join("/")}`,
      `${["/home", "user", ".config"].join("/")}`,
      `${["/Users", "${user}", "x"].join("/")}`,
      `${["/Users", "*", "x"].join("/")}`,
    ];
    r.write("src/docs.ts", lines.map((l) => `export const p = "${l}";`).join("\n"));
    expect(byCode(lintRepo(r.root), "personal-home-path")).toEqual([]);
  });

  test("does not flag a bare /Users segment without an account directory", () => {
    const r = repo();
    r.write("src/a.ts", "export const seg = \"/Users\";\nexport const b = \"/home\";\n");
    expect(byCode(lintRepo(r.root), "personal-home-path")).toEqual([]);
  });

  test("does not flag a URL path that happens to contain /home/users", () => {
    const r = repo();
    r.write("src/a.ts", "export const u = \"https://example.com/home/team/page\";\n");
    expect(byCode(lintRepo(r.root), "personal-home-path")).toEqual([]);
  });
});

describe("hygiene rule: unicode em/en dashes", () => {
  test("flags an em dash", () => {
    const r = repo();
    r.write("src/a.ts", `export const title = "Hello ${EM} world";\n`);
    const hits = byCode(lintRepo(r.root), "unicode-dash");
    expect(hits.length).toBe(1);
    expect(hits[0]?.message).toContain("em dash");
  });

  test("flags an en dash", () => {
    const r = repo();
    r.write("src/a.ts", `export const range = "1${EN}5";\n`);
    const hits = byCode(lintRepo(r.root), "unicode-dash");
    expect(hits.length).toBe(1);
    expect(hits[0]?.message).toContain("en dash");
  });

  test("flags dashes in markdown, CSS and comments", () => {
    const r = repo();
    r.write("README.md", `Title ${EM} subtitle\n`);
    r.write("src/a.css", `/* note ${EN} note */\n`);
    r.write("src/b.ts", `// comment ${EM}\n`);
    expect(byCode(lintRepo(r.root), "unicode-dash").length).toBe(3);
  });

  test("counts every dash on a single line", () => {
    const r = repo();
    r.write("src/a.ts", `const s = "${EM}${EN}${EM}";\n`);
    expect(byCode(lintRepo(r.root), "unicode-dash").length).toBe(3);
  });

  test("does not flag ASCII hyphens, minus signs or mathematical signs", () => {
    const r = repo();
    r.write("src/a.ts", "export const h = 1 - 2; // a - b\nexport const m = \"\u2212\";\n");
    expect(byCode(lintRepo(r.root), "unicode-dash")).toEqual([]);
  });

  test("reports the correct line and column for a dash", () => {
    const r = repo();
    r.write("src/a.ts", `const a = 1;\nconst b = "${EM}";\n`);
    const hit = byCode(lintRepo(r.root), "unicode-dash")[0];
    expect(hit?.line).toBe(2);
    expect(hit?.column).toBe(12);
  });

  test("a clean repo produces zero hygiene violations", () => {
    const r = repo();
    r.write("src/a.ts", "export const ok = \"fine - no dashes\";\n");
    expect(byRule(lintRepo(r.root), "hygiene")).toEqual([]);
  });
});
