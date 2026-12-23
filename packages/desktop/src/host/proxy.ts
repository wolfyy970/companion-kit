import { randomBytes, timingSafeEqual } from "node:crypto";
import type { KeychainStore } from "./keychain.js";

/**
 * Profile B: loopback HTTP proxy.
 *
 * Security invariant 3: long-lived owner tokens live only in the Bun main
 * process / Keychain. The WebView receives a short-lived HttpOnly,
 * SameSite=Strict loopback session cookie via a one-time unlock code and
 * never sees a token in browser storage.
 */

export const DESKTOP_SESSION_COOKIE = "companion_desktop_session";
export const UNLOCK_PATH = "/_desktop/unlock";

export const STATIC_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; " +
  "base-uri 'none'; object-src 'none'; form-action 'self'";

const STATIC_SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": STATIC_CSP,
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

/**
 * Baseline headers enforced on EVERY response the proxy hands back to the WebView,
 * including responses relayed from upstream. Upstream may never weaken, replace or
 * omit them: the WebView origin is ours, so its security posture is ours too.
 */
export const HARDENED_PROXY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": STATIC_CSP,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

/**
 * Overwrite (never merge) the hardened header set onto a response header bag so an
 * upstream `Content-Security-Policy` (or a comma-joined duplicate) cannot survive.
 */
export function applySecurityHeaders(target: Headers, source: Readonly<Record<string, string>> = HARDENED_PROXY_HEADERS): Headers {
  for (const [name, value] of Object.entries(source)) target.set(name, value);
  return target;
}

const UNLOCK_TTL_MS = 15_000;
const ALLOWED_UNLOCK_PATHS = new Set(["/", "/now", "/settings", "/hosts", "/history"]);

function sanitizeUnlockTargetPath(targetPath: string): string {
  return ALLOWED_UNLOCK_PATHS.has(targetPath) ? targetPath : "/";
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function jsonResponse(payload: unknown, status = 200, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * A desktop-only route handler. It runs only after the loopback host check, the
 * origin check and the session cookie gate pass, and its response is passed
 * through `applySecurityHeaders` before it reaches the WebView.
 * Return `null` to fall through to the built-in `/_desktop/*` routes or the
 * upstream proxy.
 */
export type DesktopProxyRouteHandler = (
  req: Request,
  context: { url: URL; pathname: string; proxy: DesktopProxy },
) => Response | null | Promise<Response | null>;

/**
 * Extra routes the host app mounts behind the same session cookie gate as the
 * built-in `/_desktop/*` endpoints.
 *
 * Either a map keyed by exact pathname or pathname prefix (the longest matching
 * key wins) or a single handler called first for every authenticated request.
 * A pathname key matches the exact path and any path below it.
 */
export interface DesktopProxyCustomRoutes {
  routes?: Readonly<Record<string, DesktopProxyRouteHandler>>;
  handler?: DesktopProxyRouteHandler;
}

export interface DesktopProxyOptions {
  keychain: KeychainStore;
  /** Account name in the Keychain that holds the long-lived owner token. */
  ownerTokenAccount: string;
  /** Resolve the current upstream server base URL (e.g. http://host:port). */
  getUpstreamBase: () => string | null;
  /** Custom fetch (tests). Defaults to global fetch. */
  fetchImpl?: FetchLike;
  unlockTtlMs?: number;
  now?: () => number;
  /** Optional static asset directory to serve the bundled SPA from. */
  staticWebDir?: string;
  /** Called when the upstream returns 401 and the token is cleared. */
  onAuthError?: () => void;
  /**
   * Desktop-only routes mounted behind the loopback cookie gate. Accepts either
   * the `DesktopProxyCustomRoutes` object or a single handler function.
   */
  customRoutes?: DesktopProxyCustomRoutes | DesktopProxyRouteHandler;
  /** Shorthand for `customRoutes.handler`. */
  onAppRoute?: DesktopProxyRouteHandler;
}

/**
 * Pure handler factory. Testable without Bun.serve: pass a Request, get a Response.
 * `start()`/`stop()` bind it to a loopback Bun server when running under Bun.
 */
export class DesktopProxy {
  private readonly opts: DesktopProxyOptions;
  private readonly fetchImpl: FetchLike;
  private readonly unlockTtlMs: number;
  private readonly now: () => number;
  private readonly sessionNonce = randomBytes(32).toString("hex");
  private unlockCode: string | null = null;
  private unlockExpiresAt = 0;
  private unlockTargetPath = "/";
  private server: { stop(force?: boolean): void; port?: number } | null = null;
  private _port = 0;

  constructor(options: DesktopProxyOptions) {
    this.opts = options;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.unlockTtlMs = options.unlockTtlMs ?? UNLOCK_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  get port(): number {
    return this._port;
  }

  get origin(): string {
    return `http://127.0.0.1:${this._port}`;
  }

  /** Bind a loopback Bun server. Throws on non-Bun runtimes. */
  start(): string {
    if (this.server) return this.origin;
    const bunGlobal = (globalThis as { Bun?: { serve: (opts: unknown) => { stop(force?: boolean): void; port?: number } } }).Bun;
    if (!bunGlobal) throw new Error("DesktopProxy.start requires the Bun runtime; use handle() in Node tests");
    const server = bunGlobal.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req: Request) => this.handle(req),
    });
    this.server = server;
    this._port = server.port ?? 0;
    return this.origin;
  }

  stop(): void {
    this.server?.stop(true);
    this.server = null;
    this._port = 0;
  }

  /** Issue a fresh single-use unlock URL bound to the current loopback origin. */
  issueUnlockUrl(targetPath = "/"): string {
    const code = randomBytes(32).toString("hex");
    this.unlockCode = code;
    this.unlockExpiresAt = this.now() + this.unlockTtlMs;
    this.unlockTargetPath = sanitizeUnlockTargetPath(targetPath);
    return `${this.origin}${UNLOCK_PATH}?code=${code}`;
  }

  private isLoopbackHost(hostHeader: string | null): boolean {
    if (!hostHeader) return false;
    if (this._port > 0) return hostHeader === `127.0.0.1:${this._port}` || hostHeader === `localhost:${this._port}`;
    return hostHeader.startsWith("127.0.0.1") || hostHeader.startsWith("localhost");
  }

  private isAllowedOrigin(originHeader: string | null): boolean {
    if (!originHeader) return true;
    if (this._port > 0) return originHeader === this.origin;
    return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(originHeader);
  }

  private hasValidSessionCookie(req: Request): boolean {
    const provided = parseCookieValue(req.headers.get("cookie"), DESKTOP_SESSION_COOKIE);
    if (!provided) return false;
    return constantTimeEquals(provided, this.sessionNonce);
  }

  private handleUnlock(url: URL): Response {
    const supplied = url.searchParams.get("code") ?? "";
    const expected = this.unlockCode;
    const expiresAt = this.unlockExpiresAt;
    const targetPath = sanitizeUnlockTargetPath(this.unlockTargetPath);
    // Single-use: invalidate immediately regardless of match outcome.
    this.unlockCode = null;
    this.unlockExpiresAt = 0;
    this.unlockTargetPath = "/";

    if (!expected || this.now() > expiresAt || !constantTimeEquals(supplied, expected)) {
      return jsonResponse({ error: "invalid or expired unlock code" }, 403);
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: targetPath,
        "Set-Cookie": `${DESKTOP_SESSION_COOKIE}=${this.sessionNonce}; HttpOnly; SameSite=Strict; Path=/`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  async handle(req: Request): Promise<Response> {
    if (!this.isLoopbackHost(req.headers.get("host"))) {
      return jsonResponse({ error: "forbidden host" }, 403, STATIC_SECURITY_HEADERS);
    }
    if (!this.isAllowedOrigin(req.headers.get("origin"))) {
      return jsonResponse({ error: "cross-origin request blocked" }, 403, STATIC_SECURITY_HEADERS);
    }
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === UNLOCK_PATH) {
      return this.handleUnlock(url);
    }
    if (!this.hasValidSessionCookie(req)) {
      return jsonResponse({ error: "unauthorized" }, 401, STATIC_SECURITY_HEADERS);
    }
    const custom = await this.handleCustomRoute(req, url);
    if (custom) return this.hardenCustomResponse(custom);
    if (url.pathname.startsWith("/_desktop/")) {
      return this.handleDesktopRoute(req, url.pathname);
    }
    return this.proxyUpstream(req, url);
  }

  /** Resolve the configured custom route for this request, if any. */
  private async handleCustomRoute(req: Request, url: URL): Promise<Response | null> {
    const configured = this.opts.customRoutes;
    const routes = typeof configured === "function" ? undefined : configured?.routes;
    const handler = this.opts.onAppRoute ?? (typeof configured === "function" ? configured : configured?.handler);

    // Longest matching pathname key wins; a key matches the exact path or any path below it.
    let matched: DesktopProxyRouteHandler | undefined;
    let matchedLength = -1;
    if (routes) {
      for (const [prefix, fn] of Object.entries(routes)) {
        const key = prefix.startsWith("/") ? prefix : `/${prefix}`;
        const base = key.endsWith("/") && key.length > 1 ? key.slice(0, -1) : key;
        const hit = url.pathname === base || url.pathname.startsWith(`${base}/`);
        if (hit && base.length > matchedLength) {
          matched = fn;
          matchedLength = base.length;
        }
      }
    }
    if (matched) {
      const res = await matched(req, { url, pathname: url.pathname, proxy: this });
      if (res) return res;
    }
    if (handler) {
      const res = await handler(req, { url, pathname: url.pathname, proxy: this });
      if (res) return res;
    }
    return null;
  }

  /** Every custom route response carries the same hardened headers as proxied ones. */
  private hardenCustomResponse(res: Response): Response {
    const headers = new Headers(res.headers);
    applySecurityHeaders(headers, HARDENED_PROXY_HEADERS);
    if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }

  private async handleDesktopRoute(req: Request, pathname: string): Promise<Response> {
    // Custom routes are resolved before this method, so a host app can mount new
    // endpoints or answer under the built-in prefix without touching the proxy.
    if (req.method === "POST" && this._port > 0 && req.headers.get("origin") !== this.origin) {
      return jsonResponse({ error: "origin header required" }, 403, STATIC_SECURITY_HEADERS);
    }
    if (req.method === "GET" && pathname === "/_desktop/session") {
      return jsonResponse({ desktop: true, authenticated: Boolean(this.opts.getUpstreamBase()) });
    }
    return jsonResponse({ error: "not found" }, 404, STATIC_SECURITY_HEADERS);
  }

  private async proxyUpstream(req: Request, url: URL): Promise<Response> {
    const upstreamBase = this.opts.getUpstreamBase();
    if (!upstreamBase) {
      return jsonResponse({ error: "server not configured" }, 503, STATIC_SECURITY_HEADERS);
    }
    let base: URL;
    try {
      base = new URL(upstreamBase);
    } catch {
      return jsonResponse({ error: "configured server URL is invalid" }, 500, STATIC_SECURITY_HEADERS);
    }
    if (base.protocol !== "http:" && base.protocol !== "https:") {
      return jsonResponse({ error: "configured server URL is invalid" }, 500, STATIC_SECURITY_HEADERS);
    }

    const targetUrl = `${base.origin}${url.pathname}${url.search}`;
    const headers = new Headers(req.headers);
    // Never leak loopback cookies or client-provided Authorization headers upstream.
    headers.delete("cookie");
    headers.delete("authorization");
    headers.delete("host");
    headers.delete("origin");

    const token = await this.opts.keychain.getToken(this.opts.ownerTokenAccount);
    if (token) headers.set("Authorization", `Bearer ${token}`);

    const init: RequestInit = { method: req.method, headers, redirect: "manual" };
    if (req.method !== "GET" && req.method !== "HEAD") init.body = req.body;

    let upstream: Response;
    try {
      upstream = await this.fetchImpl(targetUrl, init);
    } catch {
      return jsonResponse({ error: "upstream unreachable" }, 502, STATIC_SECURITY_HEADERS);
    }

    if (upstream.status === 401) {
      await this.opts.keychain.deleteToken(this.opts.ownerTokenAccount);
      this.opts.onAuthError?.();
    }

    const respHeaders = new Headers(upstream.headers);
    // Never echo Authorization or Set-Cookie headers back to the WebView origin.
    respHeaders.delete("authorization");
    respHeaders.delete("set-cookie");
    applySecurityHeaders(respHeaders, HARDENED_PROXY_HEADERS);
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  }
}

/** Build the strict CSP header value for a served static document. */
export function buildStaticHeaders(contentType: string): Record<string, string> {
  return { ...STATIC_SECURITY_HEADERS, "Content-Type": contentType };
}

export function isLoopbackOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}
