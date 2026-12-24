import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import type { WellKnownCapabilities, WellKnownMetadata } from "./types.js";

export interface BuildManifestOptions {
  service: string;
  /** The server's own id: see `WellKnownMetadata`. Make it once, and keep it with the server's data. */
  serverId?: string;
  name: string;
  port: number;
  /** Preferred zero-IP hostname. Defaults to `<os.hostname()>.local`. */
  host?: string;
  machine?: string;
  mcpPath?: string;
  llmsPath?: string;
  connectPath?: string;
  authRequired?: boolean;
  capabilities?: WellKnownCapabilities;
  stats?: Record<string, unknown>;
  agent?: { runtime?: string; model?: string | null };
}

/** Build the public `/.well-known/<service>.json` payload. Never include tokens or secrets. */
export function buildWellKnownManifest(opts: BuildManifestOptions): WellKnownMetadata {
  const rawHost = (opts.host || `${os.hostname().replace(/\.local$/i, "")}.local`).trim().replace(/\.$/, "");
  return {
    service: opts.service,
    version: 1,
    ...(opts.serverId ? { serverId: opts.serverId } : {}),
    name: opts.name,
    host: rawHost,
    port: opts.port,
    ...(opts.machine ? { machine: opts.machine } : {}),
    mcpPath: opts.mcpPath ?? "/mcp",
    llmsPath: opts.llmsPath ?? "/llms.txt",
    connectPath: opts.connectPath ?? "/connect",
    authRequired: opts.authRequired ?? false,
    ...(opts.capabilities ? { capabilities: opts.capabilities } : {}),
    ...(opts.stats ? { stats: opts.stats } : {}),
    ...(opts.agent ? { agent: opts.agent } : {}),
  };
}

/**
 * Optional macOS Bonjour advertiser using Apple's built-in `/usr/bin/dns-sd -R`.
 * Call on server startup on a macOS host so clients discover the server
 * automatically without hardcoding hostnames.
 */
export function advertiseBonjour(opts: {
  name: string;
  bonjourType: string;
  port: number;
  txt?: Record<string, string>;
}): { stop: () => void; child: ChildProcess | null } {
  if (process.platform !== "darwin") {
    return { stop: () => {}, child: null };
  }
  const txtPairs = Object.entries(opts.txt ?? {}).map(([k, v]) => `${k}=${v}`);
  const args = ["-R", opts.name, opts.bonjourType, "local.", String(opts.port), ...txtPairs];
  const child = spawn("/usr/bin/dns-sd", args, { stdio: "ignore" });
  return {
    child,
    stop: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* already exited */
      }
    },
  };
}
