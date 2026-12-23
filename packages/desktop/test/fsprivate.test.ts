import { expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  assertPrivateFileIfExists,
  ensurePrivateDir,
  readPrivateFile,
  readPrivateFileIfExists,
  writePrivateFileAtomic,
} from "../src/host/fsprivate.js";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "ck-fspriv-"));
}

test("ensurePrivateDir creates a 0700 directory and repairs permissive modes", () => {
  const base = tmp();
  try {
    const dir = join(base, "state");
    ensurePrivateDir(dir);
    expect(lstatSync(dir).mode & 0o777).toBe(PRIVATE_DIR_MODE);
    chmodSync(dir, 0o755);
    ensurePrivateDir(dir);
    expect(lstatSync(dir).mode & 0o777).toBe(PRIVATE_DIR_MODE);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("ensurePrivateDir refuses a symlink directory", () => {
  const base = tmp();
  try {
    const real = join(base, "real");
    mkdirSync(real, { mode: 0o700 });
    const link = join(base, "link");
    symlinkSync(real, link);
    expect(() => ensurePrivateDir(link)).toThrow(/symlink/i);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("writePrivateFileAtomic writes a 0600 regular file and round-trips via readPrivateFile", () => {
  const base = tmp();
  try {
    const file = join(base, "state", "settings.json");
    writePrivateFileAtomic(file, '{"a":1}');
    expect(lstatSync(file).mode & 0o777).toBe(PRIVATE_FILE_MODE);
    expect(readPrivateFile(file)).toBe('{"a":1}');
    // Overwrite is atomic and preserves 0600.
    writePrivateFileAtomic(file, '{"a":2}');
    expect(readPrivateFile(file)).toBe('{"a":2}');
    expect(lstatSync(file).mode & 0o777).toBe(PRIVATE_FILE_MODE);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readPrivateFile refuses a symlink file and permissive modes", () => {
  const base = tmp();
  try {
    const target = join(base, "target.json");
    writeFileSync(target, "secret", { mode: 0o600 });
    const link = join(base, "link.json");
    symlinkSync(target, link);
    expect(() => readPrivateFile(link)).toThrow(/symlink/i);
    expect(() => assertPrivateFileIfExists(link)).toThrow(/symlink/i);

    const loose = join(base, "loose.json");
    writeFileSync(loose, "x", { mode: 0o644 });
    chmodSync(loose, 0o644);
    expect(() => readPrivateFile(loose)).toThrow(/permissions/i);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("writePrivateFileAtomic refuses to replace an existing symlink target", () => {
  const base = tmp();
  try {
    const real = join(base, "real.json");
    writeFileSync(real, "orig", { mode: 0o600 });
    const link = join(base, "link.json");
    symlinkSync(real, link);
    expect(() => writePrivateFileAtomic(link, "new")).toThrow(/symlink/i);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("readPrivateFileIfExists returns null when absent and reads when present", () => {
  const base = tmp();
  try {
    const file = join(base, "x.json");
    expect(readPrivateFileIfExists(file)).toBeNull();
    writePrivateFileAtomic(file, "data");
    expect(readPrivateFileIfExists(file)).toBe("data");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
