import assert from "node:assert/strict";
import { changes, select, testCommands } from "./affected.mjs";
import { required } from "./release.mjs";

// Keep the release gate in sync with all named main steps. Only cache restore is PR-only.
const { jobs } = Bun.YAML.parse(await Bun.file(".github/workflows/ci.yml").text());
const mainChecks = Object.values(jobs).map(({ name, steps }) => [
  name, steps.map((step) => step.name).filter((step) => step !== "Restore main race results"),
]);
assert.deepEqual(Object.fromEntries(mainChecks), required);

const base = "a".repeat(40);
const head = "b".repeat(40);
const fixture = (diff, parents = `${base} ${head}`) => (command) => command === "show" ? parents : diff;

// fork input uses merge parents and NUL-delimited paths, not refs or shell words
{
  const path = "packages/desktop/test/rpc.test.ts";
  const diff = `M\0${path}\0A\0go/access/agents.go\0`;
  assert.deepEqual(changes(base, head, fixture(diff)), [path, "go/access/agents.go"]);
  assert.deepEqual(changes(base, head, fixture(diff, head)), []);
  assert.deepEqual(changes("--help", head, () => { throw Error("unexpected git call"); }), []);
  for (const bad of ["", `D\0${path}\0`, `R100\0old\0${path}\0`, `M\0${path}`, `M\0packages/ui/test/$(id)\nnode=false.test.ts\0`]) {
    assert.equal(select(changes(base, head, fixture(bad))).full, true);
  }
}

// shared, workflow, lock, script and unknown inputs widen even a mixed change
{
  for (const path of ["contract/access.md", "bun.lock", ".github/workflows/ci.yml", "go/go.mod", "scripts/pack-release.mjs", "packages/ui/package.json", "unknown"]) {
    assert.deepEqual(select(["go/access/access.go", path]), { full: true, go: true, node: true, bun: true });
  }
}

// Go source needs no Bun install or Node imports; embedded guide also needs lint
{
  assert.deepEqual(select(["go/mcpserve/mcpserve.go"]), { full: false, go: true, node: false, bun: false });
  assert.partialDeepStrictEqual(select(["go/access/guide.md"]), { go: true, node: false, packages: ["lint"] });
}

// follows transitive .js imports, re-exports and helper files
{
  const result = select(["packages/desktop/src/connection/address.ts"]);
  assert.partialDeepStrictEqual(result, { go: false, node: true, full: false });
  assert(result.tests.includes("packages/desktop/test/connection-attack.test.ts"));
  assert(!result.tests.includes("packages/desktop/test/plist.test.ts"));
  const helper = select(["packages/desktop/test/made-up-network.ts"]);
  assert.equal(helper.node, false);
  assert(helper.tests.includes("packages/desktop/test/connection-saved.test.ts"));
}

// changed tests, tests naming them, pretest and repository self-lint
{
  const result = select(["packages/desktop/test/plist.test.ts"]);
  assert.partialDeepStrictEqual(result, { go: false, node: false });
  assert(result.tests.includes("packages/desktop/test/plist.test.ts"));
  assert(result.tests.includes("packages/desktop/test/settings.test.ts"));
  assert(result.tests.includes("packages/lint/test/config-and-self.test.ts"));
  assert(testCommands("lint", result.tests)[0].includes("./test/cli.test.ts"));
}

// UI view types reach the desktop typecheck and dynamic first screen imports
{
  const result = select(["packages/ui/src/open/types.ts"]);
  assert(result.packages.includes("desktop"));
  assert(result.tests.includes("packages/ui/test/first-screen.test.tsx"));
  assert(result.tests.includes("packages/ui/test/preview-and-boundary.test.tsx"));
}

// CSS reads and separate UI processes follow the package script
{
  const result = select(["packages/ui/src/shell/shell.css", "packages/ui/test/interaction.test.tsx"]);
  assert.partialDeepStrictEqual(result, { node: false, go: false });
  assert.deepEqual(testCommands("ui", [...result.tests, "packages/ui/test/new.test.tsx"]), [
    ["test", "./test/preview-and-boundary.test.tsx", "./test/tailwind-tokens.test.ts"],
    ["test", "./test/interaction.test.tsx"],
    ["test", "./test/switcher.test.tsx"],
    ["test", "./test/new.test.tsx"],
  ]);
}
