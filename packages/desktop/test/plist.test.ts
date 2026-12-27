import { expect, test } from "bun:test";
import {
  buildPlistEntries,
  injectInfoPlist,
  parseCliArgs,
  plistJson,
} from "../scripts/post-build-plist.js";

type Plist = Record<string, unknown>;

/**
 * A fake PlistBuddy/plutil over an in-memory Info.plist. It replays the command sequence
 * `injectInfoPlist` issues and, like the real PlistBuddy, turns a missing parent into an
 * implicit dict: `Set :CFBundleURLTypes:0:CFBundleURLSchemes:0 myapp` on an empty plist
 * produced `CFBundleURLTypes = { 0 = { CFBundleURLSchemes = { 0 = myapp } } }` in 0.1.0.
 * `plutil -convert json -o - <plist>` returns the JSON of the resulting document.
 */
function fakePlist(initial: Plist): {
  buddy: (args: string[]) => { status: number; stdout?: string; stderr?: string };
  binary: (cmd: string, args: string[]) => { status: number; stdout?: string; stderr?: string };
  doc: () => Plist;
  commands: string[];
  binaries: string[];
} {
  const doc: Plist = JSON.parse(JSON.stringify(initial)) as Plist;
  const commands: string[] = [];
  const binaries: string[] = [];

  /** Walk to the parent container, creating implicit dicts for missing parents. */
  function implicitParent(segments: string[]): Record<string, unknown> {
    let node: Record<string, unknown> = doc;
    for (const key of segments.slice(0, -1)) {
      const next = node[key];
      if (next === undefined || next === null || typeof next !== "object") {
        node[key] = {};
      }
      node = node[key] as Record<string, unknown>;
    }
    return node;
  }

  /** Walk to an existing container; undefined when any segment is missing or scalar. */
  function existingParent(segments: string[]): Record<string, unknown> | undefined {
    let node: Record<string, unknown> = doc;
    for (const key of segments.slice(0, -1)) {
      const next = node[key];
      if (next === undefined || typeof next !== "object") return undefined;
      node = next as Record<string, unknown>;
    }
    return node;
  }

  const buddy = (args: string[]) => {
    const command = args[1] ?? "";
    commands.push(command);
    const parts = command.trim().split(/\s+/);
    const verb = parts[0] ?? "";
    const rawPath = parts[1] ?? "";
    const segments = rawPath.replace(/^:/, "").split(":").filter((part) => part.length > 0);
    const key = segments[segments.length - 1] ?? "";
    if (verb === "Set") {
      if (segments.length === 1) return { status: 1, stderr: "Unrecognized verb" };
      const parent = implicitParent(segments);
      parent[key] = parts.slice(2).join(" ");
      return { status: 0, stdout: "", stderr: "" };
    }
    if (verb === "Delete") {
      const parent = existingParent(segments);
      if (!parent || parent[key] === undefined) return { status: 1, stderr: "Does Not Exist" };
      delete parent[key];
      return { status: 0, stdout: "", stderr: "" };
    }
    if (verb === "Add") {
      const type = parts[2] ?? "";
      const existing = existingParent(segments);
      if (existing && typeof existing === "object" && key in existing) {
        return { status: 1, stderr: "Entry Already Exists" };
      }
      if (parts[2] === "string" || parts[2] === "array" || parts[2] === "dict") {
        const parent = implicitParent(segments);
        parent[key] = type === "array" ? [] : type === "dict" ? {} : parts.slice(3).join(" ");
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 1, stderr: `Unknown type ${type}` };
    }
    return { status: 1, stderr: `Unknown verb ${verb}` };
  };

  const binary = (cmd: string, args: string[]) => {
    binaries.push(cmd);
    if (cmd === "/usr/bin/plutil") {
      return { status: 0, stdout: JSON.stringify(doc), stderr: "" };
    }
    return { status: 1, stderr: `unexpected binary ${cmd}: ${args.join(" ")}` };
  };

  return { buddy, binary, doc: () => doc, commands, binaries };
}

function isDict(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

test("replaces a dict-keyed-0 CFBundleURLSchemes and NSBonjourServices with real arrays", () => {
  // The exact broken shape shipped by the @companion/desktop@0.1.0 leaf-only PlistBuddy bug.
  const fake = fakePlist({
    CFBundleIdentifier: "io.acme.desktop",
    CFBundleURLTypes: [{ CFBundleURLName: "acme", CFBundleURLSchemes: { "0": "acme" } }],
    NSBonjourServices: { "0": "_acme._tcp" },
  });
  const result = injectInfoPlist(
    "/fake/Info.plist",
    { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
    { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
  );
  expect(result.applied).toBe(true);

  const doc = fake.doc();
  const urlTypes = doc.CFBundleURLTypes;
  expect(Array.isArray(urlTypes)).toBe(true);
  const first = (urlTypes as unknown[])[0];
  expect(isDict(first)).toBe(true);
  expect((first as Record<string, unknown>).CFBundleURLSchemes).toEqual(["acme"]);
  expect((first as Record<string, unknown>).CFBundleURLName).toBe("acme");
  expect(doc.NSBonjourServices).toEqual(["_acme._tcp"]);
  expect(doc.CFBundleIdentifier).toBe("io.acme.desktop");
});

test("fresh Info.plist with neither key present gets genuine array containers", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  injectInfoPlist(
    "/fake/Info.plist",
    { urlScheme: "acme-app", bonjourServiceType: "_acme-app._tcp" },
    { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
  );
  const doc = fake.doc();
  expect(Array.isArray(doc.CFBundleURLTypes)).toBe(true);
  const first = (doc.CFBundleURLTypes as unknown[])[0] as Record<string, unknown>;
  expect(first.CFBundleURLSchemes).toEqual(["acme-app"]);
  expect(doc.NSBonjourServices).toEqual(["_acme-app._tcp"]);
  // No implicit dict keyed 0 anywhere in the rebuilt containers.
  expect(isDict(first.CFBundleURLSchemes)).toBe(false);
  expect(isDict(doc.NSBonjourServices)).toBe(false);
});

test("deletes before adding so existing values are replaced, not appended", () => {
  const fake = fakePlist({
    CFBundleURLTypes: [{ CFBundleURLName: "old", CFBundleURLSchemes: { "0": "old" } }],
    NSBonjourServices: { "0": "_old._tcp" },
  });
  injectInfoPlist(
    "/fake/Info.plist",
    { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
    { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
  );
  expect(fake.commands[0]).toBe("Delete :CFBundleURLTypes");
  expect(fake.commands).toContain("Add :CFBundleURLTypes array");
  expect(fake.commands).toContain("Add :CFBundleURLTypes:0 dict");
  expect(fake.commands).toContain("Add :CFBundleURLTypes:0:CFBundleURLSchemes array");
  expect(fake.commands).toContain("Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string acme");
  expect(fake.commands).toContain("Delete :NSBonjourServices");
  expect(fake.commands).toContain("Add :NSBonjourServices array");
  expect(fake.commands).toContain("Add :NSBonjourServices:0 string _acme._tcp");
});

test("urlScheme-only config leaves NSBonjourServices alone and still verifies the array", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  const result = injectInfoPlist(
    "/fake/Info.plist",
    { urlScheme: "acme://" },
    { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
  );
  expect(result.applied).toBe(true);
  expect(result.bonjourServiceType).toBeUndefined();
  const doc = fake.doc();
  expect(doc.CFBundleURLTypes).toEqual([{ CFBundleURLName: "acme", CFBundleURLSchemes: ["acme"] }]);
  expect("NSBonjourServices" in doc).toBe(false);
});

test("bonjourServiceType-only config adds only NSBonjourServices and verifies it", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  const result = injectInfoPlist(
    "/fake/Info.plist",
    { bonjourServiceType: "_acme._tcp" },
    { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
  );
  expect(result.applied).toBe(true);
  expect(result.urlScheme).toBeUndefined();
  const doc = fake.doc();
  expect(doc.NSBonjourServices).toEqual(["_acme._tcp"]);
  expect("CFBundleURLTypes" in doc).toBe(false);
  expect(fake.commands.some((c) => c.includes("CFBundleURLTypes"))).toBe(false);
});

test("readback verification refuses a dict where an array belongs", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  // What a broken injector would leave behind: CFBundleURLSchemes as a dict keyed 0.
  const dictKeyed0 = () => ({
    status: 0,
    stdout: JSON.stringify({
      CFBundleURLTypes: [{ CFBundleURLName: "acme", CFBundleURLSchemes: { "0": "acme" } }],
      NSBonjourServices: ["_acme._tcp"],
    }),
    stderr: "",
  });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: dictKeyed0 },
    ),
  ).toThrow(/CFBundleURLTypes\[0\]\.CFBundleURLSchemes is \{"0":"acme"\}/);
});

test("readback verification refuses a wrong Bonjour service or wrong scheme", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  const wrongService = () => ({
    status: 0,
    stdout: JSON.stringify({
      CFBundleURLTypes: [{ CFBundleURLName: "acme", CFBundleURLSchemes: ["acme"] }],
      NSBonjourServices: ["_other._tcp"],
    }),
    stderr: "",
  });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: wrongService },
    ),
  ).toThrow(/NSBonjourServices is \["_other\._tcp"\], expected an array containing "_acme\._tcp"/);

  const wrongScheme = () => ({
    status: 0,
    stdout: JSON.stringify({
      CFBundleURLTypes: [{ CFBundleURLName: "acme", CFBundleURLSchemes: ["acme-dev"] }],
    }),
    stderr: "",
  });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: wrongScheme },
    ),
  ).toThrow(/CFBundleURLSchemes is \["acme-dev"\], expected an array containing "acme"/);

  const missingUrlTypes = () => ({
    status: 0,
    stdout: JSON.stringify({ NSBonjourServices: ["_acme._tcp"] }),
    stderr: "",
  });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: missingUrlTypes },
    ),
  ).toThrow(/CFBundleURLTypes is undefined, expected an array/);
});

test("plutil failure during verification is surfaced, not swallowed", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  const unreadable = () => ({ status: 1, stderr: "Invalid plist" });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: unreadable },
    ),
  ).toThrow(/plutil could not read .*Invalid plist/);
});

test("injects and verifies both entries end to end with the fake plist", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
    ),
  ).not.toThrow();
  expect(fake.binaries).toEqual(["/usr/bin/plutil"]);
});

test("validation rejects bad configs before touching the plist", () => {
  const existingUrlTypes = [{ CFBundleURLName: "existing", CFBundleURLSchemes: ["existing"] }];
  const fake = fakePlist({
    CFBundleIdentifier: "io.acme.desktop",
    CFBundleURLTypes: existingUrlTypes,
  });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "bad scheme" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
    ),
  ).toThrow(/invalid url scheme/);
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { bonjourServiceType: "not-a-service" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
    ),
  ).toThrow(/invalid Bonjour service type/);
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { urlScheme: "acme", bonjourServiceType: "not-a-service" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
    ),
  ).toThrow(/invalid Bonjour service type/);
  expect(fake.commands).toEqual([]);
  expect(fake.binaries).toEqual([]);
  expect(fake.doc().CFBundleURLTypes).toEqual(existingUrlTypes);
});

test("buildPlistEntries keeps its shape and rejects bad input", () => {
  expect(buildPlistEntries({ urlScheme: "acme", bonjourServiceType: "_acme._tcp" })).toEqual([
    { key: "CFBundleURLTypes:0:CFBundleURLSchemes:0", value: "acme" },
    { key: "CFBundleURLTypes:0:CFBundleURLName", value: "acme" },
    { key: "NSBonjourServices:0", value: "_acme._tcp" },
  ]);
  expect(buildPlistEntries({ urlScheme: "acme://" })).toEqual([
    { key: "CFBundleURLTypes:0:CFBundleURLSchemes:0", value: "acme" },
    { key: "CFBundleURLTypes:0:CFBundleURLName", value: "acme" },
  ]);
  expect(buildPlistEntries({})).toEqual([]);
  expect(() => buildPlistEntries({ urlScheme: "bad scheme" })).toThrow();
  expect(() => buildPlistEntries({ bonjourServiceType: "_acme._http" })).toThrow();
});

test("injection is skipped off darwin and without config", () => {
  const fake = fakePlist({ CFBundleIdentifier: "io.acme.desktop" });
  const offDarwin = injectInfoPlist(
    "/fake/Info.plist",
    { urlScheme: "acme" },
    { platform: "linux", runner: fake.buddy, binaryRunner: fake.binary },
  );
  expect(offDarwin.applied).toBe(false);
  expect(offDarwin.reason).toContain("non-darwin");
  const empty = injectInfoPlist(
    "/fake/Info.plist",
    {},
    { platform: "darwin", runner: fake.buddy, binaryRunner: fake.binary },
  );
  expect(empty.applied).toBe(false);
  expect(empty.reason).toContain("no url scheme");
  expect(fake.commands).toEqual([]);
  expect(fake.binaries).toEqual([]);
});

test("plistJson fails loudly when plutil fails or returns a non-object", () => {
  const failing = () => ({ status: 1, stderr: "boom" });
  expect(() => plistJson("/fake/Info.plist", failing)).toThrow(/plutil could not read/);
  const notObject = () => ({ status: 0, stdout: "[]", stderr: "" });
  expect(() => plistJson("/fake/Info.plist", notObject)).toThrow(/did not parse as a JSON object/);
  const notJson = () => ({ status: 0, stdout: "not json", stderr: "" });
  expect(() => plistJson("/fake/Info.plist", notJson)).toThrow(/is not JSON/);
  const nested = () => ({
    status: 0,
    stdout: JSON.stringify({ NSBonjourServices: ["_acme._tcp"] }),
    stderr: "",
  });
  expect(plistJson("/fake/Info.plist", nested)).toEqual({ NSBonjourServices: ["_acme._tcp"] });
});

test("parseCliArgs reads --plist, --scheme, --bonjour and --config", () => {
  expect(parseCliArgs(["--plist", "/x/Info.plist", "--scheme", "acme", "--bonjour", "_acme._tcp"])).toEqual({
    plist: "/x/Info.plist",
    config: { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
  });
  expect(
    parseCliArgs(["--plist", "/x/Info.plist", "--config", JSON.stringify({ urlScheme: "acme" })]),
  ).toEqual({ plist: "/x/Info.plist", config: { urlScheme: "acme" } });
});

test("a legacy dict-keyed-0 CFBundleURLTypes is flagged when only Bonjour is configured", () => {
  // No scheme was requested, so nothing rewrote CFBundleURLTypes: a dict there is left over
  // from an older injector and must still fail the build.
  const fake = fakePlist({
    CFBundleIdentifier: "io.acme.desktop",
    CFBundleURLTypes: { "0": { CFBundleURLSchemes: { "0": "acme" } } },
  });
  const legacyReadback = () => ({
    status: 0,
    stdout: JSON.stringify({
      CFBundleIdentifier: "io.acme.desktop",
      CFBundleURLTypes: { "0": { CFBundleURLSchemes: { "0": "acme" } } },
      NSBonjourServices: ["_acme._tcp"],
    }),
    stderr: "",
  });
  expect(() =>
    injectInfoPlist(
      "/fake/Info.plist",
      { bonjourServiceType: "_acme._tcp" },
      { platform: "darwin", runner: fake.buddy, binaryRunner: legacyReadback },
    ),
  ).toThrow(/CFBundleURLTypes is \{"0":\{"CFBundleURLSchemes":\{"0":"acme"\}\}\}, expected an array/);
});
