import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_TRAFFIC_LIGHT_OFFSET,
  assertValidDesktopConfig,
  loginAgentFilename,
  resolveInstalledAppPath,
  resolveKeychainService,
  resolveLegacyKeychainServices,
  resolveLegacyStateDirs,
  resolveStateDir,
  resolveTrafficLightOffset,
  resolveWindowSize,
  type CompanionDesktopConfig,
} from "../src/host/config.js";

const CONFIG: CompanionDesktopConfig = {
  appId: "io.acme.desktop",
  appName: "Acme",
  urlScheme: "acme",
  bonjourServiceType: "_acme._tcp",
  wellKnownPath: "/.well-known/acme.json",
  tokenPrefix: "ac_",
  stateDirName: "Acme",
  legacyStateDirNames: ["AcmeLegacy"],
  legacyKeychainServices: ["io.acme.old", "io.acme.older"],
  profile: "rpc",
};

test("resolveStateDir uses macOS Application Support path on darwin", () => {
  const home = ["/Users", "tester"].join("/");
  expect(resolveStateDir(CONFIG, "darwin", home)).toBe(join(home, "Library", "Application Support", "Acme"));
  expect(resolveStateDir(CONFIG, "darwin", home)).toBe(`${home}/Library/Application Support/Acme`);
});

test("resolveStateDir uses ~/.config on Linux (XDG when set)", () => {
  const home = ["/home", "tester"].join("/");
  const prevXdg = process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_CONFIG_HOME;
  try {
    expect(resolveStateDir(CONFIG, "linux", home)).toBe(`${home}/.config/Acme`);
    process.env.XDG_CONFIG_HOME = "/custom/xdg";
    expect(resolveStateDir(CONFIG, "linux", home)).toBe("/custom/xdg/Acme");
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
  }
});

test("resolveStateDir defaults to the running home directory", () => {
  const dir = resolveStateDir(CONFIG, "darwin");
  expect(dir.startsWith(homedir())).toBe(true);
  expect(dir.endsWith(join("Library", "Application Support", "Acme"))).toBe(true);
});

test("legacy state dirs and keychain services resolve in order", () => {
  const darwinHome = ["/Users", "tester"].join("/");
  expect(resolveLegacyStateDirs(CONFIG, "darwin", darwinHome)).toEqual([
    `${darwinHome}/Library/Application Support/AcmeLegacy`,
  ]);
  expect(resolveLegacyKeychainServices(CONFIG)).toEqual(["io.acme.old", "io.acme.older"]);
  expect(resolveKeychainService(CONFIG)).toBe("io.acme.desktop");
  expect(resolveLegacyKeychainServices({})).toEqual([]);
});

test("trafficLightOffset defaults to { x: 10, y: 10 } and window size falls back", () => {
  expect(resolveTrafficLightOffset(CONFIG)).toEqual({ x: 10, y: 10 });
  expect(DEFAULT_TRAFFIC_LIGHT_OFFSET).toEqual({ x: 10, y: 10 });
  expect(resolveTrafficLightOffset({ trafficLightOffset: { x: 20, y: 30 } })).toEqual({ x: 20, y: 30 });
  const size = resolveWindowSize({});
  expect(size.width).toBeGreaterThan(0);
  expect(size.height).toBeGreaterThan(0);
  expect(resolveWindowSize({ defaultWindowSize: { width: 900, height: 600 } })).toEqual({ width: 900, height: 600 });
});

test("login agent filename and installed app path derive from config", () => {
  expect(loginAgentFilename(CONFIG)).toBe("io.acme.desktop.login.plist");
  expect(resolveInstalledAppPath(CONFIG)).toBe("/Applications/Acme.app");
  expect(resolveInstalledAppPath({ appName: "Acme", installedAppPath: "/opt/Acme.app" })).toBe("/opt/Acme.app");
});

test("assertValidDesktopConfig accepts a good config and rejects bad fields", () => {
  expect(() => assertValidDesktopConfig(CONFIG)).not.toThrow();
  expect(() => assertValidDesktopConfig({ ...CONFIG, appId: "has space" })).toThrow();
  expect(() => assertValidDesktopConfig({ ...CONFIG, urlScheme: "acme://" })).toThrow();
  expect(() => assertValidDesktopConfig({ ...CONFIG, bonjourServiceType: "acme" })).toThrow();
  expect(() => assertValidDesktopConfig({ ...CONFIG, wellKnownPath: "no-slash" })).toThrow();
  expect(() => assertValidDesktopConfig({ ...CONFIG, stateDirName: "a/b" })).toThrow();
  expect(() => assertValidDesktopConfig({ ...CONFIG, profile: "other" as "rpc" })).toThrow();
});
