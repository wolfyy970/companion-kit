import { spawn } from "node:child_process";
import fs from "node:fs";

const NETWORK_ERR_RE = /EHOSTUNREACH|ENETUNREACH|EPERM|EACCES|Unable to connect|Failed to fetch|fetch failed/i;

/**
 * Fetch wrapper that falls back to Apple-signed `/usr/bin/curl` when macOS Local
 * Network Privacy rejects an unsigned app binary's socket with EHOSTUNREACH /
 * ENETUNREACH / EPERM / EACCES.
 *
 * This is the ONLY place in `@companion/desktop` that shells out to curl. It is
 * isolated strictly to the desktop runtime; React UI code never imports it.
 */
export async function fetchWithCurlFallback(
  url: string,
  timeoutMs = 2500,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = `${(err as { code?: unknown })?.code ?? ""} ${(err as Error)?.message ?? String(err)}`;
    if (process.platform !== "darwin" || !NETWORK_ERR_RE.test(msg) || !fs.existsSync("/usr/bin/curl")) {
      throw err;
    }

    const method = (init.method ?? "GET").toUpperCase();
    const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
    const args = ["-sS", "-m", String(timeoutSec), "-X", method, "-w", "\n%{http_code}"];
    const configLines: string[] = [];

    if (init.headers) {
      const hdrs = new Headers(init.headers);
      hdrs.forEach((value, key) => {
        const cleanVal = value.replace(/[\r\n]/g, " ");
        configLines.push(`header = "${key}: ${cleanVal.replace(/"/g, '\\"')}"`);
      });
    }
    if (configLines.length > 0) args.push("-K", "-");
    if (typeof init.body === "string" && init.body.length > 0) {
      args.push("--data-raw", init.body);
    }
    args.push(url);

    const { status: exitCode, stdout: out, stderr } = await new Promise<{ status: number; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn("/usr/bin/curl", args, {
          stdio: [configLines.length > 0 ? "pipe" : "ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (d) => {
          stdout += d.toString();
        });
        child.stderr?.on("data", (d) => {
          stderr += d.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ status: code ?? 1, stdout, stderr }));
        if (configLines.length > 0 && child.stdin) {
          child.stdin.end(configLines.join("\n") + "\n");
        }
      },
    );

    if (exitCode !== 0) {
      throw new Error(`curl fallback failed (${exitCode}): ${stderr.trim() || msg}`);
    }

    const nl = out.lastIndexOf("\n");
    const bodyText = nl >= 0 ? out.slice(0, nl) : "";
    const status = Number(nl >= 0 ? out.slice(nl + 1).trim() : "200") || 200;
    return new Response(bodyText, { status });
  }
}
