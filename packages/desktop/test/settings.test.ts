import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMainWindowOptions,
  checkForUpdate,
  defaultDesktopSettings,
  loadSettings,
  saveSettings,
  updateSettings,
} from "../src/host/index.js";
import { buildPlistEntries, injectInfoPlist } from "../scripts/post-build-plist.js";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "ck-set-"));
}

test("settings round-trip atomically and legacy dir is used as fallback", () => {
  const base = tmp();
  try {
    const primary = join(base, "primary");
    const legacy = join(base, "legacy");
    saveSettings(legacy, { ...defaultDesktopSettings(), theme: "dark" });
    // Primary has nothing yet, so the legacy dir is read.
    const fromLegacy = loadSettings(primary, [legacy]);
    expect(fromLegacy.theme).toBe("dark");

    updateSettings(primary, { theme: "light", launchAtLogin: true }, [legacy]);
    const fromPrimary = loadSettings(primary, [legacy]);
    expect(fromPrimary.theme).toBe("light");
    expect(fromPrimary.launchAtLogin).toBe(true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("window options use hiddenInset + default traffic light offset and proxy rules", () => {
  const opts = buildMainWindowOptions({
    config: { appName: "Acme", defaultWindowSize: { width: 1000, height: 700 } },
    url: "http://127.0.0.1:5000/_desktop/unlock?code=abc",
    proxyOrigin: "http://127.0.0.1:5000",
  });
  expect(opts.titleBarStyle).toBe("hiddenInset");
  expect(opts.trafficLightOffset).toEqual({ x: 10, y: 10 });
  expect(opts.frame).toMatchObject({ width: 1000, height: 700 });
  const rules = JSON.parse(opts.navigationRules) as string[];
  expect(rules).toContain("^*");
  expect(rules).toContain("http://127.0.0.1:5000/*");
});

test("checkForUpdate reports an available update from a feed", async () => {
  const result = await checkForUpdate({
    currentVersion: "1.0.0",
    feedUrl: "https://feed.example/latest.json",
    fetchImpl: async () => new Response(JSON.stringify({ version: "1.4.0", url: "https://dl.example" }), { status: 200 }),
  });
  expect(result.updateAvailable).toBe(true);
  expect(result.latestVersion).toBe("1.4.0");

  const upToDate = await checkForUpdate({
    currentVersion: "2.0.0",
    feedUrl: "https://feed.example/latest.json",
    fetchImpl: async () => new Response(JSON.stringify({ version: "2.0.0" }), { status: 200 }),
  });
  expect(upToDate.updateAvailable).toBe(false);
});

test("post-build-plist builds entries and skips injection off darwin", () => {
  const entries = buildPlistEntries({ urlScheme: "acme", bonjourServiceType: "_acme._tcp" });
  expect(entries).toContainEqual({ key: "CFBundleURLTypes:0:CFBundleURLSchemes:0", value: "acme" });
  expect(entries).toContainEqual({ key: "NSBonjourServices:0", value: "_acme._tcp" });
  expect(() => buildPlistEntries({ urlScheme: "bad scheme" })).toThrow();

  const skipped = injectInfoPlist("/tmp/Info.plist", { urlScheme: "acme" }, { platform: "linux" });
  expect(skipped.applied).toBe(false);

  const calls: string[] = [];
  const applied = injectInfoPlist(
    "/tmp/Info.plist",
    { urlScheme: "acme", bonjourServiceType: "_acme._tcp" },
    {
      platform: "darwin",
      runner: (args) => {
        calls.push(args.join(" "));
        return { status: 0 };
      },
      // Shape verification is covered end to end in plist.test.ts; this only checks the
      // happy-path wiring of the plutil -convert json readback.
      binaryRunner: () => ({
        status: 0,
        stdout: JSON.stringify({
          CFBundleURLTypes: [{ CFBundleURLName: "acme", CFBundleURLSchemes: ["acme"] }],
          NSBonjourServices: ["_acme._tcp"],
        }),
      }),
    },
  );
  expect(applied.applied).toBe(true);
  expect(calls.some((c) => c.includes("Add :CFBundleURLTypes array"))).toBe(true);
  expect(calls.some((c) => c.includes("Add :CFBundleURLTypes:0:CFBundleURLSchemes array"))).toBe(true);
  expect(calls.some((c) => c.includes("CFBundleURLSchemes:0 string acme"))).toBe(true);
  expect(calls.some((c) => c.includes("Add :NSBonjourServices array"))).toBe(true);
  expect(calls.some((c) => c.includes("NSBonjourServices:0 string _acme._tcp"))).toBe(true);
});
