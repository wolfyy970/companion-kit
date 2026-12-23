import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

export const DEFAULT_MAX_PRIVATE_FILE_BYTES = 1024 * 1024;
export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

/** Create (or repair) a directory that must be 0700 and must not be a symlink. */
export function ensurePrivateDir(dirPath: string): void {
  let exists = false;
  try {
    const st = lstatSync(dirPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlink directory: ${dirPath}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Expected directory at ${dirPath}`);
    }
    exists = true;
    if ((st.mode & 0o077) !== 0) {
      chmodSync(dirPath, PRIVATE_DIR_MODE);
    }
  } catch (err) {
    if (!isNotFound(err)) {
      throw err;
    }
  }

  if (!exists) {
    mkdirSync(dirPath, { recursive: true, mode: PRIVATE_DIR_MODE });
    chmodSync(dirPath, PRIVATE_DIR_MODE);
  }

  const verified = lstatSync(dirPath);
  if (verified.isSymbolicLink() || !verified.isDirectory()) {
    throw new Error(`Refusing unsafe directory: ${dirPath}`);
  }
  if ((verified.mode & 0o077) !== 0) {
    throw new Error(`Directory permissions must be 0700: ${dirPath}`);
  }
}

/** Assert an existing path is a regular 0600 file and not a symlink. Returns false when absent. */
export function assertPrivateFileIfExists(filePath: string): boolean {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlink file: ${filePath}`);
    }
    if (!st.isFile()) {
      throw new Error(`Expected regular file at ${filePath}`);
    }
    if ((st.mode & 0o077) !== 0) {
      throw new Error(`File permissions too permissive (expected 0600): ${filePath}`);
    }
    return true;
  } catch (err) {
    if (isNotFound(err)) {
      return false;
    }
    throw err;
  }
}

/** Read a 0600 regular file, refusing symlinks and oversized payloads. */
export function readPrivateFile(
  filePath: string,
  maxBytes = DEFAULT_MAX_PRIVATE_FILE_BYTES,
): string {
  const st = lstatSync(filePath);
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink file: ${filePath}`);
  }
  if (!st.isFile()) {
    throw new Error(`Expected regular file at ${filePath}`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`File permissions too permissive (expected 0600): ${filePath}`);
  }
  if (st.size > maxBytes) {
    throw new Error(`Private file exceeds size limit: ${filePath}`);
  }
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(filePath, openFlags);
  try {
    if (!fstatSync(fd).isFile()) {
      throw new Error(`Expected regular file at ${filePath}`);
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Atomically replace a 0600 regular file (write temp, fsync close, rename). */
export function writePrivateFileAtomic(filePath: string, content: string): void {
  const parent = dirname(filePath);
  ensurePrivateDir(parent);
  assertPrivateFileIfExists(filePath);

  const tmpPath = join(parent, `.${process.pid}-${randomBytes(8).toString("hex")}.tmp`);
  const openFlags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, openFlags, PRIVATE_FILE_MODE);
    fchmodSync(fd, PRIVATE_FILE_MODE);
    const data = Buffer.from(content, "utf8");
    let offset = 0;
    while (offset < data.length) {
      offset += writeSync(fd, data, offset, data.length - offset);
    }
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors during cleanup.
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore missing temp file during cleanup.
    }
    throw err;
  }
}

/** Read a private file if present, otherwise return null. Symlinks or bad modes still throw. */
export function readPrivateFileIfExists(
  filePath: string,
  maxBytes = DEFAULT_MAX_PRIVATE_FILE_BYTES,
): string | null {
  if (!assertPrivateFileIfExists(filePath)) return null;
  return readPrivateFile(filePath, maxBytes);
}

export function fileExists(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch (err) {
    if (isNotFound(err)) {
      return false;
    }
    throw err;
  }
}

/** Ensure a resolved candidate path stays inside a base directory (defense in depth). */
export function isPathInside(baseDir: string, candidate: string): boolean {
  const base = resolve(baseDir);
  const target = resolve(candidate);
  return target === base || target.startsWith(`${base}/`);
}
