#!/usr/bin/env node
/**
 * Build @companion/ui to compiled ESM + .d.ts + .css under dist/.
 * Step 1: tsc emits ESM .js and declaration files with real extensioned imports.
 * Step 2: copy CSS assets next to their compiled modules and write dist/styles.css.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

if (!existsSync(join(root, "node_modules", "typescript"))) {
  console.error("typescript is not installed. Run bun install (or pnpm install) first.");
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });

const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
const res = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json"), "--noEmit", "false", "--outDir", dist], {
  cwd: root,
  stdio: "inherit",
});
if (res.status !== 0) process.exit(res.status ?? 1);

// Strip test-only files if any were emitted, and copy CSS assets beside their modules.
const css = [
  ["src/tokens/tokens.css", "tokens/tokens.css"],
  ["src/tokens/tokens-tailwind.css", "tokens/tokens-tailwind.css"],
  ["src/shell/shell.css", "shell/shell.css"],
  ["src/conversation/conversation.css", "conversation/conversation.css"],
  ["src/access/access.css", "access/access.css"],
  ["src/open/open.css", "open/open.css"],
  ["src/permissions/permissions.css", "permissions/permissions.css"],
];
for (const [from, to] of css) {
  const target = join(dist, to);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(join(root, from), target);
}

// dist/styles.css is the one import that carries tokens, shell, conversation, access, first screen and permission styles.
const styles = [
  readFileSync(join(root, "src/tokens/tokens.css"), "utf8"),
  readFileSync(join(root, "src/shell/shell.css"), "utf8"),
  readFileSync(join(root, "src/conversation/conversation.css"), "utf8"),
  readFileSync(join(root, "src/access/access.css"), "utf8"),
  readFileSync(join(root, "src/open/open.css"), "utf8"),
  readFileSync(join(root, "src/permissions/permissions.css"), "utf8"),
].join("\n");
writeFileSync(join(dist, "styles.css"), styles);

console.log("built @companion/ui -> dist/");
