import { expect, test } from "bun:test";
import {
  DESKTOP_SESSION_COOKIE,
  DesktopProxy,
  HARDENED_PROXY_HEADERS,
  STATIC_CSP,
  isLoopbackOrigin,
  type DesktopProxyOptions,
} from "../src/host/proxy.js";

/** A server that is open, or none. */
function openOn(fetch: ((path: string, init?: RequestInit) => Promise<Response>) | null): DesktopProxyOptions["connection"] {
  const server = { id: "http://server.internal:9100", name: "server", address: "server.internal" };
  return {
    fetch: fetch ?? (() => Promise.reject(new Error("No server is open"))),
    view: () => ({ open: fetch && { server, turn: 1 } }) as ReturnType<DesktopProxyOptions["connection"]["view"]>,
  };
}

const ok = async () => Response.json({ ok: true });

function parseSetCookie(res: Response): string | null {
  return res.headers.get("set-cookie");
}

function cookieValue(setCookie: string | null): string {
  if (!setCookie) return "";
  const m = new RegExp(`${DESKTOP_SESSION_COOKIE}=([^;]+)`).exec(setCookie);
  return m ? m[1]! : "";
}

test("unlock sets a single-use HttpOnly SameSite=Strict cookie and rejects replay", async () => {
  const proxy = new DesktopProxy({
    connection: openOn(ok),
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
  let now = 1000;
  const proxy = new DesktopProxy({ connection: openOn(null), now: () => now, unlockTtlMs: 100 });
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
  const proxy = new DesktopProxy({ connection: openOn(null) });
  const badHost = await proxy.handle(new Request("http://evil.example/", { headers: { host: "evil.example" } }));
  expect(badHost.status).toBe(403);

  const crossOrigin = await proxy.handle(
    new Request("http://127.0.0.1/_desktop/session", {
      headers: { host: "127.0.0.1", origin: "http://evil.example" },
    }),
  );
  expect(crossOrigin.status).toBe(403);
});

test("a request goes to the open server without the window's cookie or key, and nothing secret comes back", async () => {
  let sent: { path: string; headers: Headers; body: string } | null = null;
  const { proxy, get } = await unlockedProxy(async (path, init) => {
    sent = { path, headers: new Headers(init?.headers), body: await new Response(init?.body).text() };
    return Response.json({ ok: true }, { headers: { "set-cookie": "upstream=leak", authorization: "Bearer theirs" } });
  });
  try {
    const res = await get("/v1/things?all=1", { method: "POST", body: "hello", headers: { authorization: "Bearer from-the-page" } });
    expect(res.status).toBe(200);
    expect(sent!.path).toBe("/v1/things?all=1");
    expect(sent!.body).toBe("hello");
    for (const name of ["authorization", "cookie", "host", "origin"]) expect(sent!.headers.has(name)).toBe(false);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("authorization")).toBeNull();
  } finally {
    proxy.stop();
  }
});

test("without an open server, or an answer from it, the page is told so", async () => {
  const none = await unlockedProxy(null);
  expect((await none.get()).status).toBe(503);
  none.proxy.stop();
  const silent = await unlockedProxy(() => Promise.reject(new Error("gone")));
  expect((await silent.get()).status).toBe(502);
  silent.proxy.stop();
});

/** Create a proxy already unlocked, returning a helper that makes authenticated requests. */
async function unlockedProxy(
  fetch: Parameters<typeof openOn>[0],
): Promise<{ proxy: DesktopProxy; get: (path?: string, init?: RequestInit) => Promise<Response> }> {
  const proxy = new DesktopProxy({ connection: openOn(fetch), now: () => 0, unlockTtlMs: 1e9 });
  const origin = proxy.start();
  const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
  const unlock = await proxy.handle(
    new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
  );
  const ck = cookieValue(parseSetCookie(unlock));
  const get = (path = "/v1/things", init: RequestInit = {}) =>
    proxy.handle(
      new Request(`${origin}${path}`, {
        ...init,
        headers: { ...init.headers, host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` },
      }),
    );
  return { proxy, get };
}

test("proxied responses always carry the hardened baseline security headers", async () => {
  const { proxy, get } = await unlockedProxy(ok);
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
  const { proxy, get } = await unlockedProxy(async () => Response.json({}, { headers: {
    // A permissive upstream CSP plus an attempted spoof of the other baseline headers.
    "content-security-policy": "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:",
    "content-security-policy-report-only": "default-src *",
    "x-frame-options": "ALLOWALL",
    "x-content-type-options": "",
    "referrer-policy": "unsafe-url",
  } }));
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
  const proxy = new DesktopProxy({ connection: openOn(null) });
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

// ---------- customRoutes / onAppRoute ----------

test("custom routes are mounted behind the loopback session cookie gate", async () => {
  const proxy = new DesktopProxy({
    connection: openOn(ok),
    now: () => 0,
    unlockTtlMs: 1e9,
    customRoutes: {
      routes: {
        "/_desktop/diagnostics": () => new Response(JSON.stringify({ bundle: "diag" }), { status: 200, headers: { "content-type": "application/json" } }),
        "/api/local": () => new Response("local", { status: 200, headers: { "content-type": "text/plain" } }),
      },
    },
  });
  const origin = proxy.start();
  try {
    // Without a session cookie even a custom route is unauthorized.
    const blocked = await proxy.handle(new Request(`${origin}/_desktop/diagnostics`, { headers: { host: `127.0.0.1:${proxy.port}` } }));
    expect(blocked.status).toBe(401);
    expect(blocked.headers.get("content-security-policy")).toBe(STATIC_CSP);

    const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
    const unlock = await proxy.handle(new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }));
    const ck = cookieValue(parseSetCookie(unlock));
    const auth = { host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` };

    const diag = await proxy.handle(new Request(`${origin}/_desktop/diagnostics`, { headers: auth }));
    expect(diag.status).toBe(200);
    expect(await diag.json()).toEqual({ bundle: "diag" });
    // Custom responses carry the hardened headers too.
    expect(diag.headers.get("content-security-policy")).toBe(STATIC_CSP);
    expect(diag.headers.get("x-frame-options")).toBe("DENY");
    expect(diag.headers.get("x-content-type-options")).toBe("nosniff");
    expect(diag.headers.get("cache-control")).toBe("no-store");

    // Prefix routes match nested paths under the same key.
    const nested = await proxy.handle(new Request(`${origin}/api/local/status`, { headers: auth }));
    expect(nested.status).toBe(200);
    expect(await nested.text()).toBe("local");

    // A custom response cannot downgrade the hardened headers.
    const sneaky = new DesktopProxy({
      connection: openOn(null),
      onAppRoute: () => new Response("x", { status: 200, headers: { "content-security-policy": "default-src *", "x-frame-options": "ALLOWALL" } }),
    });
    const sneakyOrigin = sneaky.start();
    try {
      const sneakyCode = new URL(sneaky.issueUnlockUrl("/")).searchParams.get("code")!;
      const sneakyUnlock = await sneaky.handle(new Request(`${sneakyOrigin}/_desktop/unlock?code=${sneakyCode}`, { headers: { host: `127.0.0.1:${sneaky.port}` } }));
      const sneakyCookie = cookieValue(parseSetCookie(sneakyUnlock));
      const res = await sneaky.handle(new Request(`${sneakyOrigin}/anything`, { headers: { host: `127.0.0.1:${sneaky.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${sneakyCookie}` } }));
      expect(res.headers.get("content-security-policy")).toBe(STATIC_CSP);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    } finally {
      sneaky.stop();
    }
  } finally {
    proxy.stop();
  }
});

test("custom routes fall through when a handler returns null; onAppRoute runs after named routes", async () => {
  const seen: string[] = [];
  const proxy = new DesktopProxy({
    connection: openOn(async () => Response.json({ from: "upstream" })),
    now: () => 0,
    unlockTtlMs: 1e9,
    customRoutes: { routes: { "/api/local": () => null } },
    onAppRoute: (req, ctx) => {
      seen.push(ctx.pathname);
      if (ctx.pathname === "/api/echo") return new Response(JSON.stringify({ method: req.method }), { status: 200, headers: { "content-type": "application/json" } });
      return null;
    },
  });
  const origin = proxy.start();
  try {
    const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
    const unlock = await proxy.handle(new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }));
    const ck = cookieValue(parseSetCookie(unlock));
    const auth = { host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` };

    // Named route returns null, the handler does not match: falls through to the upstream proxy.
    const viaUpstream = await proxy.handle(new Request(`${origin}/api/local`, { headers: auth }));
    expect(await viaUpstream.json()).toEqual({ from: "upstream" });

    const echo = await proxy.handle(new Request(`${origin}/api/echo`, { method: "POST", headers: auth, body: "hi" }));
    expect(await echo.json()).toEqual({ method: "POST" });
    expect(seen).toContain("/api/echo");

    // Built-in desktop routes still answer when nothing custom matches.
    const session = await proxy.handle(new Request(`${origin}/_desktop/session`, { headers: auth }));
    expect(await session.json()).toMatchObject({ desktop: true, authenticated: true });
  } finally {
    proxy.stop();
  }
});

test("longest matching custom route key wins", async () => {
  const proxy = new DesktopProxy({
    connection: openOn(null),
    now: () => 0,
    unlockTtlMs: 1e9,
    customRoutes: {
      routes: {
        "/api": () => new Response("broad", { status: 200 }),
        "/api/local/admin": () => new Response("narrow", { status: 200 }),
      },
    },
  });
  const origin = proxy.start();
  try {
    const code = new URL(proxy.issueUnlockUrl("/")).searchParams.get("code")!;
    const unlock = await proxy.handle(new Request(`${origin}/_desktop/unlock?code=${code}`, { headers: { host: `127.0.0.1:${proxy.port}` } }));
    const ck = cookieValue(parseSetCookie(unlock));
    const auth = { host: `127.0.0.1:${proxy.port}`, cookie: `${DESKTOP_SESSION_COOKIE}=${ck}` };
    expect(await (await proxy.handle(new Request(`${origin}/api/thing`, { headers: auth }))).text()).toBe("broad");
    expect(await (await proxy.handle(new Request(`${origin}/api/local/admin/keys`, { headers: auth }))).text()).toBe("narrow");
  } finally {
    proxy.stop();
  }
});

test("issueUnlockUrl allows /guide and sanitizes disallowed paths to /", async () => {
  const proxy = new DesktopProxy({
    connection: openOn(null),
    now: () => 1000,
  });
  const origin = proxy.start();
  try {
    const guideCode = new URL(proxy.issueUnlockUrl("/guide")).searchParams.get("code")!;
    const guideRes = await proxy.handle(
      new Request(`${origin}/_desktop/unlock?code=${guideCode}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
    );
    expect(guideRes.status).toBe(302);
    expect(guideRes.headers.get("location")).toBe("/guide");

    for (const badPath of ["/evil", "//evil.com"]) {
      const badCode = new URL(proxy.issueUnlockUrl(badPath)).searchParams.get("code")!;
      const badRes = await proxy.handle(
        new Request(`${origin}/_desktop/unlock?code=${badCode}`, { headers: { host: `127.0.0.1:${proxy.port}` } }),
      );
      expect(badRes.status).toBe(302);
      expect(badRes.headers.get("location")).toBe("/");
    }
  } finally {
    proxy.stop();
  }
});
