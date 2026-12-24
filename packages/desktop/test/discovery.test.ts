import { expect, test } from "bun:test";
import {
  createLanDiscovery,
  formatLocation,
  isLanHttpOrigin,
  isLoopbackHost,
  isNear,
  isRfc1918Host,
  normalizeServerInput,
  switchOffer,
  type DiscoveredServer,
  type DiscoveryConfig,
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

/** Made-up servers: where each can be reached, the number the network gives that name, and what it says. */
function network(servers: Record<string, { ip?: string; says?: object }>, more: Partial<DiscoveryConfig> = {}) {
  return createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    fetchImpl: async (url) => {
      const says = servers[new URL(url).origin]?.says;
      if (!says) throw new Error("Unable to connect");
      return Response.json({ service: SERVICE, version: 1, name: "MyKB", ...says });
    },
    resolveIpImpl: async (host) => Object.entries(servers).find(([at]) => new URL(at).hostname === host)?.[1].ip ?? null,
    ownAddressesImpl: () => ["192.168.1.7"],
    bonjourImpl: async () => ({ urls: [], failed: false }),
    ...more,
  });
}

test("one server under several names and numbers is found once, by its best address", async () => {
  const same = { ip: "192.168.1.42", says: { machine: "studio" } };
  const found = await network(
    { "http://studio.local:9100": same, "http://studio.lan:9100": same, "http://192.168.1.42:9100": same },
    { bonjourImpl: async () => ({ urls: ["http://studio.local:9100"], failed: false }) },
  ).search(["http://192.168.1.42:9100", "http://studio.lan:9100"]);
  expect(found.failed).toBe(false);
  expect(found.servers).toHaveLength(1);
  expect(found.servers[0]).toMatchObject({ id: "http://studio.local:9100", name: "studio" });
  expect([...found.servers[0]!.origins].sort()).toEqual(["http://192.168.1.42:9100", "http://studio.lan:9100", "http://studio.local:9100"]);
});

test("this Mac's own server is found once, whichever of its names answers", async () => {
  const { servers } = await network({
    "http://localhost:9100": { ip: "127.0.0.1", says: {} },
    "http://desk.local:9100": { ip: "192.168.1.7", says: {} },
  }).search(["http://desk.local:9100"]);
  expect(servers.map((s) => s.id)).toEqual(["http://desk.local:9100"]);
});

test("two servers with the same name stay two, whatever they say about where they are", async () => {
  const { servers } = await network({
    "http://studio.local:9100": { ip: "192.168.1.42", says: { machine: "studio" } },
    // It says it is the other one, and shows up as what it is.
    "http://192.168.1.66:9100": { ip: "192.168.1.66", says: { machine: "studio", host: "studio.local", port: 9100 } },
  }).search(["http://192.168.1.66:9100"]);
  expect(servers.map((s) => [s.id, s.name]).sort()).toEqual([
    ["http://192.168.1.66:9100", "studio"],
    ["http://studio.local:9100", "studio"],
  ]);
  const lonely = await network({ "http://192.168.1.66:9100": { ip: "192.168.1.66", says: { host: "studio.local" } } }).probe("http://192.168.1.66:9100");
  expect(lonely).toMatchObject({ url: "http://192.168.1.66:9100", host: "192.168.1.66", ip: "192.168.1.66", displayLocation: "192.168.1.66:9100" });
});

test("a server that is found by its number is also looked for by the name it gives", async () => {
  const same = { ip: "192.168.1.42", says: { host: "studio.local" } };
  const { servers } = await network({ "http://192.168.1.42:9100": same, "http://studio.local:9100": same }).search(["http://192.168.1.42:9100"]);
  expect(servers).toEqual([{ id: "http://studio.local:9100", name: "MyKB", origins: ["http://studio.local:9100", "http://192.168.1.42:9100"] }]);
});

test("a search that couldn't be made is not one that found nothing", async () => {
  expect(await network({}).search()).toEqual({ servers: [], failed: false });
  expect(await network({}, { ownAddressesImpl: () => [] }).search()).toEqual({ servers: [], failed: true });
  const deaf = network({ "http://localhost:9100": { says: {} } }, { bonjourImpl: async () => ({ urls: [], failed: true }) });
  expect(await deaf.search()).toMatchObject({ servers: [{ id: "http://localhost:9100" }], failed: true });
});

test("a server that is found is heard of before the search is over", async () => {
  const heard: string[][] = [];
  let over = () => {};
  const slow = new Promise<void>((r) => (over = r));
  const searching = network(
    { "http://localhost:9100": { says: {} } },
    { bonjourImpl: () => slow.then(() => ({ urls: [], failed: false })) },
  ).search([], (servers) => heard.push(servers.map((s) => s.id)));
  await new Promise((r) => setTimeout(r, 10));
  expect(heard).toEqual([["http://localhost:9100"]]);
  over();
  await searching;
});

test("a server that answers with an ETag is found every time", async () => {
  const client = createLanDiscovery({
    service: SERVICE,
    defaultPort: PORT,
    resolveIpImpl: async () => "192.168.1.42",
    fetchImpl: async (_, init) =>
      new Headers(init?.headers).has("if-none-match")
        ? new Response(null, { status: 304 })
        : Response.json({ service: SERVICE, name: "MyKB" }, { headers: { etag: '"1"' } }),
  });
  expect(await client.probe("http://example.local:9100")).not.toBeNull();
  expect(await client.probe("http://example.local:9100")).not.toBeNull();
});

test("two searches at once both find what is there", async () => {
  const client = network({ "http://localhost:9100": { says: {} } });
  const both = await Promise.all([client.discover(), client.discover()]);
  expect(both.map((list) => list.length)).toEqual([1, 1]);
});

test("plain http is for this computer and the networks around it", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]", "studio", "studio.local", "basil.lan", "192.168.1.5", "10.0.0.1", "172.16.5.5", "100.64.0.1", "169.254.1.1", "me.tail1.ts.net", "[fd12::1]", "[fe80::1]"]) {
    expect([host, isNear(host)]).toEqual([host, true]);
  }
  for (const host of ["example.com", "8.8.8.8", "100.128.0.1", "172.32.0.1", "[2606:4700::1]", "local.example.com", "notlocal.net"]) {
    expect([host, isNear(host)]).toEqual([host, false]);
  }
  expect(isLoopbackHost("192.168.1.5")).toBe(false);
  expect(isRfc1918Host("8.8.8.8")).toBe(false);
  expect(isLanHttpOrigin("http://192.168.1.42:9100")).toBe(true);
  expect(isLanHttpOrigin("http://127.0.0.1:9100")).toBe(false);
});
