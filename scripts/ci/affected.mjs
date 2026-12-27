// Run from the checkout root with Bun. Only the three lane switches leave this job.
import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const read = (path) => readFileSync(path, "utf8");
const full = { full: true, go: true, node: true, bun: true };
const modulePath = /^packages\/(?:(?:desktop|lint|ui)\/(?:src|test)\/[\w./-]+\.tsx?|desktop\/scripts\/post-build-plist\.ts)$/;
const testPath = /[._](test|spec)\.tsx?$/;

// Compare the actual PR merge tree with its first parent. Depth two suffices,
// including on forks. Disabling rename detection makes every rename a deletion.
export function changes(base, head, run = git) {
  if (![base, head].every((sha) => /^[a-f0-9]{40}$/.test(sha)) ||
      run("show", "-s", "--format=%P", "HEAD").trim() !== `${base} ${head}`) return [];
  const fields = run("diff", "--name-status", "--no-renames", "-z", base, "HEAD", "--").split("\0");
  if (fields.pop() !== "" || fields.length % 2) return [];
  const paths = [];
  for (let i = 0; i < fields.length; i += 2) {
    if (!["A", "M"].includes(fields[i])) return [];
    paths.push(fields[i + 1]);
  }
  return paths;
}

function consumers(files) {
  const reverse = new Map();
  function edge(input, consumer) {
    if (!reverse.has(input)) reverse.set(input, new Set());
    reverse.get(input).add(consumer);
  }
  for (const file of files) {
    if (!modulePath.test(file)) continue;
    if (!lstatSync(file).isFile()) throw Error("not a regular file");
    const source = read(file);
    // The scanner cannot identify computed import targets.
    if (/\b(?:import|require)\s*\(\s*[^\s"'\\)]/.test(source)) throw Error("computed import");
    const scanner = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" });
    const imports = scanner.scan(source).imports.map(({ path }) => path);
    // Bun erases type-only edges. Include these too, and imports in test harness strings.
    for (const [, path] of source.matchAll(/\bfrom\s*["'](\.[^"'\n]+)["']/g)) imports.push(path);
    for (const path of imports) {
      if (path.startsWith("@companion/") || path.startsWith("/")) throw Error("unsupported workspace import");
      if (!path.startsWith(".")) continue;
      const stem = join(dirname(file), path).replace(/\.js$/, "");
      const matches = [stem, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`]
        .filter((candidate) => files.has(candidate));
      if (matches.length !== 1) throw Error("uncertain local import");
      edge(matches[0], file);
    }
    // Some tests read assets with join(), or name a source file rather than importing it.
    if (file.includes("/test/")) {
      for (const input of files) {
        if (source.includes(basename(input))) edge(input, file);
      }
    }
  }
  return reverse;
}

export function select(paths) {
  if (!paths.length) return full;
  let go = false;
  const affected = new Set();
  for (const path of paths) {
    if (/^go\/[\w/-]+\.go$/.test(path)) {
      go = true;
    } else if (path === "go/access/guide.md") {
      go = true;
      affected.add(path);
    } else if ((modulePath.test(path) && !path.endsWith(".d.ts")) ||
               path === "packages/desktop/scripts/sign-app.sh" ||
               /^packages\/ui\/src\/[\w/-]+\.css$/.test(path) ||
               /^(DESIGN|MOVING|packages\/(ui|lint)\/README)\.md$/.test(path)) {
      affected.add(path);
    } else {
      return full;
    }
  }
  // pack-release --check scans Go too, but self-lint does not read .go files.
  if (!affected.size) return { full: false, go, node: false, bun: false };
  const files = new Set(git("ls-files", "-z", "--", "packages").split("\0").filter(Boolean));
  if (paths.some((path) => path.startsWith("packages/") && !files.has(path))) return full;
  const reverse = consumers(files);
  // Set iteration visits newly added consumers too, terminating even for cycles.
  for (const input of affected) {
    for (const consumer of reverse.get(input) ?? []) affected.add(consumer);
  }
  // Whole-tree reads not represented by imports. Both lint tests run the root config.
  if (paths.some((path) => path.startsWith("packages/ui/src/"))) {
    affected.add("packages/ui/test/preview-and-boundary.test.tsx");
  }
  if (paths.some((path) => !path.startsWith("packages/lint/test/") && !path.endsWith(".go"))) {
    affected.add("packages/lint/test/cli.test.ts");
    affected.add("packages/lint/test/config-and-self.test.ts");
  }
  const modules = [...affected].filter((path) => modulePath.test(path));
  const packages = [...new Set(["lint", ...modules.map((path) => path.split("/")[1])])];
  const tests = modules.filter((path) => testPath.test(path));
  const node = modules.some((path) => !path.includes("/test/"));
  return { full: false, go, node, bun: true, packages, tests };
}

// The UI script deliberately starts separate processes for tests with a DOM.
// Intersect each command with the selection, never evaluate shell text. Run any
// new tests not yet listed in the script separately as well.
export function testCommands(pkg, tests) {
  const root = `packages/${pkg}/`;
  const pending = new Set(tests.filter((path) => path.startsWith(root)).map((path) => path.slice(root.length)));
  if (!pending.size) return [];
  const { test } = JSON.parse(read(`${root}package.json`)).scripts;
  if (test === "bun test") return [["run", "test", ...[...pending].map((path) => `./${path}`)]];
  const commands = [];
  for (const command of test.split(" && ")) {
    if (!/^bun test( test\/[\w./-]+)+$/.test(command)) return [["run", "test"]];
    const selected = command.split(" ").slice(2).filter((path) => pending.delete(path));
    if (selected.length) commands.push(["test", ...selected.map((path) => `./${path}`)]);
  }
  for (const path of pending) commands.push(["test", `./${path}`]);
  return commands;
}

function plan() {
  let result = full;
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    try {
      result = select(changes(process.env.BASE_SHA, process.env.HEAD_SHA));
    } catch {
      console.warn("Could not establish affected checks; running everything.");
    }
  }
  console.log(result);
  appendFileSync(process.env.GITHUB_ENV, `CI_PLAN=${JSON.stringify(result)}\n`);
  for (const key of ["go", "node", "bun", "full"]) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${result[key]}\n`);
  }
}

function run(phase) {
  const result = JSON.parse(process.env.CI_PLAN);
  if (result.full) {
    execFileSync("bun", ["run", phase], { stdio: "inherit" });
    // The root script delegates to UI's explicit list, unlike the other packages.
    if (phase === "test") {
      const cwd = "packages/ui";
      const listed = JSON.parse(read(`${cwd}/package.json`)).scripts.test.split(/\s+/);
      for (const file of git("ls-files", "-z", "--", `${cwd}/test`).split("\0")) {
        const path = file.slice(cwd.length + 1);
        if (testPath.test(path) && !listed.includes(path)) {
          execFileSync("bun", ["test", `./${path}`], { cwd, stdio: "inherit" });
        }
      }
    }
    return;
  }
  for (const pkg of result.packages) {
    const commands = phase === "test" ? testCommands(pkg, result.tests) : [["run", phase]];
    for (const args of commands) {
      console.log(pkg, "bun", ...args);
      execFileSync("bun", args, { cwd: `packages/${pkg}`, stdio: "inherit" });
    }
  }
}

if (import.meta.main) {
  const phase = process.argv[2];
  if (phase === "plan") plan();
  else run(phase);
}
