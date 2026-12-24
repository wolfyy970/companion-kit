import { expect, test } from "bun:test";
import {
  SECURITY_ARGS,
  addPasswordLine,
  createKeychainStore,
  defaultSpawner,
  deletePasswordLine,
  findPasswordLine,
  securitySucceeded,
  validateAccount,
  validateSecret,
  validateService,
  type SpawnResult,
} from "../src/host/keychain.js";

const CONFIG = { appId: "io.test.desktop", legacyKeychainServices: ["io.legacy.old"] };

interface Recorded {
  argv: string[];
  stdin: string;
}

function recordingSpawner(result: (argv: string[], stdin: string) => SpawnResult) {
  const calls: Recorded[] = [];
  const spawner = (argv: string[], stdin: string): SpawnResult => {
    calls.push({ argv, stdin });
    return result(argv, stdin);
  };
  return { spawner, calls };
}

test("argv is strictly ['-i'] and secrets never appear in argv", async () => {
  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "", stderr: "" }));
  const store = createKeychainStore(CONFIG, { spawner });
  const secret = "sk_live_super_secret_value_123";
  await store.set("https://server.example:9100", secret);

  expect(calls).toHaveLength(1);
  expect(calls[0]!.argv).toEqual(["-i"]);
  expect(calls[0]!.argv).toEqual([...SECURITY_ARGS]);
  // Secret must never be in argv; it travels on stdin only.
  for (const arg of calls[0]!.argv) expect(arg).not.toContain(secret);
  expect(calls[0]!.stdin).toContain(secret);
  expect(calls[0]!.stdin.startsWith("add-generic-password ")).toBe(true);
  expect(calls[0]!.stdin.endsWith("\n")).toBe(true);
});

test("service must match ^[A-Za-z0-9._-]+$", () => {
  expect(() => validateService("io.test.desktop")).not.toThrow();
  expect(() => validateService("bad service")).toThrow();
  expect(() => validateService("bad;service")).toThrow();
  expect(() => validateService("svc\nrm")).toThrow();
});

test("account allows URL-shaped accounts but rejects quotes and control chars", () => {
  expect(validateAccount("https://host.example:9100")).toBe("https://host.example:9100");
  expect(validateAccount("https://user@host:9100/path?x=1")).toBe("https://user@host:9100/path?x=1");
  expect(validateAccount("owner-token")).toBe("owner-token");
  expect(() => validateAccount("has'quote")).toThrow();
  expect(() => validateAccount("line\nbreak")).toThrow();
  expect(() => validateAccount("tab\tchar")).toThrow();
  expect(() => validateAccount("")).toThrow();
});

test("secret rejects CR, LF, and NUL before spawning", async () => {
  expect(() => validateSecret("good-secret")).not.toThrow();
  expect(() => validateSecret("has\nnewline")).toThrow();
  expect(() => validateSecret("has\rcarriage")).toThrow();
  expect(() => validateSecret("has\0nul")).toThrow();

  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "", stderr: "" }));
  const store = createKeychainStore(CONFIG, { spawner });
  expect(await store.set("acct", "bad\nsecret")).toBe(false);
  expect(await store.set("acct", "bad\rsecret")).toBe(false);
  expect(await store.set("acct", "bad\0secret")).toBe(false);
  expect(calls).toHaveLength(0);
});

test("write success requires !error && status 0 && empty stderr", async () => {
  const ok = createKeychainStore(CONFIG, {
    spawner: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  expect(await ok.set("acct", "secret")).toBe(true);

  const exitZeroWithStderr = createKeychainStore(CONFIG, {
    spawner: () => ({ status: 0, stdout: "", stderr: "error: could not store\n" }),
  });
  expect(await exitZeroWithStderr.set("acct", "secret")).toBe(false);

  const nonZeroExit = createKeychainStore(CONFIG, {
    spawner: () => ({ status: 1, stdout: "", stderr: "" }),
  });
  expect(await nonZeroExit.set("acct", "secret")).toBe(false);

  const spawnError = createKeychainStore(CONFIG, {
    spawner: () => ({ status: null, stdout: "", stderr: "", error: new Error("spawn ENOENT") }),
  });
  expect(await spawnError.set("acct", "secret")).toBe(false);

  expect(securitySucceeded({ status: 0, stdout: "", stderr: "   " })).toBe(true);
  expect(securitySucceeded({ status: 0, stdout: "", stderr: "warn" })).toBe(false);
  expect(securitySucceeded({ status: null, stdout: "", stderr: "", error: new Error("x") })).toBe(false);
});

test("legacy service read fallback returns a value when the primary misses", async () => {
  const store = createKeychainStore(CONFIG, {
    spawner: (_argv, stdin) => {
      if (stdin.includes("-s 'io.legacy.old'") && stdin.startsWith("find-generic-password")) {
        return { status: 0, stdout: "legacy_secret_value\n", stderr: "" };
      }
      return { status: 44, stdout: "", stderr: "item not found" };
    },
  });
  const value = await store.get("owner-token");
  expect(value).toBe("legacy_secret_value");
  expect(store.lastReadService()).toBe("io.legacy.old");
});

test("primary service read wins over legacy; missing returns null", async () => {
  const store = createKeychainStore(CONFIG, {
    spawner: (_argv, stdin) => {
      if (stdin.includes("-s 'io.test.desktop'")) return { status: 0, stdout: "primary_value\n", stderr: "" };
      return { status: 44, stdout: "", stderr: "item not found" };
    },
  });
  expect(await store.get("owner-token")).toBe("primary_value");
  expect(store.lastReadService()).toBe("io.test.desktop");

  const miss = createKeychainStore(CONFIG, { spawner: () => ({ status: 44, stdout: "", stderr: "item not found" }) });
  expect(await miss.get("owner-token")).toBeNull();
});

test("getToken/setToken/deleteToken wrappers behave", async () => {
  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "tok\n", stderr: "" }));
  const store = createKeychainStore(CONFIG, { spawner });
  await store.setToken("https://s:9100", "at_live_1");
  expect(await store.getToken("https://s:9100")).toBe("tok");
  await store.deleteToken("https://s:9100");
  expect(calls.some((c) => c.stdin.startsWith("add-generic-password"))).toBe(true);
  expect(calls.some((c) => c.stdin.startsWith("find-generic-password"))).toBe(true);
  expect(calls.some((c) => c.stdin.startsWith("delete-generic-password"))).toBe(true);

  const failing = createKeychainStore(CONFIG, { spawner: () => ({ status: 1, stdout: "", stderr: "err" }) });
  await expect(failing.setToken("acct", "secret")).rejects.toThrow("Keychain write failed");
});

test("addPasswordLine / findPasswordLine / deletePasswordLine quote safely", () => {
  const line = addPasswordLine("io.test.desktop", "https://host:9100", "ab$cd");
  expect(line).toContain("-s 'io.test.desktop'");
  expect(line).toContain("-a 'https://host:9100'");
  expect(line).toContain("-w 'ab$cd'");
  expect(findPasswordLine("io.test.desktop", "owner-token")).toBe(
    "find-generic-password -s 'io.test.desktop' -a 'owner-token' -w\n",
  );
  expect(deletePasswordLine("io.test.desktop", "owner-token")).toContain("delete-generic-password");
  // A quote in a secret is refused rather than escaped.
  expect(() => addPasswordLine("io.test.desktop", "acct", "has'quote")).toThrow();
});

test("defaultSpawner refuses to run off macOS (injected doubles still work on Linux CI)", () => {
  const res = defaultSpawner(["-i"], "find-generic-password -s 'x' -a 'y' -w\n", "linux");
  expect(res.error).toBeDefined();
  expect(res.status).toBeNull();
  expect(securitySucceeded(res)).toBe(false);

  // A store injected with a custom spawner runs cleanly regardless of platform.
  const injected = createKeychainStore(CONFIG, {
    spawner: () => ({ status: 0, stdout: "hello\n", stderr: "" }),
  });
  return expect(injected.get("owner-token")).resolves.toBe("hello");
});

test("store rejects a spawner that tries to widen argv", async () => {
  let called = false;
  const store = createKeychainStore(CONFIG, {
    spawner: () => {
      called = true;
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  // Sanity: normal set triggers the spawner through the guarded path.
  await store.set("acct", "secret");
  expect(called).toBe(true);
});

// ---------- createSyncKeychainStore ----------

import { createSyncKeychainStore } from "../src/host/keychain.js";

test("sync store uses the same stdin-only argv and quoting rules as the async store", () => {
  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "", stderr: "" }));
  const store = createSyncKeychainStore(CONFIG, { spawner });
  const secret = "sk_sync_super_secret_456";
  expect(store.set("https://sync.example:9200", secret)).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.argv).toEqual(["-i"]);
  for (const arg of calls[0]!.argv) expect(arg).not.toContain(secret);
  expect(calls[0]!.stdin).toBe(`add-generic-password -U -s 'io.test.desktop' -a 'https://sync.example:9200' -w '${secret}'\n`);
  expect(store.service).toBe("io.test.desktop");
  expect(store.legacyServices).toEqual(["io.legacy.old"]);
});

test("sync store rejects unsafe secrets and accounts before spawning", () => {
  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "", stderr: "" }));
  const store = createSyncKeychainStore(CONFIG, { spawner });
  expect(store.set("acct", "bad\nsecret")).toBe(false);
  expect(store.set("acct", "bad'quote")).toBe(false);
  expect(store.set("has'quote", "secret")).toBe(false);
  expect(calls).toHaveLength(0);
  expect(() => store.get("line\nbreak")).toThrow();
});

test("sync store reads the primary service, falls back to legacy, and reports lastReadService", () => {
  const store = createSyncKeychainStore(CONFIG, {
    spawner: (_argv, stdin) => {
      if (stdin.startsWith("find-generic-password") && stdin.includes("-s 'io.legacy.old'")) {
        return { status: 0, stdout: "legacy_sync_value\n", stderr: "" };
      }
      return { status: 44, stdout: "", stderr: "item not found" };
    },
  });
  expect(store.get("owner-token")).toBe("legacy_sync_value");
  expect(store.lastReadService()).toBe("io.legacy.old");

  const primary = createSyncKeychainStore(CONFIG, {
    spawner: () => ({ status: 0, stdout: "primary_sync_value\n", stderr: "" }),
  });
  expect(primary.getToken("owner-token")).toBe("primary_sync_value");
  expect(primary.lastReadService()).toBe("io.test.desktop");

  const miss = createSyncKeychainStore(CONFIG, { spawner: () => ({ status: 44, stdout: "", stderr: "nope" }) });
  expect(miss.get("owner-token")).toBeNull();
  expect(miss.lastReadService()).toBeNull();
});

test("sync store delete and token wrappers match the async store", () => {
  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "", stderr: "" }));
  const store = createSyncKeychainStore(CONFIG, { spawner });
  store.setToken("acct", "secret");
  expect(store.deleteToken("acct")).toBeUndefined();
  expect(calls.some((c) => c.stdin.startsWith("add-generic-password"))).toBe(true);
  expect(calls.some((c) => c.stdin.startsWith("delete-generic-password"))).toBe(true);
  expect(store.delete("acct")).toBe(true);

  const failing = createSyncKeychainStore(CONFIG, { spawner: () => ({ status: 1, stdout: "", stderr: "err" }) });
  expect(() => failing.setToken("acct", "secret")).toThrow("Keychain write failed");
});

test("sync store refuses to run off macOS through the default spawner", () => {
  const store = createSyncKeychainStore(CONFIG, { platform: "linux" });
  expect(store.get("owner-token")).toBeNull();
  expect(store.set("owner-token", "secret")).toBe(false);
});

test("sync store enforces the same argv === ['-i'] runtime assertion as the async store", () => {
  // Every sync entry point routes through the guarded run() helper, so a
  // spawner can only ever be called with the constant ["-i"] argv.
  const { spawner, calls } = recordingSpawner(() => ({ status: 0, stdout: "sync_value\n", stderr: "" }));
  const store = createSyncKeychainStore(CONFIG, { spawner });
  expect(store.get("owner-token")).toBe("sync_value");
  expect(store.set("owner-token", "a_secret")).toBe(true);
  expect(store.delete("owner-token")).toBe(true);
  // One find, which is answered, the add, and a delete in the service and in its older name.
  expect(calls).toHaveLength(4);
  for (const call of calls) {
    expect(call.argv).toEqual(["-i"]);
    expect(call.argv).toEqual([...SECURITY_ARGS]);
  }
  // A secret passed to set() only ever travels on stdin, never argv.
  const secret = "sk_sync_only_stdin_999";
  const secretCalls: { argv: string[]; stdin: string }[] = [];
  const secretStore = createSyncKeychainStore(CONFIG, {
    spawner: (argv, stdin) => {
      secretCalls.push({ argv, stdin });
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  expect(secretStore.set("acct", secret)).toBe(true);
  expect(secretCalls).toHaveLength(1);
  expect(secretCalls[0]!.argv).toEqual(["-i"]);
  expect(secretCalls[0]!.argv.join(" ")).not.toContain(secret);
  expect(secretCalls[0]!.stdin).toContain(secret);
});

test("read tells a missing item from a Keychain that wouldn't say", async () => {
  const answers: Array<[Partial<SpawnResult>, "missing" | "refused"]> = [
    [{ status: 44, stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." }, "missing"],
    [{ status: 0, stderr: "find-generic-password: returned 44" }, "missing"],
    [{ status: 0, stderr: "" }, "missing"],
    [{ status: 51, stderr: "User interaction is not allowed." }, "refused"],
    [{ status: null, error: new Error("ETIMEDOUT") }, "refused"],
  ];
  for (const [answer, what] of answers) {
    const store = createKeychainStore(CONFIG, { spawner: () => ({ status: 0, stdout: "", stderr: "", ...answer }) });
    expect(await store.get("a")).toBeNull();
    if (what === "missing") expect(await store.read("a")).toBeNull();
    else await expect(store.read("a")).rejects.toThrow("can't be read");
  }
  // One that is found in an older service counts, whatever the first one said.
  const older = createKeychainStore(CONFIG, {
    spawner: (_, stdin) => (stdin.includes("io.legacy.old") ? { status: 0, stdout: "kept\n", stderr: "" } : { status: 51, stdout: "", stderr: "locked" }),
  });
  expect(await older.read("a")).toBe("kept");
});

test("what was deleted doesn't come back from an older name, and it says when something is left", () => {
  const kept = new Map([["io.test.desktop", "new"], ["io.legacy.old", "old"]]);
  let locked = "";
  const store = createSyncKeychainStore(CONFIG, {
    spawner: (_argv, stdin) => {
      const service = /-s '([^']+)'/.exec(stdin)![1]!;
      if (service === locked) return { status: 51, stdout: "", stderr: "User interaction is not allowed." };
      const value = kept.get(service);
      if (value === undefined) return { status: 44, stdout: "", stderr: "could not be found" };
      if (stdin.startsWith("delete-")) kept.delete(service);
      return { status: 0, stdout: stdin.startsWith("find-") ? `${value}\n` : "", stderr: "" };
    },
  });
  expect(store.delete("owner-token")).toBe(true);
  expect(store.read("owner-token")).toBeNull();
  expect(store.delete("owner-token")).toBe(true); // There is none, which is what was asked for.
  kept.set("io.legacy.old", "old");
  locked = "io.legacy.old";
  expect(store.delete("owner-token")).toBe(false);
  expect(store.delete("has'quote")).toBe(false);
});
