import { join } from "node:path";
import { ensurePrivateDir, readPrivateFileIfExists, writePrivateFileAtomic } from "./fsprivate.js";

/**
 * Profile B: supervises a bundled local server process.
 * App-neutral: the executable path, args, port, and health URL are injected.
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

export interface HubSupervisorOptions {
  stateDir: string;
  /** Path to the bundled local server executable (Profile B). */
  serverBin: string;
  /** Args passed to the bundled server (port is appended). */
  serverArgs?: string[];
  /** Preferred loopback port for the bundled server. */
  localPort?: number;
  /** Health URL used to confirm the bundled server is up. */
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
const STATE_FILE = "supervisor.json";

export class HubSupervisor {
  private readonly opts: Required<Omit<HubSupervisorOptions, "healthUrl" | "spawnProcess" | "isPortInUse" | "fetchImpl">> &
    Pick<HubSupervisorOptions, "healthUrl" | "spawnProcess" | "isPortInUse" | "fetchImpl">;
  private process: ManagedProcess | null = null;
  private state: SupervisorState;

  constructor(options: HubSupervisorOptions) {
    this.opts = {
      ...options,
      serverArgs: options.serverArgs ?? [],
      localPort: options.localPort ?? DEFAULT_LOCAL_PORT,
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

  private healthUrl(port: number): string {
    return this.opts.healthUrl ? this.opts.healthUrl(port) : `http://127.0.0.1:${port}/healthz`;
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
    this.process = spawn(this.opts.serverBin, [...this.opts.serverArgs, "--port", String(port)], {
      HOST: "127.0.0.1",
      PORT: String(port),
    });
    const ready = await this.waitUntilHealthy(port);
    if (!ready) {
      await this.stopLocal();
      throw new Error(`Bundled server did not become healthy on http://127.0.0.1:${port}`);
    }
    this.persist({ ...this.state, mode: "local", localPort: port });
    return this.getState();
  }

  private async waitUntilHealthy(port: number): Promise<boolean> {
    const fetchFn = this.opts.fetchImpl ?? ((input, init) => fetch(input, init));
    const deadline = this.opts.now() + this.opts.readyTimeoutMs;
    while (this.opts.now() < deadline) {
      try {
        const res = await fetchFn(this.healthUrl(port), { signal: AbortSignal.timeout(1000) });
        if (res.ok) return true;
      } catch {
        // Not ready yet.
      }
      await new Promise((r) => setTimeout(r, this.opts.pollIntervalMs));
    }
    return false;
  }

  async stopLocal(): Promise<void> {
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
