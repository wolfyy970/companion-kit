import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";

const CURL = "/usr/bin/curl";
const NETWORK_ERR_RE = /EHOSTUNREACH|ENETUNREACH|EPERM|EACCES|Unable to connect|Failed to fetch|fetch failed/i;
/** What curl has already dealt with when it hands on an answer. */
const HOP_HEADERS = ["connection", "keep-alive", "transfer-encoding"];

/**
 * Fetch wrapper that falls back to Apple-signed `/usr/bin/curl` when macOS Local
 * Network Privacy rejects an unsigned app binary's socket with EHOSTUNREACH /
 * ENETUNREACH / EPERM / EACCES.
 *
 * This is the ONLY place in `@companion/desktop` that shells out to curl. It is
 * isolated strictly to the desktop runtime; React UI code never imports it.
 *
 * `timeoutMs` counts when `init` has no signal of its own.
 */
export async function fetchWithCurlFallback(
  url: string,
  timeoutMs = 2500,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const asked: RequestInit = { ...init, signal: init.signal ?? AbortSignal.timeout(timeoutMs) };
  const canFallBack = process.platform === "darwin" && fs.existsSync(CURL);
  // A stream can be sent once. It is kept, in case it has to be sent again.
  if (canFallBack && asked.body instanceof ReadableStream) asked.body = await new Response(asked.body).arrayBuffer();
  try {
    return await fetchImpl(url, asked);
  } catch (err) {
    const msg = `${(err as { code?: unknown })?.code ?? ""} ${(err as Error)?.message ?? String(err)}`;
    if (!canFallBack || !NETWORK_ERR_RE.test(msg)) throw err;
    return curlFetch(url, asked);
  }
}

/** `fetch` by way of curl: headers, packed or endless answers and all. Nothing of it is seen in the list of processes. */
export async function curlFetch(url: string, init: RequestInit = {}): Promise<Response> {
  init.signal?.throwIfAborted();
  const method = (init.method ?? "GET").toUpperCase();
  const quoted = (value: string) => `"${value.replace(/[\r\n]/g, " ").replace(/[\\"]/g, "\\$&")}"`;
  const packed = init.body === undefined || init.body === null ? null : new Response(init.body);
  const headers = new Headers(init.headers);
  const type = packed?.headers.get("content-type");
  if (type && !headers.has("content-type")) headers.set("content-type", type);

  const config = [`url = ${quoted(url)}`, 'header = "Expect:"'];
  config.push(method === "HEAD" ? "head" : `request = ${quoted(method)}`);
  headers.forEach((value, name) => config.push(`header = ${quoted(`${name}: ${value}`)}`));
  // Standard input is taken by what must not be seen, so a body goes by way of a file only this person can read.
  let folder: string | null = null;
  if (packed) {
    const body = Buffer.from(await packed.arrayBuffer());
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "send-"));
    fs.writeFileSync(path.join(folder, "body"), body, { mode: 0o600 });
    if (!headers.has("content-type")) config.push('header = "Content-Type:"');
    config.push(`data-binary = ${quoted(`@${path.join(folder, "body")}`)}`);
  }

  // "-q" only counts as the very first: nothing in the person's ~/.curlrc, such as "location", may lead the key elsewhere.
  const child = spawn(CURL, ["-q", "-sS", "-N", "-i", "-K", "-"], { stdio: ["pipe", "pipe", "pipe"] });
  const stop = () => void child.kill();
  init.signal?.addEventListener("abort", stop);
  let complaint = "";
  child.stderr.on("data", (d) => (complaint += String(d)));
  const ended = new Promise<number>((resolve) => {
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  }).finally(() => {
    init.signal?.removeEventListener("abort", stop);
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  });
  child.stdin.on("error", () => {}); // It ended before it had read everything, and says why itself.
  child.stdin.end(`${config.join("\n")}\n`);

  const out = (child.stdout as Readable)[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const failed = async (): Promise<Error> => {
    await ended;
    return init.signal?.aborted ? (init.signal.reason as Error) : new Error(`curl fallback failed: ${complaint.trim() || "no answer"}`);
  };

  // Everything up to the first empty line, leaving out answers that only say "go on".
  let seen = Buffer.alloc(0);
  let head = "";
  for (;;) {
    const end = seen.indexOf("\r\n\r\n");
    if (end >= 0) {
      head = seen.subarray(0, end).toString("latin1");
      seen = seen.subarray(end + 4);
      if (!/^HTTP\/\S+ 1\d\d/.test(head)) break;
      continue;
    }
    const { value, done } = await out.next();
    if (done) throw await failed();
    seen = Buffer.concat([seen, value]);
  }
  const [first, ...lines] = head.split("\r\n");
  const answered = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0) answered.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  for (const name of HOP_HEADERS) answered.delete(name);

  const body = new ReadableStream<Uint8Array>({
    async pull(to) {
      if (seen.length) {
        to.enqueue(new Uint8Array(seen));
        seen = Buffer.alloc(0);
        return;
      }
      const { value, done } = await out.next();
      if (!done) to.enqueue(new Uint8Array(value));
      else if ((await ended) === 0) to.close();
      else throw await failed();
    },
    cancel: stop,
  });
  const status = Number(/^HTTP\/\S+ (\d{3})/.exec(first ?? "")?.[1]);
  const empty = method === "HEAD" || status === 204 || status === 304;
  return new Response(empty ? null : body, { status, headers: answered });
}
