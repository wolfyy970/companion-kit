import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HubSupervisor,
  buildProcessEnv,
  parseEnvFile,
  resolveSecretFiles,
  type ManagedProcess,
} from "../src/host/hub-supervisor.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "companion-hub-"));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop() as string, { recursive: true, force: true });
});

interface SpawnRecord {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

function makeSpawner() {
  const spawned: SpawnRecord[] = [];
  const stopped: string[] = [];
  const spawn = (command: string, args: string[], env?: Record<string, string>): ManagedProcess => {
    spawned.push({ command, args, env });
    return {
      pid: spawned.length,
      async stop() {
        stopped.push(command);
      },
    };
  };
  return { spawn, spawned, stopped };
}

const okFetch = (urls?: string[]) => async (url: string) => {
  urls?.push(url);
  return new Response("ok", { status: 200 });
};

test("parseEnvFile skips comments and blank lines, strips matching quotes and ignores bad keys", () => {
  const out = parseEnvFile(
    [
      "# comment line",
      "",
      "  PORT=8790  ",
      'DOUBLE="hello world"',
      "SINGLE='quoted value'",
      "EMPTY=",
      "not a key=value",
      "1BAD=ignored",
      "EQUALS=a=b=c",
    ].join("\n"),
  );
  expect(out).toEqual({ PORT: "8790", DOUBLE: "hello world", SINGLE: "quoted value", EMPTY: "", EQUALS: "a=b=c" });
});

test("resolveSecretFiles swaps *_FILE entries for the file contents and never keeps the _FILE key", () => {
  const dir = tempDir();
  const secretFile = join(dir, "owner-token");
  writeFileSync(secretFile, "sk_live_secret_value\n", { mode: 0o600 });
  const resolved = resolveSecretFiles({ OWNER_TOKEN_FILE: secretFile, PLAIN: "value", PLAIN_FILE: "", NO_TARGET_FILE: "" });
  expect(resolved.OWNER_TOKEN).toBe("sk_live_secret_value");
  expect(resolved.PLAIN).toBe("value");
  expect(resolved).not.toHaveProperty("OWNER_TOKEN_FILE");
  // A *_FILE key with an empty value, or with no target prefix, is left alone.
  expect(resolved).not.toHaveProperty("NO_TARGET");
  expect(resolved.PLAIN_FILE).toBe("");
  expect(resolved).not.toHaveProperty("_FILE");
  expect(resolveSecretFiles({ _FILE: "x" })._FILE).toBe("x");
  // A missing secret file fails with a message that never echoes file contents.
  expect(() => resolveSecretFiles({ MISSING_FILE: join(dir, "does-not-exist") })).toThrow(
    "Secret file for MISSING_FILE could not be read: unreadable",
  );
});

test("resolveSecretFiles rejects symlink targets and non-regular files before reading", () => {
  const dir = tempDir();
  const real = join(dir, "real-secret");
  writeFileSync(real, "sk_real_secret\n", { mode: 0o600 });

  const linkToFile = join(dir, "link-to-secret");
  symlinkSync(real, linkToFile);
  expect(() => resolveSecretFiles({ OWNER_TOKEN_FILE: linkToFile })).toThrow(
    "Secret file for OWNER_TOKEN_FILE could not be read: symlink rejected",
  );

  // A dangling symlink is still a symlink and is rejected for that reason.
  const dangling = join(dir, "dangling-secret");
  symlinkSync(join(dir, "no-such-target"), dangling);
  expect(() => resolveSecretFiles({ DANGLING_FILE: dangling })).toThrow("symlink rejected");

  // A symlinked parent directory is rejected too (path-level recheck after open).
  const realSub = join(dir, "real-sub");
  mkdirSync(realSub);
  writeFileSync(join(realSub, "token"), "sk_in_sub\n", { mode: 0o600 });
  const linkedSub = join(dir, "linked-sub");
  symlinkSync(realSub, linkedSub);
  expect(() => resolveSecretFiles({ PARENT_FILE: join(linkedSub, "token") })).toThrow("symlink rejected");

  // A directory, FIFO, or device is not a regular file and is never read.
  const aDir = join(dir, "secret-dir");
  mkdirSync(aDir);
  expect(() => resolveSecretFiles({ DIR_SECRET_FILE: aDir })).toThrow(
    "Secret file for DIR_SECRET_FILE could not be read: path is not a regular file",
  );
  expect(() => resolveSecretFiles({ DEVICE_FILE: "/dev/null" })).toThrow("path is not a regular file");

  // A nested *_FILE whose resolved value names another symlink is also rejected.
  expect(() => resolveSecretFiles({ OUTER_FILE: linkToFile })).toThrow("symlink rejected");
});

test("buildProcessEnv rejects symlink and non-regular envFiles", () => {
  const dir = tempDir();
  const realEnv = join(dir, "good.env");
  writeFileSync(realEnv, "LOG_LEVEL=info\n");
  const linkedEnv = join(dir, "linked.env");
  symlinkSync(realEnv, linkedEnv);
  expect(() => buildProcessEnv([linkedEnv])).toThrow("Env file envFiles[0] could not be read: symlink rejected");

  const envDir = join(dir, "env-dir");
  mkdirSync(envDir);
  expect(() => buildProcessEnv([realEnv, envDir])).toThrow(
    "Env file envFiles[1] could not be read: path is not a regular file",
  );
  expect(() => buildProcessEnv([realEnv, "/dev/null"])).toThrow("path is not a regular file");
});

test("secret and env file errors never embed raw filesystem paths", () => {
  const dir = tempDir();
  const missing = join(dir, "does-not-exist");
  const linkedTarget = join(dir, "linked-secret");
  writeFileSync(join(dir, "plain-secret"), "sk_plain\n");
  symlinkSync(join(dir, "plain-secret"), linkedTarget);
  const linkedEnv = join(dir, "linked.env");
  writeFileSync(join(dir, "plain.env"), "A=1\n");
  symlinkSync(join(dir, "plain.env"), linkedEnv);

  const messages: string[] = [];
  const capture = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      messages.push((err as Error).message);
    }
  };
  capture(() => resolveSecretFiles({ MISSING_FILE: missing }));
  capture(() => resolveSecretFiles({ LINKED_FILE: linkedTarget }));
  capture(() => resolveSecretFiles({ ENV_FILE: linkedEnv }));
  capture(() => buildProcessEnv([linkedEnv]));
  capture(() => buildProcessEnv([missing]));
  capture(() => buildProcessEnv([join(dir, "plain.env"), dir]));

  expect(messages).toHaveLength(6);
  for (const message of messages) {
    expect(message).not.toContain(dir);
    expect(message).not.toContain("does-not-exist");
    expect(message).not.toContain("linked-secret");
    expect(message).not.toContain("linked.env");
    expect(message).not.toContain("plain-secret");
  }
  // Callers still get an actionable label: the env key or the envFiles index.
  expect(messages[0]).toContain("MISSING_FILE");
  expect(messages[4]).toContain("envFiles[0]");
  expect(messages[5]).toContain("envFiles[1]");
});

test("buildProcessEnv loads env files in order, overlays explicit env, then resolves *_FILE", () => {
  const dir = tempDir();
  const a = join(dir, "a.env");
  const b = join(dir, "b.env");
  writeFileSync(a, "A=1\nSHARED=from-a\n", "utf8");
  writeFileSync(b, "B=2\nSHARED=from-b\n", "utf8");
  const env = buildProcessEnv([a, b], { OVERRIDE: "yes", SHARED: "explicit" });
  expect(env).toEqual({ A: "1", B: "2", SHARED: "explicit", OVERRIDE: "yes" });
  // A missing env file throws a clean error that names only its position.
  expect(() => buildProcessEnv([join(dir, "missing.env")])).toThrow("Env file envFiles[0] could not be read: unreadable");
});

test("startLocal passes custom args, env and env-file secrets, appends --port and probes /healthz by default", async () => {
  const dir = tempDir();
  const secretsFile = join(dir, "api-key");
  writeFileSync(secretsFile, "sk_api_key_123\n");
  const envFile = join(dir, "server.env");
  writeFileSync(envFile, "LOG_LEVEL=info\nAPI_KEY_FILE=" + secretsFile + "\n");
  const { spawn, spawned } = makeSpawner();
  const urls: string[] = [];
  const supervisor = new HubSupervisor({
    stateDir: join(dir, "state"),
    serverBin: "/opt/example/server",
    serverArgs: ["--bind"],
    env: { NODE_ENV: "production" },
    envFiles: [envFile],
    localPort: 8801,
    spawnProcess: spawn,
    fetchImpl: okFetch(urls),
  });
  const state = await supervisor.startLocal();
  expect(state).toEqual({ mode: "local", localPort: 8801 });
  expect(urls[0]).toBe("http://127.0.0.1:8801/healthz");
  expect(spawned[0]!.command).toBe("/opt/example/server");
  expect(spawned[0]!.args).toEqual(["--bind", "--port", "8801"]);
  expect(spawned[0]!.env).toMatchObject({
    API_KEY: "sk_api_key_123",
    LOG_LEVEL: "info",
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: "8801",
  });
  // The *_FILE key is resolved into API_KEY and is not forwarded as-is.
  expect(spawned[0]!.env).not.toHaveProperty("API_KEY_FILE");
  await supervisor.stopAll();
  expect(supervisor.getState().mode).toBe("idle");
});

test("configurable healthPath and healthUrl are honored", async () => {
  const dir = tempDir();
  const urls: string[] = [];
  const { spawn } = makeSpawner();
  const byPath = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/srv",
    localPort: 8802,
    healthPath: "ready",
    spawnProcess: spawn,
    fetchImpl: okFetch(urls),
  });
  await byPath.startLocal();
  expect(urls[0]).toBe("http://127.0.0.1:8802/ready");
  await byPath.stopAll();

  const urls2: string[] = [];
  const byUrl = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/srv",
    localPort: 8803,
    healthUrl: (port) => `http://127.0.0.1:${port}/custom/health?full=1`,
    spawnProcess: spawn,
    fetchImpl: okFetch(urls2),
  });
  await byUrl.startLocal();
  expect(urls2[0]).toBe("http://127.0.0.1:8803/custom/health?full=1");
  await byUrl.stopAll();
});

test("startLocal starts sidecars after the primary is healthy and stop tears down sidecars before the primary", async () => {
  const dir = tempDir();
  const { spawn, spawned, stopped } = makeSpawner();
  const sidecarEnvFile = join(dir, "agent.env");
  writeFileSync(sidecarEnvFile, "AGENT_MODE=local\n");
  const supervisor = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8804,
    spawnProcess: spawn,
    fetchImpl: okFetch(),
    sidecars: [
      { id: "agent", bin: "/bin/agent", args: ["--stdio"], env: { AGENT_NAME: "local" }, envFiles: [sidecarEnvFile] },
    ],
  });
  await supervisor.startLocal();
  expect(spawned.map((s) => s.command)).toEqual(["/bin/primary", "/bin/agent"]);
  expect(spawned[1]!.args).toEqual(["--stdio"]);
  expect(spawned[1]!.env).toMatchObject({ AGENT_NAME: "local", AGENT_MODE: "local", PORT: "8804" });
  await supervisor.stopAll();
  // Sidecars stop before the primary so nothing outlives its server.
  expect(stopped).toEqual(["/bin/agent", "/bin/primary"]);
});

test("a sidecar that never becomes healthy fails startLocal and tears down everything already started", async () => {
  const dir = tempDir();
  const { spawn, stopped } = makeSpawner();
  let calls = 0;
  const supervisor = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8805,
    spawnProcess: spawn,
    readyTimeoutMs: 30,
    pollIntervalMs: 5,
    fetchImpl: async (url: string) => {
      calls += 1;
      if (url.includes("/agent/health")) return new Response("down", { status: 503 });
      return new Response("ok", { status: 200 });
    },
    sidecars: [
      {
        id: "agent",
        bin: "/bin/agent",
        waitForHealth: true,
        healthUrl: (port) => `http://127.0.0.1:${port}/agent/health`,
      },
    ],
  });
  await expect(supervisor.startLocal()).rejects.toThrow("sidecar");
  expect(calls).toBeGreaterThan(1);
  expect(stopped).toEqual(["/bin/agent", "/bin/primary"]);
  expect(supervisor.getState().mode).toBe("idle");
});

test("a primary that never becomes healthy fails startLocal with the health URL", async () => {
  const dir = tempDir();
  const { spawn } = makeSpawner();
  const supervisor = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8806,
    healthPath: "/livez",
    spawnProcess: spawn,
    readyTimeoutMs: 20,
    pollIntervalMs: 5,
    fetchImpl: async () => new Response("no", { status: 503 }),
  });
  await expect(supervisor.startLocal()).rejects.toThrow("http://127.0.0.1:8806/livez");
});

test("a sidecar that fails to spawn tears down already-started children and rethrows", async () => {
  const dir = tempDir();
  const { stopped } = makeSpawner();
  const spawnedCommands: string[] = [];
  let primaryStopped = false;
  const spawn = (command: string, _args: string[], _env?: Record<string, string>): ManagedProcess => {
    spawnedCommands.push(command);
    if (command === "/bin/second") throw new Error("spawn ENOENT");
    return {
      pid: spawnedCommands.length,
      async stop() {
        stopped.push(command);
        if (command === "/bin/primary") primaryStopped = true;
      },
    };
  };
  const supervisor = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8810,
    spawnProcess: spawn,
    fetchImpl: okFetch(),
    sidecars: [
      { id: "first", bin: "/bin/first" },
      { id: "second", bin: "/bin/second" },
    ],
  });
  await expect(supervisor.startLocal()).rejects.toThrow("spawn ENOENT");
  expect(spawnedCommands).toEqual(["/bin/primary", "/bin/first", "/bin/second"]);
  // Every child that did start was stopped, sidecars first, and no state was persisted.
  expect(stopped).toEqual(["/bin/first", "/bin/primary"]);
  expect(primaryStopped).toBe(true);
  expect(supervisor.getState().mode).toBe("idle");
});

test("a health check that throws tears down every already-spawned child", async () => {
  const dir = tempDir();
  const { spawn, stopped } = makeSpawner();
  const supervisor = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8811,
    spawnProcess: spawn,
    readyTimeoutMs: 200,
    pollIntervalMs: 5,
    fetchImpl: async () => {
      throw new Error("fetch exploded");
    },
    sidecars: [{ id: "agent", bin: "/bin/agent" }],
  });
  await expect(supervisor.startLocal()).rejects.toThrow("did not become healthy");
  expect(stopped).toEqual(["/bin/primary"]);
  expect(supervisor.getState().mode).toBe("idle");

  // A sidecar env file that fails after earlier children started also cleans up.
  const badEnv = join(dir, "bad.env");
  writeFileSync(badEnv, "A=1\n");
  const linkedEnv = join(dir, "linked.env");
  symlinkSync(badEnv, linkedEnv);
  const { spawn: spawn2, stopped: stopped2 } = makeSpawner();
  const second = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8812,
    spawnProcess: spawn2,
    fetchImpl: okFetch(),
    sidecars: [
      { id: "first", bin: "/bin/first" },
      { id: "second", bin: "/bin/second", envFiles: [linkedEnv] },
    ],
  });
  await expect(second.startLocal()).rejects.toThrow("envFiles[0]");
  expect(stopped2).toEqual(["/bin/first", "/bin/primary"]);
  expect(second.getState().mode).toBe("idle");
});

test("a missing secret file fails before any process is spawned", async () => {
  const dir = tempDir();
  const { spawn, spawned } = makeSpawner();
  const supervisor = new HubSupervisor({
    stateDir: dir,
    serverBin: "/bin/primary",
    localPort: 8807,
    env: { TOKEN_FILE: join(dir, "nope") },
    spawnProcess: spawn,
    fetchImpl: okFetch(),
  });
  await expect(supervisor.startLocal()).rejects.toThrow("TOKEN_FILE");
  expect(spawned).toHaveLength(0);
});

test("startLocal without an injected spawner throws; startLocal twice reuses the running server", async () => {
  const dir = tempDir();
  const noSpawn = new HubSupervisor({ stateDir: dir, serverBin: "/bin/x" });
  await expect(noSpawn.startLocal()).rejects.toThrow("spawnProcess");

  const { spawn, spawned } = makeSpawner();
  const supervisor = new HubSupervisor({ stateDir: dir, serverBin: "/bin/x", localPort: 8808, spawnProcess: spawn, fetchImpl: okFetch() });
  await supervisor.startLocal();
  await supervisor.startLocal();
  expect(spawned).toHaveLength(1);
  await supervisor.stopAll();
});

test("joinRemote stops the local server and persists the remote URL", async () => {
  const dir = tempDir();
  const { spawn, stopped } = makeSpawner();
  const supervisor = new HubSupervisor({ stateDir: dir, serverBin: "/bin/x", localPort: 8809, spawnProcess: spawn, fetchImpl: okFetch() });
  await supervisor.startLocal();
  const state = await supervisor.joinRemote("https://remote.example:9100");
  expect(state).toEqual({ mode: "remote", localPort: 8809, remoteUrl: "https://remote.example:9100" });
  expect(stopped).toEqual(["/bin/x"]);
  expect(supervisor.getState().mode).toBe("remote");
});
