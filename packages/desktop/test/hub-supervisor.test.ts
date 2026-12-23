import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  expect(() => resolveSecretFiles({ MISSING_FILE: join(dir, "does-not-exist") })).toThrow("Secret file for MISSING_FILE could not be read");
});

test("buildProcessEnv loads env files in order, overlays explicit env, then resolves *_FILE", () => {
  const dir = tempDir();
  const a = join(dir, "a.env");
  const b = join(dir, "b.env");
  writeFileSync(a, "A=1\nSHARED=from-a\n", "utf8");
  writeFileSync(b, "B=2\nSHARED=from-b\n", "utf8");
  const env = buildProcessEnv([a, b], { OVERRIDE: "yes", SHARED: "explicit" });
  expect(env).toEqual({ A: "1", B: "2", SHARED: "explicit", OVERRIDE: "yes" });
  // A missing env file throws a clean error.
  expect(() => buildProcessEnv([join(dir, "missing.env")])).toThrow("Env file could not be read");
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
