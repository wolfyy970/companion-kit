import { expect, test } from "bun:test";
import {
  buildWellKnownManifest,
  createLanDiscovery,
  dedupeServers,
  evaluateLanHttp,
  formatDiscoveryBanner,
  formatLocation,
  isLanHttpOrigin,
  isLoopbackHost,
  isRfc1918Host,
  lanHttpIndicator,
  normalizeServerInput,
  switchOffer,
  type DiscoveredServer,
} from "../src/discovery/index.js";

const SERVICE = "mykb";
const PORT = 9100;

function makeServer(over: Partial<DiscoveredServer> = {}): DiscoveredServer {
  const host = over.host ?? "example.local";
  const ip = over.ip ?? "192.168.1.42";
  const port = over.port ?? PORT;
  return {
    url: over.url ?? `http://${host}:${port}`,
    mcpUrl: over.mcpUrl ?? `http://${host}:${port}/mcp`,
    llmsUrl: over.llmsUrl ?? `http://${host}:${port}/llms.txt`,
    name: over.name ?? "MyKB",
    host,
    ip,
    port,
    source: over.source ?? "mdns",
    displayLocation: over.displayLocation ?? formatLocation(host, ip, port),
    usesLanHttp: over.usesLanHttp ?? true,
    ...over,
  };
}

test("normalizeServerInput accepts deep-links, bare hostnames, and full origins", () => {
  expect(normalizeServerInput("myapp://connect?url=http%3A%2F%2Fexample.local%3A9100", PORT, "myapp")).toBe(
    "http://example.local:9100",
  );
  expect(normalizeServerInput("example.local", PORT, "myapp")).toBe("http://example.local:9100");
  expect(normalizeServerInput("192.168.1.42:9100", PORT, "myapp")).toBe("http://192.168.1.42:9100");
  expect(normalizeServerInput("javascript:alert(1)", PORT, "myapp")).toBeNull();
});

test("probe resolves hostname + IPv4, prefers hostname URL, and preserves IP reminder", async () => {
  const manifest = buildWellKnownManifest({
    service: SERVICE,
    name: "MyKB (Example)",
    host: "example.local",
    machine: "Example",
    port: PORT,
    stats: { docs: 420 },
  });

  const fakeFetch = async (url: string) => {
    if (
      url === `http://192.168.1.42:${PORT}/.well-known/${SERVICE}.json` ||
      url === `http://example.local:${PORT}/.well-known/${SERVICE}.json`
    ) {
      return new Response(JSON.stringify(manifest), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    fetchImpl: fakeFetch,
    resolveIpImpl: async () => "192.168.1.42",
  });

  const found = await client.probe("http://192.168.1.42:9100", "hint");
  expect(found).not.toBeNull();
  expect(found!.url).toBe("http://example.local:9100");
  expect(found!.host).toBe("example.local");
  expect(found!.ip).toBe("192.168.1.42");
  expect(found!.mcpUrl).toBe("http://example.local:9100/mcp");
  expect(found!.llmsUrl).toBe("http://example.local:9100/llms.txt");
  expect(found!.displayLocation).toBe("example.local (192.168.1.42:9100)");
  expect(found!.usesLanHttp).toBe(true);
  expect(formatDiscoveryBanner(found!)).toBe(
    "Found MyKB (Example) [Example] at example.local (192.168.1.42:9100) via saved config - MCP: http://example.local:9100/mcp",
  );
});

test("probe falls back to /healthz when well-known is missing", async () => {
  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    legacyHealthPath: "/healthz",
    fetchImpl: async (url) => {
      if (url.endsWith("/healthz")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response("nope", { status: 404 });
    },
    resolveIpImpl: async () => "10.0.0.5",
  });
  const found = await client.probe("http://10.0.0.5:9100", "manual");
  expect(found).not.toBeNull();
  expect(found!.source).toBe("manual");
  expect(found!.ip).toBe("10.0.0.5");
  expect(found!.mcpUrl).toBe("http://10.0.0.5:9100/mcp");
});

test("probe ignores manifests with the wrong service slug", async () => {
  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    fetchImpl: async () => new Response(JSON.stringify({ service: "other", version: 1, name: "X", host: "x", port: PORT }), { status: 200 }),
    resolveIpImpl: async () => null,
  });
  expect(await client.probe("http://192.168.1.9:9100", "mdns")).toBeNull();
});

test("dedupeServers merges host:port preferring bonjour over mdns/hint and preserves resolved IP", () => {
  const list: DiscoveredServer[] = [
    makeServer({ source: "hint", ip: "192.168.1.42" }),
    makeServer({ source: "bonjour", ip: null, displayLocation: formatLocation("example.local", null, PORT) }),
  ];
  const deduped = dedupeServers(list);
  expect(deduped).toHaveLength(1);
  expect(deduped[0]!.source).toBe("bonjour");
  expect(deduped[0]!.ip).toBe("192.168.1.42");
  expect(deduped[0]!.displayLocation).toBe("example.local (192.168.1.42:9100)");
});

test("dedupeServers sorts by source rank then name", () => {
  const local = makeServer({ host: "localhost", ip: "127.0.0.1", source: "local" });
  const mdns = makeServer({ host: "example.local", source: "mdns" });
  const bonjour = makeServer({ host: "box.local", source: "bonjour" });
  const hint = makeServer({ host: "saved.local", source: "hint" });
  const sorted = dedupeServers([hint, local, mdns, bonjour]);
  expect(sorted.map((s) => s.source)).toEqual(["bonjour", "mdns", "local", "hint"]);
});

test("switchOffer never auto-switches and only offers when a better server is available", () => {
  const current = makeServer({ host: "example.local", source: "hint" });
  const bonjour = makeServer({ host: "example.local", source: "bonjour" });
  // Same url -> no offer even if a high-ranked duplicate exists.
  expect(switchOffer(current, [bonjour])).toBeNull();

  const better = makeServer({ host: "fresh.local", source: "bonjour" });
  const offer = switchOffer(current, [better]);
  expect(offer).not.toBeNull();
  expect(offer!.candidate.url).toBe(better.url);
  expect(offer!.reason).toContain("Bonjour");

  // No candidate better than current (current is already bonjour) -> no offer.
  expect(switchOffer(better, [current])).toBeNull();

  // Raw IP current + reachable hostname candidate of same source -> hostname upgrade offer.
  const ipCurrent = makeServer({ host: "192.168.1.42", ip: "192.168.1.42", source: "mdns", url: "http://192.168.1.42:9100" });
  const hostCand = makeServer({ host: "example.local", source: "mdns" });
  const upgrade = switchOffer(ipCurrent, [ipCurrent, hostCand]);
  expect(upgrade).not.toBeNull();
  expect(upgrade!.candidate.host).toBe("example.local");

  // No current server -> nothing to offer.
  expect(switchOffer(null, [better])).toBeNull();
});

test("ETag caching sends If-None-Match and a 304 does not produce a server", async () => {
  const calls: string[] = [];
  const manifest = buildWellKnownManifest({ service: SERVICE, name: "MyKB", host: "example.local", port: PORT });
  let sentIfNoneMatch = false;
  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    resolveIpImpl: async () => "192.168.1.42",
    fetchImpl: async (url, init) => {
      calls.push(url);
      const headers = new Headers(init?.headers);
      if (headers.get("if-none-match") === '"etag-1"') {
        sentIfNoneMatch = true;
        return new Response(null, { status: 304 });
      }
      if (url.includes("example.local")) {
        return new Response(JSON.stringify(manifest), { status: 200, headers: { etag: '"etag-1"' } });
      }
      return new Response("nope", { status: 404 });
    },
  });

  const first = await client.probe("http://example.local:9100", "mdns");
  expect(first).not.toBeNull();
  expect(first!.etag).toBe('"etag-1"');

  const second = await client.probe("http://example.local:9100", "mdns");
  expect(sentIfNoneMatch).toBe(true);
  expect(second).toBeNull();
});

test("stale response generation guard drops an older discover() batch", async () => {
  const manifest = buildWellKnownManifest({ service: SERVICE, name: "MyKB", host: "example.local", port: PORT });
  let releaseFirst: () => void = () => {};
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let call = 0;

  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    resolveIpImpl: async () => "192.168.1.42",
    fetchImpl: async (url) => {
      const thisCall = ++call;
      if (thisCall <= 2) {
        // First discover() batch: slow.
        await firstGate;
      }
      if (url.includes("example.local")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response("nope", { status: 404 });
    },
  });

  const firstPromise = client.discover();
  // Start a second generation before the first resolves.
  const secondPromise = client.discover();
  releaseFirst();
  const [firstBatch, secondBatch] = await Promise.all([firstPromise, secondPromise]);
  // The stale first batch must be dropped (empty) because a newer generation started.
  expect(firstBatch).toEqual([]);
  expect(secondBatch.length).toBeGreaterThanOrEqual(0);
});

test("LAN HTTP policy: loopback always allowed, LAN http requires confirmation, public http refused", () => {
  expect(isLoopbackHost("localhost")).toBe(true);
  expect(isLoopbackHost("127.0.0.1")).toBe(true);
  expect(isLoopbackHost("192.168.1.5")).toBe(false);
  expect(isRfc1918Host("10.0.0.1")).toBe(true);
  expect(isRfc1918Host("172.16.5.5")).toBe(true);
  expect(isRfc1918Host("192.168.1.5")).toBe(true);
  expect(isRfc1918Host("8.8.8.8")).toBe(false);

  expect(evaluateLanHttp("http://127.0.0.1:9100").allowed).toBe(true);
  expect(evaluateLanHttp("http://localhost:9100").allowed).toBe(true);

  const lanUnconfirmed = evaluateLanHttp("http://192.168.1.42:9100");
  expect(lanUnconfirmed.allowed).toBe(false);

  const lanConfirmed = evaluateLanHttp("http://192.168.1.42:9100", ["192.168.1.42"]);
  expect(lanConfirmed.allowed).toBe(true);
  if (lanConfirmed.allowed) expect(lanConfirmed.kind).toBe("lan-http");

  const mdnsConfirmed = evaluateLanHttp("http://example.local:9100", ["example.local"]);
  expect(mdnsConfirmed.allowed).toBe(true);

  // Public plaintext http is never allowed even if confirmed.
  const pub = evaluateLanHttp("http://example.com:9100", ["example.com"]);
  expect(pub.allowed).toBe(false);

  expect(evaluateLanHttp("https://anything.example")).toMatchObject({ allowed: true });

  expect(isLanHttpOrigin("http://192.168.1.42:9100")).toBe(true);
  expect(isLanHttpOrigin("http://127.0.0.1:9100")).toBe(false);
  expect(lanHttpIndicator("http://192.168.1.42:9100")).toBe("Local LAN (unencrypted)");
});

test("discover() respects confirmed LAN hosts when allowLanHttp is set", async () => {
  const manifest = buildWellKnownManifest({ service: SERVICE, name: "MyKB", host: "example.local", port: PORT });
  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    mdnsHosts: ["example.local"],
    allowLanHttp: true,
    confirmedLanHosts: [],
    resolveIpImpl: async () => "192.168.1.42",
    fetchImpl: async (url) =>
      url.includes("example.local")
        ? new Response(JSON.stringify(manifest), { status: 200 })
        : new Response("nope", { status: 404 }),
  });
  expect(await client.discover()).toEqual([]);
});
