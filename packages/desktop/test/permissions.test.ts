import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPermission, type PermissionOptions, type PermissionState } from "../src/permissions/index.js";
import { isAtLeast, runningApp, settingsPage } from "../src/permissions/mac.js";
import { madeUpTime, settle } from "./made-up-network.js";

const PRIVACY = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension";

function setUp(o: Partial<PermissionOptions> & { version?: string; says?: PermissionState } = {}) {
  const { version = "27.0.1", says = "denied", ...more } = o;
  const time = madeUpTime();
  const opened: string[][] = [];
  const mac = { version, open: async (args: string[]) => (opened.push(args), true) };
  const now = { says, checks: 0 };
  const permission = createPermission({
    id: "local-network",
    subject: { name: "Notes", path: "/Applications/Notes.app" },
    read: async () => (now.checks++, now.says),
    time,
    mac,
    ...more,
  });
  const seen: string[] = [];
  const stop = permission.watch((v) => seen.push([v.state, v.waitsFor].filter(Boolean).join(" ")));
  return { time, opened, now, permission, seen, stop, state: () => permission.view().state };
}

describe("Local Network", () => {
  test("nothing is checked before a press, since the first check makes macOS ask", async () => {
    const t = setUp();
    t.permission.focus(true);
    await t.time.pass(60_000);
    expect(t.state()).toBe("before");
    expect(t.now.checks).toBe(0);
    expect(t.opened).toEqual([]);
  });

  test("asked, then allowed: it is granted by itself, and nothing is checked after that", async () => {
    const t = setUp();
    await t.permission.act({ do: "ask" });
    t.permission.focus(false); // macOS's question.
    await t.time.pass(30_000);
    expect(t.seen).toEqual(["before", "waiting answer"]);
    t.now.says = "granted";
    await t.time.pass(1000);
    expect(t.seen).toEqual(["before", "waiting answer", "granted"]);
    const { checks } = t.now;
    await t.time.pass(60_000);
    expect(t.now.checks).toBe(checks);
    expect(t.time.waiting()).toBe(0);
  });

  test("asked and refused: denied after ten seconds, and only with the focus back", async () => {
    const t = setUp();
    await t.permission.act({ do: "ask" });
    await t.time.pass(9000);
    expect(t.state()).toBe("waiting");
    t.permission.focus(false);
    await t.time.pass(20_000);
    expect(t.state()).toBe("waiting");
    t.permission.focus(true);
    await settle();
    expect(t.state()).toBe("denied");
    expect(t.time.waiting()).toBe(0);
    await t.permission.act({ do: "ask" }); // macOS asks once.
    expect(t.state()).toBe("denied");
  });

  test("denied, then turned on in System Settings: granted within a second, without a restart", async () => {
    const t = setUp({ asked: true });
    await t.time.pass(11_000);
    expect(t.seen).toEqual(["checking", "denied"]);
    expect(t.opened).toEqual([]); // Never unasked.
    await t.permission.act({ do: "open-settings" });
    expect(t.opened).toEqual([[PRIVACY]]);
    t.permission.focus(false);
    await t.time.pass(300_000);
    expect(t.state()).toBe("waiting");
    t.now.says = "granted";
    await t.time.pass(1000);
    expect(t.permission.view()).toMatchObject({ state: "granted", needsRestart: false });
  });

  test("back from System Settings with nothing turned on: denied again, but not in the first ten seconds", async () => {
    const t = setUp({ asked: true });
    await t.time.pass(11_000);
    await t.permission.act({ do: "open-settings" });
    t.permission.focus(false);
    await t.time.pass(3000);
    t.permission.focus(true);
    await settle();
    expect(t.state()).toBe("waiting");
    await t.time.pass(8000);
    expect(t.state()).toBe("denied");
    expect(t.time.waiting()).toBe(0);
  });

  test("granted: one no isn't enough, and a second one a second later is", async () => {
    const t = setUp({ asked: true, says: "granted" });
    await settle();
    expect(t.state()).toBe("granted");
    t.now.says = "denied";
    t.permission.focus(true);
    await settle();
    expect(t.state()).toBe("granted");
    t.now.says = "granted";
    await t.time.pass(1000);
    expect(t.state()).toBe("granted");
    expect(t.time.waiting()).toBe(0);
    t.now.says = "denied";
    t.permission.focus(true);
    await t.time.pass(1000);
    expect(t.state()).toBe("denied");
  });

  test("turned on by the person alone: seen when they come back to the window", async () => {
    const t = setUp({ asked: true });
    await t.time.pass(11_000);
    t.now.says = "granted";
    await t.time.pass(60_000);
    expect(t.state()).toBe("denied");
    t.permission.focus(true);
    await settle();
    expect(t.state()).toBe("granted");
  });

  test("nothing is checked while nobody listens, and nothing after close", async () => {
    const t = setUp();
    await t.permission.act({ do: "ask" });
    t.stop();
    const { checks } = t.now;
    await t.time.pass(60_000);
    expect(t.now.checks).toBe(checks);
    t.now.says = "granted";
    const stop = t.permission.watch(() => {});
    await t.time.pass(1000);
    expect(t.state()).toBe("granted");
    stop();
    t.permission.close();
    t.permission.focus(true);
    await settle();
    expect(t.time.waiting()).toBe(0);
  });
});

describe("Full Disk Access", () => {
  const disk = (o: Parameters<typeof setUp>[0] = {}) => setUp({ id: "full-disk-access", subject: { name: "Notes Collector", path: "/Applications/Notes Collector.app" }, ...o });

  test("before, waiting, not now, and opened again", async () => {
    const t = disk();
    await settle();
    expect(t.seen).toEqual(["checking", "before"]);
    await t.permission.act({ do: "open-settings" });
    expect(t.opened).toEqual([[`${PRIVACY}?Privacy_AllFiles`]]);
    await t.time.pass(60_000);
    expect(t.state()).toBe("waiting"); // A no while they are at it isn't an answer.
    await t.permission.act({ do: "later" });
    expect(t.state()).toBe("denied");
    expect(t.time.waiting()).toBe(0);
    await t.permission.act({ do: "show-in-finder" });
    expect(t.opened.at(-1)).toEqual(["-R", "/Applications/Notes Collector.app"]);
    await t.permission.act({ do: "open-settings" });
    t.now.says = "granted";
    await t.time.pass(1000);
    expect(t.state()).toBe("granted");
  });

  test("an address that macOS can't open is followed by the next", async () => {
    const tried: string[] = [];
    const t = disk({ mac: { version: "15.3.1", open: async ([address]) => tried.push(address!) > 1 } });
    await t.permission.act({ do: "open-settings" });
    expect(tried).toEqual([`${PRIVACY}?Privacy_AllFiles`, "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"]);
  });

  test("a restart is offered only when the app can, after the way through System Settings, with a no", async () => {
    const folder = mkdtempSync(join(tmpdir(), "parts-"));
    try {
      const file = join(folder, "is-a-file");
      writeFileSync(file, "");
      const parts = [{ id: "a", label: "Messages", file: join(file, "below") }]; // It can't be opened, and not because it isn't there.
      let restarts = 0;
      const t = setUp({ id: "full-disk-access", read: undefined as never, parts, restart: () => restarts++ });
      await settle();
      expect(t.permission.view()).toMatchObject({ state: "before", needsRestart: false });
      await t.permission.act({ do: "open-settings" });
      t.permission.focus(true);
      await settle();
      expect(t.permission.view()).toMatchObject({ state: "denied", needsRestart: true, parts: [{ id: "a", label: "Messages", on: false }] });
      await t.permission.act({ do: "restart" });
      expect(restarts).toBe(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("allowed in part is said by part, and adding the rest waits until there is something new", async () => {
    const folder = mkdtempSync(join(tmpdir(), "parts-"));
    try {
      const open = join(folder, "open");
      const shut = join(folder, "shut");
      writeFileSync(open, "");
      const parts = [
        { id: "safari", label: "Safari", file: open },
        { id: "messages", label: "Messages", file: join(open, "below") },
      ];
      const t = setUp({ id: "full-disk-access", read: undefined as never, parts, version: "27.3" });
      await settle();
      expect(t.permission.view()).toMatchObject({ state: "partly", opens: "privacy", add: "plus", parts: [{ on: true }, { on: false }] });
      await t.permission.act({ do: "open-settings" });
      expect(t.opened).toEqual([[PRIVACY]]);
      await t.time.pass(1000);
      await settle();
      expect(t.state()).toBe("waiting");
      await t.permission.act({ do: "later" });
      expect(t.state()).toBe("partly");
      await t.permission.act({ do: "open-settings" });
      writeFileSync(shut, "");
      parts[1]!.file = shut;
      t.permission.focus(true);
      await settle();
      expect(t.state()).toBe("granted");
      chmodSync(shut, 0o600);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

test("what is known about each macOS", () => {
  const at = (id: "local-network" | "full-disk-access", version: string | null) => settingsPage(id, { version });
  for (const version of ["15.3.1", "26.4", "27.0.1"]) {
    expect(at("local-network", version)).toMatchObject({ opens: "privacy", add: "asks", pageName: "Local Network" });
    expect(at("full-disk-access", version)).toMatchObject({ opens: "page", add: "drag" });
  }
  expect(at("local-network", "27.2")).toMatchObject({ opens: "privacy", add: "plus" });
  expect(at("full-disk-access", "27.2.1")).toMatchObject({ opens: "page", add: "drag" });
  expect(at("full-disk-access", "27.3")).toMatchObject({ opens: "privacy", add: "plus" });
  expect(at("full-disk-access", "28.0")).toMatchObject({ opens: "privacy" });
  // No address is known to open that page, on any version.
  for (const version of ["15.0", "27.0", "28.1", null]) for (const address of at("local-network", version).addresses) expect(address).not.toContain("?");
  expect(isAtLeast({ version: "14.7" }, 15)).toBe(false);
  expect(runningApp("/Applications/Notes.app/Contents/MacOS/bun")).toBe("/Applications/Notes.app");
  expect(runningApp("/usr/local/bin/bun")).toBeUndefined();
});
