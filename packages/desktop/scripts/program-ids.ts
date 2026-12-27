/**
 * Gives an app's programs Mach-O UUIDs of their own. sign-app.sh runs this around signing.
 *
 * Electrobun ships ready-built programs, so every app made with it carries the same UUIDs.
 * macOS tells programs apart by the UUID of their main executable in Local Network privacy
 * (Apple TN3179): with a shared one it asks about the wrong app, and one switch governs several.
 *
 * Usage:
 *   bun program-ids.ts write BUNDLE_ID PROGRAM...   Write the IDs. Do this before signing.
 *   bun program-ids.ts check BUNDLE_ID PROGRAM...   Fail unless every ID is the derived one.
 */
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { basename } from "node:path";

/** Never change this, nor the name below: every app would become a new program to macOS. */
const NAMESPACE = "a1dcd9a8-0c0a-4d0e-9c39-5b0a4b1f7e62";

const MACHO_32 = 0xfeedface;
const MACHO_64 = 0xfeedfacf;
const FAT_32 = 0xcafebabe;
const FAT_64 = 0xcafebabf;
const LC_UUID = 0x1b;
const LC_UUID_SIZE = 24;

/** The UUID for one program of an app: version 5 (RFC 9562) of "BUNDLE_ID/FILE_NAME". */
export function programId(bundleId: string, fileName: string): string {
  const hash = createHash("sha1")
    .update(Buffer.from(NAMESPACE.replaceAll("-", ""), "hex"))
    .update(`${bundleId}/${fileName}`)
    .digest()
    .subarray(0, 16);
  hash.writeUInt8((hash.readUInt8(6) & 0x0f) | 0x50, 6);
  hash.writeUInt8((hash.readUInt8(8) & 0x3f) | 0x80, 8);
  return format(hash);
}

function format(id: Buffer): string {
  return id.toString("hex").toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** Where the 16 UUID bytes stand in a Mach-O file, one place per slice. Throws if a slice has none. */
export function uuidOffsets(file: Buffer): number[] {
  if (file.length < 8) throw new Error("not a Mach-O file");
  const magic = file.readUInt32BE(0);
  if (magic !== FAT_32 && magic !== FAT_64) return [uuidOffset(file, 0, file.length)];

  // A universal file starts with a big-endian table of its slices.
  const count = file.readUInt32BE(4);
  const entrySize = magic === FAT_64 ? 32 : 20;
  if (count === 0 || 8 + count * entrySize > file.length) throw new Error("not a Mach-O file: its list of slices is damaged");
  return Array.from({ length: count }, (_, index) => {
    const entry = 8 + index * entrySize;
    const start = magic === FAT_64 ? Number(file.readBigUInt64BE(entry + 8)) : file.readUInt32BE(entry + 8);
    const size = magic === FAT_64 ? Number(file.readBigUInt64BE(entry + 16)) : file.readUInt32BE(entry + 12);
    if (start + size > file.length) throw new Error(`slice ${index + 1} of ${count} reaches past the end of the file`);
    try {
      return uuidOffset(file, start, start + size);
    } catch (error) {
      throw new Error(`slice ${index + 1} of ${count}: ${(error as Error).message}`);
    }
  });
}

function uuidOffset(file: Buffer, start: number, end: number): number {
  if (end - start < 28) throw new Error("not a Mach-O file");
  const isMagic = (value: number) => value === MACHO_32 || value === MACHO_64;
  const little = isMagic(file.readUInt32LE(start));
  if (!little && !isMagic(file.readUInt32BE(start))) throw new Error("not a Mach-O file");
  const u32 = (at: number) => (little ? file.readUInt32LE(at) : file.readUInt32BE(at));

  const commands = start + (u32(start) === MACHO_64 ? 32 : 28);
  const commandsEnd = commands + u32(start + 20);
  if (commandsEnd > end) throw new Error("its Mach-O load commands are damaged");
  const found: number[] = [];
  let at = commands;
  for (let left = u32(start + 16); left > 0; left--) {
    const size = at + 8 <= commandsEnd ? u32(at + 4) : 0;
    if (size < 8 || at + size > commandsEnd) throw new Error("its Mach-O load commands are damaged");
    if (u32(at) === LC_UUID) {
      if (size !== LC_UUID_SIZE) throw new Error("its Mach-O load commands are damaged");
      found.push(at + 8);
    }
    at += size;
  }
  const [offset, second] = found;
  if (offset === undefined) throw new Error("it has no LC_UUID, so it can't get an ID of its own");
  if (second !== undefined) throw new Error("it has more than one LC_UUID");
  return offset;
}

interface Program {
  path: string;
  /** The ID it must have. */
  id: string;
  offsets: number[];
  /** The IDs it has now, one per slice. */
  now: string[];
}

function readProgram(bundleId: string, path: string): Program {
  try {
    const file = readFileSync(path);
    const offsets = uuidOffsets(file);
    const now = offsets.map((offset) => format(file.subarray(offset, offset + 16)));
    return { path, id: programId(bundleId, basename(path)), offsets, now };
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`);
  }
}

/** Writes the derived IDs. Reads every program first, so a bad one leaves them all as they were. */
export function writeProgramIds(bundleId: string, paths: string[]): void {
  for (const { path, id, offsets, now } of paths.map((path) => readProgram(bundleId, path))) {
    if (now.every((current) => current === id)) continue;
    const bytes = Buffer.from(id.replaceAll("-", ""), "hex");
    const fd = openSync(path, "r+");
    try {
      for (const offset of offsets) writeSync(fd, bytes, 0, bytes.length, offset);
    } finally {
      closeSync(fd);
    }
  }
}

/** Throws unless every slice of every program has its derived ID; returns those IDs in order. */
export function checkProgramIds(bundleId: string, paths: string[]): string[] {
  return paths.map((path) => {
    const { id, now } = readProgram(bundleId, path);
    if (now.some((current) => current !== id)) throw new Error(`${path}: its ID is ${now.join(", ")}, not ${id}`);
    return id;
  });
}

function main([action, bundleId, ...paths]: string[]): void {
  if ((action !== "write" && action !== "check") || !bundleId || paths.length === 0) {
    console.error("usage: program-ids.ts write|check BUNDLE_ID PROGRAM...");
    process.exitCode = 2;
    return;
  }
  try {
    if (action === "write") writeProgramIds(bundleId, paths);
    else checkProgramIds(bundleId, paths).forEach((id, index) => console.log(`${basename(paths[index] ?? "")} has the ID ${id}`));
  } catch (error) {
    console.error(`program-ids: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) main(process.argv.slice(2));
