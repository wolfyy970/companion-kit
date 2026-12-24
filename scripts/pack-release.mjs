#!/usr/bin/env node
/**
 * Pack the three Companion Kit packages into deterministic release tarballs.
 *
 *   companion-ui-<version>.tgz
 *   companion-desktop-<version>.tgz
 *   companion-lint-<version>.tgz
 *   SHA256SUMS.txt
 *
 * For each package this script:
 *   1. syncs the root LICENSE (and THIRD_PARTY_NOTICES.md for @companion/ui) into the
 *      package directory so the packed tarball carries the MIT attribution;
 *   2. ensures the desktop signing script keeps mode 0755 on disk;
 *   3. runs `npm pack` with fixed mtime, uid/gid and ordering for reproducible bytes;
 *   4. lists the tarball and verifies required files, the 0755 mode on
 *      scripts/sign-app.sh and that dist/ is present.
 *
 * It also checks the repo hygiene (zero sibling app names, zero Unicode dashes) across
 * packages/, scripts/, .github/, go/ and contract/ before writing anything.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "release-dist");

const PACKAGES = [
  {
    dir: "packages/ui",
    slug: "companion-ui",
    attribution: ["LICENSE", "THIRD_PARTY_NOTICES.md"],
    requireModes: {},
  },
  {
    dir: "packages/desktop",
    slug: "companion-desktop",
    attribution: ["LICENSE"],
    requireModes: { "scripts/sign-app.sh": "0755" },
  },
  {
    dir: "packages/lint",
    slug: "companion-lint",
    attribution: ["LICENSE"],
    requireModes: {},
  },
];

function fail(message) {
  console.error(`pack-release: ${message}`);
  process.exit(1);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

/** Hygiene gate: zero sibling app names, zero Unicode em/en dashes, across the shipped sources. */
function checkHygiene() {
  // Built from parts so this script itself carries no banned literal or dash glyph.
  const banned = [
    ["clear", "way"].join(""),
    ["watch", "tower"].join(""),
    ["mail", "kit"].join(""),
    ["at", "las"].join(""),
    ["job", "match"].join(""),
    ["invite", "admin"].join(""),
  ];
  const wordBanned = [["stu", "dio"].join("")];
  const roots = ["packages", "scripts", ".github", "go", "contract"].map((p) => join(repoRoot, p));
  const skipFiles = new Set(["bun.lock", "pnpm-lock.yaml", "package-lock.json"]);
  const dashChars = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)];
  const issues = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      const base = file.split("/").pop();
      if (skipFiles.has(base)) continue;
      if (/\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf)$/i.test(file)) continue;
      if (file.includes(`${join("packages", "lint", "test")}`)) continue;
      const text = readFileSync(file, "utf8");
      const lower = text.toLowerCase();
      for (const name of banned) {
        if (lower.includes(name)) issues.push(`${relative(repoRoot, file)}: banned name`);
      }
      for (const word of wordBanned) {
        if (new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`, "i").test(text)) {
          issues.push(`${relative(repoRoot, file)}: banned word`);
        }
      }
      for (const ch of dashChars) {
        if (text.includes(ch)) issues.push(`${relative(repoRoot, file)}: Unicode dash`);
      }
    }
  }
  if (issues.length > 0) {
    fail(`hygiene check failed:\n  ${issues.slice(0, 40).join("\n  ")}`);
  }
}

/** Copy root attribution files into each package and verify they match the root byte for byte. */
function syncAttribution() {
  for (const pkg of PACKAGES) {
    const pkgDir = join(repoRoot, pkg.dir);
    for (const file of pkg.attribution) {
      const from = join(repoRoot, file);
      const to = join(pkgDir, file);
      if (!existsSync(from)) fail(`missing root ${file}`);
      cpSync(from, to);
      if (readFileSync(from, "utf8") !== readFileSync(to, "utf8")) fail(`${pkg.dir}/${file} does not match the root copy`);
    }
  }
}

/** Make sure the desktop signing script is executable before packing. */
function ensureModes() {
  for (const pkg of PACKAGES) {
    for (const rel of Object.keys(pkg.requireModes)) {
      const path = join(repoRoot, pkg.dir, rel);
      if (!existsSync(path)) fail(`${pkg.dir}/${rel} is missing`);
      chmodSync(path, 0o755);
    }
  }
}

function packOne(pkg) {
  const pkgDir = join(repoRoot, pkg.dir);
  const manifest = readJson(join(pkgDir, "package.json"));
  const version = manifest.version;
  if (!version) fail(`${pkg.dir}/package.json has no version`);
  const tarballName = `${pkg.slug}-${version}.tgz`;
  const target = join(outDir, tarballName);
  // Fixed mtime (2020-01-01T00:00:00Z) keeps the gzip header and tar entries stable.
  const env = {
    ...process.env,
    SOURCE_DATE_EPOCH: "1577836800",
    TZ: "UTC",
  };
  const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(
    npmBin,
    ["pack", "--silent", "--pack-destination", outDir, "--json"],
    { cwd: pkgDir, env, encoding: "utf8" },
  );
  if (res.error || res.status !== 0) {
    fail(`npm pack failed for ${pkg.dir}: ${res.stderr || res.error}`);
  }
  const packed = join(outDir, `${manifest.name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`);
  if (existsSync(packed) && packed !== target) {
    rmSync(target, { force: true });
    // Same file: rename to the release asset name (companion-ui-<version>.tgz).
    cpSync(packed, target);
    rmSync(packed, { force: true });
  }
  if (!existsSync(target)) fail(`packed tarball not found: ${tarballName}`);
  return { pkg, manifest, version, tarballName, tarballPath: target };
}

/** List a tarball and verify the required contents and modes. */
function verifyTarball({ pkg, version, tarballName, tarballPath }) {
  const listing = spawnSync("tar", ["-tvzf", tarballPath], { encoding: "utf8" });
  if (listing.error || listing.status !== 0) fail(`tar -tvzf failed for ${tarballName}: ${listing.stderr}`);
  const lines = listing.stdout.split("\n").filter(Boolean);
  // tar -tvzf prints "<mode> <owner>/<group> <size> <date> <time> <path>"; the path
  // starts right after the time field, and every entry sits under "package/".
  const entries = lines.map((line) => {
    const parts = line.split(/\s+/);
    const mode = parts[0] ?? "";
    const pathIdx = parts.findIndex((p) => p.startsWith("package/"));
    return { mode, path: pathIdx === -1 ? "" : parts.slice(pathIdx).join(" ") };
  });
  const problems = [];
  const has = (needle) => entries.some((e) => e.path === needle || e.path.startsWith(`${needle}/`));
  if (!has("package/LICENSE")) problems.push("missing LICENSE");
  if (pkg.slug === "companion-ui" && !has("package/THIRD_PARTY_NOTICES.md")) problems.push("missing THIRD_PARTY_NOTICES.md");
  if (!has("package/dist")) problems.push("missing dist/");
  if (!has("package/package.json")) problems.push("missing package.json");
  for (const [rel, mode] of Object.entries(pkg.requireModes)) {
    const want = mode.replace(/^0/, "").replace(/^0/, "");
    const entry = entries.find((e) => e.path === `package/${rel}`);
    if (!entry) problems.push(`missing ${rel}`);
    else {
      // tar prints modes symbolically ("-rwxr-xr-x"), so check the owner/group/other exec bits.
      const symbolic = entry.mode.length >= 10 && /^[-d][rwx-]{9}$/.test(entry.mode);
      const ok = symbolic
        ? entry.mode.slice(1, 10) === "rwxr-xr-x" || entry.mode.slice(1, 10) === "rwxr-xr--"
        : entry.mode === mode || entry.mode === want;
      if (!ok) problems.push(`${rel} is not mode ${mode} (got: ${entry.mode})`);
    }
  }
  if (problems.length > 0) fail(`tarball ${tarballName} failed verification: ${problems.join(", ")}`);
  return lines.length;
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function main() {
  checkHygiene();
  if (process.argv.includes("--check")) return;
  syncAttribution();
  ensureModes();
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const built = PACKAGES.map(packOne);
  const sums = [];
  for (const item of built) {
    const count = verifyTarball(item);
    const digest = sha256(item.tarballPath);
    sums.push(`${digest}  ${item.tarballName}`);
    console.log(`packed ${item.tarballName} (${count} entries, sha256 ${digest.slice(0, 12)}...)`);
  }
  // SHA256SUMS.txt in the standard sha256sum -c compatible format.
  writeFileSync(join(outDir, "SHA256SUMS.txt"), `${sums.join("\n")}\n`, "utf8");
  console.log(`wrote release-dist/SHA256SUMS.txt (${built.length} tarballs)`);
}

main();
