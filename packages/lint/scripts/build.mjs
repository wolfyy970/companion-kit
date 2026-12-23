// Minimal build for @companion/lint: emit strict ESM (.js) + declarations (.d.ts) into dist/.
//
// Primary path uses the repo's TypeScript compiler (`tsc -p tsconfig.build.json`), which
// emits the whole `src/` tree. If `tsc` is unavailable we fall back to `bun build
// --target=node` for the JS and `bun build --target=node` for JS only (declarations are
// then emitted by `tsc` from the workspace when available).
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "dist");
const tscBase = process.platform === "win32" ? "tsc.cmd" : "tsc";

function findTsc() {
  const candidates = [
    join(root, "..", "..", "node_modules", ".bin", tscBase),
    join(root, "node_modules", ".bin", tscBase),
    "tsc",
  ];
  for (const candidate of candidates) {
    if (candidate !== "tsc" && !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return undefined;
}

rmSync(distDir, { recursive: true, force: true });

const tsc = findTsc();
if (tsc) {
  const res = spawnSync(tsc, ["-p", join(root, "tsconfig.build.json")], {
    cwd: root,
    stdio: "inherit",
  });
  if (res.error || res.status !== 0) {
    console.error("build: tsc failed. Run `bun install` (or `pnpm install`) first.");
    process.exit(res.status || 1);
  }
  console.log("@companion/lint build complete (tsc).");
} else {
  const bun = spawnSync("bun", ["build", join(root, "src/index.ts"), "--outdir", join(distDir, "tmp")], {
    cwd: root,
    stdio: "inherit",
  });
  if (bun.error || bun.status !== 0) {
    console.error("build: neither tsc nor bun build is available.");
    process.exit(1);
  }
  console.error("build: tsc not found; used bun build without declarations.");
  process.exit(1);
}

// Ensure the CLI is executable.
const cli = join(distDir, "cli.js");
if (existsSync(cli)) {
  const content = readFileSync(cli, "utf8");
  if (!content.startsWith("#!/usr/bin/env node")) {
    writeFileSync(cli, "#!/usr/bin/env node\n" + content);
  }
  chmodSync(cli, 0o755);
}
console.log("@companion/lint build complete: dist/index.js, dist/cli.js, dist/index.d.ts");
