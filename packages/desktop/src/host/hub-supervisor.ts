import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, readPrivateFileIfExists, writePrivateFileAtomic } from "./fsprivate.js";

/**
 * Profile B: supervises a bundled local server process, plus optional sidecar
 * processes (for example a local agent or a worker). App-neutral: executable
 * paths, args, env, env files and the health check are all injected.
 */

export interface ManagedProcess {
  readonly pid?: number;
  stop(): Promise<void>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type ProcessSpawner = (command: string, args: string[], env?: Record<string, string>) => ManagedProcess;
export type PortProbe = (port: number) => Promise<boolean>;

export interface SupervisorState {
  mode: "local" | "remote" | "idle";
  localPort: number;
  remoteUrl?: string;
}

/**
 * One process the supervisor can start. The primary process uses the top-level
 * `serverBin` / `serverArgs` / `env` / `envFiles` options; a sidecar is described
 * with this shape.
 */
export interface SidecarProcessConfig {
  /** Stable id used in errors and logs. */
  id: string;
  /** Path to the executable. */
  bin: string;
  /** Args passed to the executable. The port flags are NOT appended to sidecars. */
  args?: string[];
  /** Extra environment variables for this process. */
  env?: Record<string, string>;
  /** Files of KEY=VALUE lines to load into the environment (no shell expansion). */
  envFiles?: string[];
  /** When true the supervisor waits for the health URL before continuing. Default false. */
  waitForHealth?: boolean;
  /** Optional per-sidecar health URL. Defaults to the supervisor health URL. */
  healthUrl?: (port: number, env: Record<string, string>) => string;
}

export interface HubSupervisorOptions {
  stateDir: string;
  /** Path to the bundled local server executable (Profile B). */
  serverBin: string;
  /** Args passed to the bundled server (port flags are appended). */
  serverArgs?: string[];
  /** Extra environment variables for the primary process. */
  env?: Record<string, string>;
  /**
   * Files of KEY=VALUE lines to load into the primary environment. A `*_FILE`
   * key in an env file (or in `env`) is resolved to the contents of the file it
   * names, so secrets never have to be written into the environment as plain
   * values. Values are never logged.
   */
  envFiles?: string[];
  /** Optional secondary processes started after the primary is healthy. */
  sidecars?: SidecarProcessConfig[];
  /** Preferred loopback port for the bundled server. */
  localPort?: number;
  /** Health path appended to `http://127.0.0.1:<port>`. Default "/healthz". */
  healthPath?: string;
  /** Full health URL builder; overrides `healthPath` when supplied. */
  healthUrl?: (port: number) => string;
  spawnProcess?: ProcessSpawner;
  isPortInUse?: PortProbe;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
}

const DEFAULT_LOCAL_PORT = 8090;
const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 200;
const DEFAULT_HEALTH_PATH = "/healthz";
const STATE_FILE = "supervisor.json";

/** Parse KEY=VALUE env file text into a plain object. Blank lines and # comments are skipped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Resolve `*_FILE` entries to the contents of the named file. The file is read
 * and trimmed of a single trailing newline; the value is never logged or thrown
 * with its contents.
 */
export function resolveSecretFiles(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const target = key.endsWith("_FILE") ? key.slice(0, -"_FILE".length) : "";
    if (!key.endsWith("_FILE") || value === "" || target === "") {
      out[key] = value;
      continue;
    }
    let content: string;
    try {
      content = readFileSync(value, "utf8");
    } catch {
      throw new Error(`Secret file for ${key} could not be read`);
    }
    out[target] = content.replace(/\r?\n$/, "");
    // Keep the *_FILE key out of the child environment by default; the resolved
    // target key is what the server reads.
  }
  return out;
}

/** Load env files in order, overlay explicit env vars, then resolve `*_FILE` secrets. */
export function buildProcessEnv(
  envFiles: readonly string[] = [],
  env: Record<string, string> = {},
): Record<string, string> {
  let merged: Record<string, string> = {};
  for (const file of envFiles) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      throw new Error(`Env file could not be read: ${file}`);
    }
    merged = { ...merged, ...parseEnvFile(text) };
  }
  merged = { ...merged, ...env };
  return resolveSecretFiles(merged);
}

export class HubSupervisor {
  private readonly opts: Required<Omit<HubSupervisorOptions, "healthUrl" | "spawnProcess" | "isPortInUse" | "fetchImpl" | "sidecars">> &
    Pick<HubSupervisorOptions, "healthUrl" | "spawnProcess" | "isPortInUse" | "fetchImpl" | "sidecars">;
  private process: ManagedProcess | null = null;
  private sidecarProcesses: ManagedProcess[] = [];
  private state: SupervisorState;

  constructor(options: HubSupervisorOptions) {
    this.opts = {
      ...options,
      serverArgs: options.serverArgs ?? [],
      env: options.env ?? {},
      envFiles: options.envFiles ?? [],
      localPort: options.localPort ?? DEFAULT_LOCAL_PORT,
      healthPath: options.healthPath ?? DEFAULT_HEALTH_PATH,
      readyTimeoutMs: options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
      pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      now: options.now ?? (() => Date.now()),
    };
    this.state = this.loadState();
  }

  getState(): SupervisorState {
    return { ...this.state };
  }

  private get statePath(): string {
    return join(this.opts.stateDir, STATE_FILE);
  }

  private loadState(): SupervisorState {
    try {
      const raw = readPrivateFileIfExists(this.statePath);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SupervisorState>;
        if (parsed && typeof parsed === "object") {
          return {
            mode: parsed.mode === "remote" || parsed.mode === "local" ? parsed.mode : "idle",
            localPort: Number(parsed.localPort) || this.opts.localPort,
            ...(typeof parsed.remoteUrl === "string" ? { remoteUrl: parsed.remoteUrl } : {}),
          };
        }
      }
    } catch {
      // Fall through to a clean state.
    }
    return { mode: "idle", localPort: this.opts.localPort };
  }

  private persist(next: SupervisorState): void {
    this.state = next;
    try {
      ensurePrivateDir(this.opts.stateDir);
      writePrivateFileAtomic(this.statePath, `${JSON.stringify(next)}\n`);
    } catch {
      // Persistence failure must not crash the host.
    }
  }

  /** Normalize a path option so both "/healthz" and "healthz" work. */
  private normalizePath(path: string): string {
    if (path === "") return DEFAULT_HEALTH_PATH;
    return path.startsWith("/") ? path : `/${path}`;
  }

  private healthUrl(port: number): string {
    if (this.opts.healthUrl) return this.opts.healthUrl(port);
    return `http://127.0.0.1:${port}${this.normalizePath(this.opts.healthPath)}`;
  }

  /** Start the bundled local server on the configured loopback port and wait until healthy. */
  async startLocal(): Promise<SupervisorState> {
    if (this.process) {
      this.persist({ ...this.state, mode: "local" });
      return this.getState();
    }
    const port = this.opts.localPort;
    const spawn = this.opts.spawnProcess;
    if (!spawn) {
      throw new Error("HubSupervisor.startLocal requires an injected spawnProcess (Profile B)");
    }
    const env = buildProcessEnv(this.opts.envFiles, this.opts.env);
    this.process = spawn(this.opts.serverBin, [...this.opts.serverArgs, "--port", String(port)], {
      ...env,
      HOST: "127.0.0.1",
      PORT: String(port),
    });
    const ready = await this.waitUntilHealthy(this.healthUrl(port));
    if (!ready) {
      await this.stopLocal();
      throw new Error(`Bundled server did not become healthy on ${this.healthUrl(port)}`);
    }
    if (!(await this.startSidecars(port))) {
      await this.stopLocal();
      throw new Error("A sidecar process did not become healthy");
    }
    this.persist({ ...this.state, mode: "local", localPort: port });
    return this.getState();
  }

  /** Start every configured sidecar after the primary is healthy. */
  private async startSidecars(port: number): Promise<boolean> {
    const spawn = this.opts.spawnProcess;
    const sidecars = this.opts.sidecars ?? [];
    if (!spawn || sidecars.length === 0) return true;
    for (const sidecar of sidecars) {
      const env = buildProcessEnv(sidecar.envFiles, sidecar.env);
      const child = spawn(sidecar.bin, [...(sidecar.args ?? [])], { ...env, PORT: env.PORT ?? String(port) });
      this.sidecarProcesses.push(child);
      if (sidecar.waitForHealth) {
        const url = sidecar.healthUrl ? sidecar.healthUrl(port, env) : this.healthUrl(port);
        const ok = await this.waitUntilHealthy(url);
        if (!ok) return false;
      }
    }
    return true;
  }

  private async waitUntilHealthy(url: string): Promise<boolean> {
    const fetchFn = this.opts.fetchImpl ?? ((input, init) => fetch(input, init));
    const deadline = this.opts.now() + this.opts.readyTimeoutMs;
    while (this.opts.now() < deadline) {
      try {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(1000) });
        if (res.ok) return true;
      } catch {
        // Not ready yet.
      }
      await new Promise((r) => setTimeout(r, this.opts.pollIntervalMs));
    }
    return false;
  }

  async stopLocal(): Promise<void> {
    // Tear down sidecars first, then the primary, so no sidecar outlives its server.
    while (this.sidecarProcesses.length > 0) {
      const child = this.sidecarProcesses.pop();
      if (!child) continue;
      try {
        await child.stop();
      } catch {
        // Ignore stop errors.
      }
    }
    if (this.process) {
      try {
        await this.process.stop();
      } catch {
        // Ignore stop errors.
      }
      this.process = null;
    }
    if (this.state.mode === "local") {
      this.persist({ ...this.state, mode: "idle" });
    }
  }

  /** Point Profile B at a remote server URL; local bundled server is not involved. */
  async joinRemote(remoteUrl: string): Promise<SupervisorState> {
    await this.stopLocal();
    this.persist({ ...this.state, mode: "remote", remoteUrl });
    return this.getState();
  }

  async stopAll(): Promise<void> {
    await this.stopLocal();
  }
}

/** Probe whether a loopback TCP port is already bound (local dev/test helper). */
export async function probePort(port: number, fetchImpl?: (url: string) => Promise<Response>): Promise<boolean> {
  const fetchFn = fetchImpl ?? ((url) => fetch(url));
  try {
    await fetchFn(`http://127.0.0.1:${port}/`);
    return true;
  } catch {
    return false;
  }
}

export type { ExecResult as SupervisorExecResult };
