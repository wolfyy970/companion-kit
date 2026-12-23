import { expect, test } from "bun:test";
import type { KeychainStore } from "../src/host/keychain.js";
import {
  DESKTOP_SESSION_COOKIE,
  DesktopProxy,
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
