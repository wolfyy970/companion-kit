import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { checkProgramIds, programId, uuidOffsets, writeProgramIds } from "../scripts/program-ids.js";

const APP_ID = "com.example.notes";
const SHARED = Buffer.from("ccbfed26a3043df5a54a5ca4ecb69c1a", "hex");

/** A small made-up Mach-O file: a header, one other load command, the UUID, and some code. */
function macho({ bits = 64, big = false, uuids = [SHARED] }: { bits?: 32 | 64; big?: boolean; uuids?: Buffer[] } = {}): Buffer {
  const words = (...values: number[]) => {
    const out = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => (big ? out.writeUInt32BE(value, index * 4) : out.writeUInt32LE(value, index * 4)));
    return out;
  };
  // The other command holds the shared bytes too: they must be found by the header, not by searching.
  const commands = Buffer.concat([words(0x2a, 24), SHARED, ...uuids.flatMap((uuid) => [words(0x1b, 24), uuid])]);
  const header = words(bits === 64 ? 0xfeedfacf : 0xfeedface, 0x0100000c, 0, 2, 1 + uuids.length, commands.length, 0);
  return Buffer.concat([header, ...(bits === 64 ? [words(0)] : []), commands, SHARED, Buffer.from("code")]);
}

/** A universal file around some slices. */
function universal(slices: Buffer[], bits: 32 | 64 = 32): Buffer {
  const entrySize = bits === 64 ? 32 : 20;
  const table = Buffer.alloc(8 + slices.length * entrySize);
  table.writeUInt32BE(bits === 64 ? 0xcafebabf : 0xcafebabe, 0);
  table.writeUInt32BE(slices.length, 4);
  let start = table.length;
  slices.forEach((slice, index) => {
    const entry = 8 + index * entrySize;
    if (bits === 64) {
      table.writeBigUInt64BE(BigInt(start), entry + 8);
      table.writeBigUInt64BE(BigInt(slice.length), entry + 16);
    } else {
      table.writeUInt32BE(start, entry + 8);
      table.writeUInt32BE(slice.length, entry + 12);
    }
    start += slice.length;
  });
  return Buffer.concat([table, ...slices]);
}

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "program-ids-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, bytes: Buffer): string {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes, { mode: 0o755 });
  return path;
}

test("an app's IDs never change, and differ by app and by program", () => {
  // Written down on purpose: a new value here makes every installed app a stranger to macOS.
  expect(programId(APP_ID, "launcher")).toBe("78AD506E-3613-5BB5-B2CC-059CF7359CED");
  expect(programId(APP_ID, "bun")).toBe("FBDC985A-9D22-5C22-A5A2-207BE4B546DB");
  expect(programId("com.example.notes.dev", "launcher")).not.toBe(programId(APP_ID, "launcher"));
});

const kinds: Array<[string, Buffer, number]> = [
  ["64-bit", macho(), 1],
  ["32-bit", macho({ bits: 32 }), 1],
  ["big-endian", macho({ big: true }), 1],
  ["universal", universal([macho(), macho({ uuids: [Buffer.alloc(16, 7)] })]), 2],
  ["universal with 64-bit offsets", universal([macho(), macho({ bits: 32 })], 64), 2],
];
for (const [kind, before, slices] of kinds) {
  test(`a ${kind} file gets its ID in every slice, and nothing else changes`, () => {
    const path = file("launcher", before);
    expect(() => checkProgramIds(APP_ID, [path])).toThrow("not ");
    writeProgramIds(APP_ID, [path]);
    expect(checkProgramIds(APP_ID, [path])).toEqual([programId(APP_ID, "launcher")]);

    const offsets = uuidOffsets(before);
    expect(offsets).toHaveLength(slices);
    const wanted = Buffer.from(before);
    for (const offset of offsets) wanted.write(programId(APP_ID, "launcher").replaceAll("-", ""), offset, "hex");
    expect(readFileSync(path).equals(wanted)).toBe(true);
  });
}

test("a second run doesn't touch the file", () => {
  const path = file("bun", macho());
  writeProgramIds(APP_ID, [path]);
  const { mtimeNs } = statSync(path, { bigint: true });
  writeProgramIds(APP_ID, [path]);
  expect(statSync(path, { bigint: true }).mtimeNs).toBe(mtimeNs);
});

const cut = macho();
const wrongSize = macho();
wrongSize.writeUInt32LE(0, 32 + 4);
const bad: Array<[string, Buffer, string]> = [
  ["a script", Buffer.from("#!/bin/bash\necho this is not a program at all\n"), "not a Mach-O file"],
  ["an empty file", Buffer.alloc(0), "not a Mach-O file"],
  ["a file without an LC_UUID", macho({ uuids: [] }), "no LC_UUID"],
  ["a file with two", macho({ uuids: [SHARED, SHARED] }), "more than one LC_UUID"],
  ["a universal file with one slice lacking it", universal([macho(), macho({ uuids: [] })]), "slice 2 of 2: it has no LC_UUID"],
  ["a universal file cut short", universal([macho(), macho()]).subarray(0, -10), "slice 2 of 2 reaches past the end"],
  ["a universal file without slices", universal([]), "list of slices is damaged"],
  ["load commands cut short", cut.subarray(0, 60), "load commands are damaged"],
  ["a load command of no size", wrongSize, "load commands are damaged"],
];
for (const [what, bytes, message] of bad) {
  test(`${what} is refused, and the program beside it stays as it was`, () => {
    const good = file("launcher", macho());
    const path = file("bun", bytes);
    expect(() => writeProgramIds(APP_ID, [good, path])).toThrow(message);
    expect(() => writeProgramIds(APP_ID, [good, path])).toThrow(path);
    expect(readFileSync(good).equals(macho())).toBe(true);
  });
}

/** Runs sign-app.sh on a made-up app, with `codesign` replaced by a shell script. */
function signApp(codesign: string, launcher = macho()) {
  const app = join(dir, "Notes.app");
  file("Notes.app/Contents/Info.plist", Buffer.from("<plist/>"));
  const programs = [file("Notes.app/Contents/MacOS/launcher", launcher), file("Notes.app/Contents/MacOS/bun", macho())];
  file("tools/codesign", Buffer.from(`#!/bin/bash\necho "$*" >> "${dir}/signed"\n${codesign}\n`));
  const run = spawnSync("bash", [join(import.meta.dir, "../scripts/sign-app.sh"), app, APP_ID], {
    encoding: "utf8",
    env: { ...process.env, PATH: [join(dir, "tools"), dirname(process.execPath), process.env.PATH].join(delimiter) },
  });
  return { ...run, programs };
}
const NAMES_ITSELF = `if [ "$1" = -dv ]; then echo "Identifier=${APP_ID}" >&2; fi`;

test("sign-app.sh writes the IDs before it signs", () => {
  const ids = [programId(APP_ID, "launcher"), programId(APP_ID, "bun")];
  const inFile = `$(od -An -v -tx1 "${dir}/Notes.app/Contents/MacOS/bun" | tr -d ' \\n')`;
  const sees = `case "${inFile}" in *${programId(APP_ID, "bun").replaceAll("-", "").toLowerCase()}*) ;; *) echo "signed too early" >&2; exit 1 ;; esac`;
  const run = signApp(`${sees}\n${NAMES_ITSELF}`);
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(checkProgramIds(APP_ID, run.programs)).toEqual(ids);
  for (const id of ids) expect(run.stdout).toContain(id);
});

test("sign-app.sh fails when the signed app doesn't have the IDs", () => {
  const shared = file("shared", macho());
  const run = signApp(`${NAMES_ITSELF}\ncp "${shared}" "${dir}/Notes.app/Contents/MacOS/launcher"`);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("CCBFED26-A304-3DF5-A54A-5CA4ECB69C1A, not ");
});

test("sign-app.sh signs nothing when a program can't get an ID", () => {
  const run = signApp(NAMES_ITSELF, macho({ uuids: [] }));
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("no LC_UUID");
  expect(() => statSync(join(dir, "signed"))).toThrow();
});
