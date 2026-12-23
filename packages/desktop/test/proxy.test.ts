import { expect, test } from "bun:test";
import type { KeychainStore } from "../src/host/keychain.js";
import {
  DESKTOP_SESSION_COOKIE,
  DesktopProxy,
  HARDENED_PROXY_HEADERS,
  STATIC_CSP,
  isLoopbackOrigin,
} from "../src/host/proxy.js";

function makeKeychain(token: string | null): { keychain: KeychainStore; deleted: string[] } {
  const deleted: string[] = [];
  const store: KeychainStore = {
    get: async () => token,
    set: async () => true,
    delete: async () => true,
    getToken: async () => token,
    setToken: async () => {},
    deleteToken: async (acct) => {
      deleted.push(acct);
    },
  };
  return { keychain: store, deleted };
}

const OWNER = "owner-token";

function parseSetCookie(res: Response): string | null {
  return res.headers.get("set-cookie");
}

function cookieValue(setCookie: string | null): string {
  if (!setCookie) return "";
  const m = new RegExp(`${DESKTOP_SESSION_COOKIE}=([^;]+)`).exec(setCookie);
  return m ? m[1]! : "";
}

test("unlock sets a single-use HttpOnly SameSite=Strict cookie and rejects replay", async () => {
  const { keychain } = makeKeychain("long-lived-token");
  const proxy = new DesktopProxy({
    keychain,
    ownerTokenAccount: OWNER,
    getUpstreamBase: () => "http://127.0.0.1:9999",
    now: () => 1000,
  });
  // Bind a loopback port so host/origin checks have a concrete port to compare.
  const origin = proxy.start();
  try {
    const unlockUrl = proxy.issueUnlockUrl("/");
    const code = new URL(unlockUrl).searchParams.get("code")!;

    // First use: succeeds, sets the session cookie.
    const first = await proxy.handle(
      new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
    );
    expect(first.status).toBe(302);
    const setCookie = parseSetCookie(first);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).not.toContain("long-lived-token");

    // Second use of the same code: single-use, rejected.
    const replay = await proxy.handle(
      new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
    );
    expect(replay.status).toBe(403);

    // Without the cookie, protected routes are unauthorized.
    const noCookie = await proxy.handle(
      new Request(`${origin}/_desktop/session`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
    );
    expect(noCookie.status).toBe(401);

    // With the cookie, the session route works.
    const ck = cookieValue(setCookie);
    const withCookie = await proxy.handle(
      new Request(`${origin}/_desktop/session`, {
        headers: { host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` },
      }),
    );
    expect(withCookie.status).toBe(200);
    const body = (await withCookie.json()) as { authenticated: boolean };
    expect(body.authenticated).toBe(true);
  } finally {
    proxy.stop();
  }
});

test("expired unlock code is rejected", async () => {
  const { keychain } = makeKeychain("t");
  let now = 1000;
  const proxy = new DesktopProxy({ keychain, ownerTokenAccount: OWNER, getUpstreamBase: () => null, now: () => now, unlockTtlMs: 100 });
  const origin = proxy.start();
  try {
    const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
    now += 5000;
    const res = await proxy.handle(
      new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
    );
    expect(res.status).toBe(403);
  } finally {
    proxy.stop();
  }
});

test("non-loopback Host and cross-origin requests are blocked", async () => {
  const { keychain } = makeKeychain("t");
  const proxy = new DesktopProxy({ keychain, ownerTokenAccount: OWNER, getUpstreamBase: () => null });
  const badHost = await proxy.handle(new Request("http://evil.example/", { headers: { host: "evil.example" } }));
  expect(badHost.status).toBe(403);

  const crossOrigin = await proxy.handle(
    new Request("http://127.0.0.1/_desktop/session", {
      headers: { host: "127.0.0.1", origin: "http://evil.example" },
    }),
  );
  expect(crossOrigin.status).toBe(403);
});

test("upstream proxying injects the bearer token and never leaks it to the WebView", async () => {
  const { keychain } = makeKeychain("SUPER_SECRET_OWNER_TOKEN");
  let seenAuth: string | null | undefined;
  const proxy = new DesktopProxy({
    keychain,
    ownerTokenAccount: OWNER,
    getUpstreamBase: () => "http://upstream.internal:9100",
    now: () => 0,
    unlockTtlMs: 1e9,
    fetchImpl: async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenAuth = headers.get("authorization");
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "set-cookie": "upstream=leak", authorization: "Bearer SUPER_SECRET_OWNER_TOKEN" },
      });
    },
  });
  const origin = proxy.start();
  try {
    const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
    const unlock = await proxy.handle(
      new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
    );
    const ck = cookieValue(parseSetCookie(unlock));

    const res = await proxy.handle(
      new Request(`${origin}/v1/things`, {
        headers: { host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` },
      }),
    );
    expect(res.status).toBe(200);
    expect(seenAuth).toBe("Bearer SUPER_SECRET_OWNER_TOKEN");
    // Upstream Set-Cookie and Authorization must be stripped before returning to the WebView.
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("authorization")).toBeNull();
  } finally {
    proxy.stop();
  }
});

/** Create a proxy already unlocked, returning a helper that makes authenticated requests. */
async function unlockedProxy(
  upstreamHeaders: Record<string, string>,
  opts: { status?: number; body?: string; contentType?: string } = {},
): Promise<{ proxy: DesktopProxy; get: (path?: string) => Promise<Response> }> {
  const { keychain } = makeKeychain("owner-token");
  const proxy = new DesktopProxy({
    keychain,
    ownerTokenAccount: OWNER,
    getUpstreamBase: () => "http://upstream.internal:9100",
    now: () => 0,
    unlockTtlMs: 1e9,
    fetchImpl: async () =>
      new Response(opts.body ?? JSON.stringify({ ok: true }), {
        status: opts.status ?? 200,
        headers: { "content-type": opts.contentType ?? "application/json", ...upstreamHeaders },
      }),
  });
  const origin = proxy.start();
  const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
  const unlock = await proxy.handle(
    new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
  );
  const ck = cookieValue(parseSetCookie(unlock));
  const get = (path = "/v1/things") =>
    proxy.handle(
      new Request(`${origin}${path}`, {
        headers: { host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` },
      }),
    );
  return { proxy, get };
}

test("proxied responses always carry the hardened baseline security headers", async () => {
  const { proxy, get } = await unlockedProxy({});
  try {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toBe(STATIC_CSP);
  } finally {
    proxy.stop();
  }
});

test("upstream cannot weaken, replace or omit the proxy CSP or its other security headers", async () => {
  const { proxy, get } = await unlockedProxy({
    // A permissive upstream CSP plus an attempted spoof of the other baseline headers.
    "content-security-policy": "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:",
    "content-security-policy-report-only": "default-src *",
    "x-frame-options": "ALLOWALL",
    "x-content-type-options": "",
    "referrer-policy": "unsafe-url",
  });
  try {
    const res = await get();
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy");
    expect(csp).toBe(STATIC_CSP);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("default-src *");
    // Overwritten, never comma-joined with the upstream value.
    expect(csp).not.toContain(",");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  } finally {
    proxy.stop();
  }
});

test("error paths (unauthorized, forbidden host, cross-origin) also carry the hardened CSP", async () => {
  const { keychain } = makeKeychain("t");
  const proxy = new DesktopProxy({ keychain, ownerTokenAccount: OWNER, getUpstreamBase: () => null });
  const unauth = await proxy.handle(new Request("http://127.0.0.1/_desktop/session", { headers: { host: "127.0.0.1" } }));
  expect(unauth.status).toBe(401);
  expect(unauth.headers.get("content-security-policy")).toBe(STATIC_CSP);
  expect(unauth.headers.get("x-frame-options")).toBe("DENY");
  expect(unauth.headers.get("x-content-type-options")).toBe("nosniff");
  expect(unauth.headers.get("referrer-policy")).toBe("no-referrer");
  const badHost = await proxy.handle(new Request("http://evil.example/", { headers: { host: "evil.example" } }));
  expect(badHost.status).toBe(403);
  expect(badHost.headers.get("content-security-policy")).toBe(STATIC_CSP);
});

test("HARDENED_PROXY_HEADERS is the single source for the baseline set", () => {
  expect(Object.keys(HARDENED_PROXY_HEADERS).sort()).toEqual(
    ["Content-Security-Policy", "Referrer-Policy", "X-Content-Type-Options", "X-Frame-Options"].sort(),
  );
  expect(HARDENED_PROXY_HEADERS["Content-Security-Policy"]).toBe(STATIC_CSP);
});

test("CSP header is strict and includes no unsafe-inline or unsafe-eval", () => {
  expect(STATIC_CSP).toContain("default-src 'self'");
  expect(STATIC_CSP).toContain("frame-ancestors 'none'");
  expect(STATIC_CSP).toContain("object-src 'none'");
  expect(STATIC_CSP).not.toContain("unsafe-inline");
  expect(STATIC_CSP).not.toContain("unsafe-eval");
});

test("isLoopbackOrigin identifies loopback origins only", () => {
  expect(isLoopbackOrigin("http://127.0.0.1:5000")).toBe(true);
  expect(isLoopbackOrigin("http://localhost:5000")).toBe(true);
  expect(isLoopbackOrigin("http://192.168.1.5:5000")).toBe(false);
});
