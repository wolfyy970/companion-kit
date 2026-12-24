import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONNECTION_PATH, connectionRoute, createConnection, keychainKeys, settingsStore, type OpenView } from "../src/connection/index.js";
import { DESKTOP_SESSION_COOKIE, DesktopProxy, createKeychainStore, updateSettings } from "../src/host/index.js";

/** Real made-up servers on this machine, each with its own key. */
function serve(key: string, says: string, more?: (req: Request) => Response | Promise<Response> | null) {
  const keys: Array<string | null> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      keys.push(req.headers.get("authorization"));
      if (req.headers.get("authorization") !== `Bearer ${key}`) return Response.json({}, { status: 401 });
      return (await more?.(req)) ?? Response.json({ notes: [says] });
    },
  });
  return { keys, address: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

function inFolder<T>(use: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "connection-"));
  return use(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** A made-up Keychain behind the kit's own store. */
function keychain() {
  const items = new Map<string, string>();
  const store = createKeychainStore(
    { appId: "io.test.desktop" },
    {
      spawner: (_, line) => {
        const [, what] = /^(\S+)/.exec(line)!;
        const account = /-a '([^']*)'/.exec(line)![1]!;
        if (what === "add-generic-password") items.set(account, /-w '([^']*)'/.exec(line)![1]!);
        else if (!items.has(account)) return { status: 44, stdout: "", stderr: "could not be found" };
        else if (what === "delete-generic-password") items.delete(account);
        return { status: 0, stdout: what === "find-generic-password" ? `${items.get(account)}\n` : "", stderr: "" };
      },
    },
  );
  return { items, store };
}

const check = async (ask: (path: string) => Promise<unknown>) => Array.isArray(((await ask("/v1/notes")) as { notes?: unknown } | null)?.notes);
const search = async () => ({ servers: [], failed: false });

test("what was open last and its key are kept apart, and no key is written to the settings", () =>
  inFolder(async (dir) => {
    const { items, store } = keychain();
    updateSettings(dir, { theme: "dark" });
    const a = serve("key-a", "a");
    const make = () => createConnection({ defaultPort: 4400, store: settingsStore(dir), keys: keychainKeys(store, (address) => `server-key:${address}`), check, search });
    const first = make();
    await first.start();
    await first.act({ do: "address", address: a.address });
    await first.act({ do: "key", server: a.address, key: "key-a" });
    expect(first.view().at).toBe("in");
    await first.close();
    expect([...items]).toEqual([[`server-key:${a.address}`, "key-a"]]);
    const written = readFileSync(join(dir, "settings.json"), "utf8");
    expect(JSON.parse(written)).toMatchObject({ theme: "dark", connection: { server: { id: a.address, name: "This Mac" } } });
    expect(written).not.toContain("key-a");
    const next = make();
    await next.start();
    expect(next.view().at).toBe("in");
    expect(JSON.stringify(next.view())).not.toContain("key-a");
    await next.close();
    a.stop();
  }));

test("settings that make no sense are not opened", () =>
  inFolder(async (dir) => {
    const store = settingsStore(dir);
    expect(store.load()).toBeUndefined();
    for (const connection of [{ server: { id: "nonsense" } }, { server: 4 }, {}, "x"]) {
      updateSettings(dir, { connection });
      expect(store.load()).toBeNull();
    }
    updateSettings(dir, { connection: { server: { id: "http://studio.local:4400/path?x=1", name: 7 } } });
    expect(store.load()).toEqual({ server: { id: "http://studio.local:4400", name: "7" } });
  }));

async function behindProxy(connection: ReturnType<typeof createConnection>) {
  const proxy = new DesktopProxy({ connection, customRoutes: { routes: { [CONNECTION_PATH]: connectionRoute(connection) } } });
  const origin = proxy.start();
  const unlock = await fetch(proxy.issueUnlockUrl("/"), { redirect: "manual" });
  const cookie = new RegExp(`${DESKTOP_SESSION_COOKIE}=[^;]+`).exec(unlock.headers.get("set-cookie")!)![0];
  const get = (path: string, init: RequestInit = {}) => fetch(`${origin}${path}`, { ...init, headers: { cookie, ...init.headers } });
  return { proxy, origin, get };
}

/** Reads views from one window's stream until one fits. */
async function until(reader: ReadableStreamDefaultReader<Uint8Array>, fits: (view: OpenView) => boolean): Promise<OpenView> {
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("The stream ended");
    text += new TextDecoder().decode(value);
    for (const line of text.split("\n")) {
      if (!line.startsWith("data: ") || !line.endsWith("}")) continue;
      const view = JSON.parse(line.slice(6)) as OpenView;
      if (fits(view)) return view;
    }
  }
}

test("a request through the proxy never carries one server's key to another, while servers are being switched", async () => {
  const a = serve("key-a", "a");
  const b = serve("key-b", "b");
  const { store } = keychain();
  const slow = { ...keychainKeys(store), get: async (id: string) => (await Bun.sleep(2), store.read(id)) };
  await store.set(a.address, "key-a");
  await store.set(b.address, "key-b");
  const connection = createConnection({ defaultPort: 4400, store: { load: () => null, save: () => {} }, keys: slow, check, search });
  await connection.start();
  await connection.act({ do: "address", address: a.address });
  const { proxy, get } = await behindProxy(connection);
  let going = true;
  const asking = Promise.all(
    [1, 2, 3, 4].map(async () => {
      while (going) await get("/v1/notes").then((r) => r.text(), () => "");
    }),
  );
  for (let i = 0; i < 20; i++) await connection.act({ do: "address", address: i % 2 ? a.address : b.address });
  going = false;
  await asking;
  expect(new Set(a.keys)).toEqual(new Set([null, "Bearer key-a"]));
  expect(new Set(b.keys)).toEqual(new Set([null, "Bearer key-b"]));
  expect(a.keys.length + b.keys.length).toBeGreaterThan(80);
  proxy.stop();
  await connection.close();
  a.stop();
  b.stop();
});

test("two windows see the same, and only a page of the app may act", async () => {
  const a = serve("key-a", "a");
  const { store } = keychain();
  const connection = createConnection({ defaultPort: 4400, store: { load: () => null, save: () => {} }, keys: keychainKeys(store), check, search });
  await connection.start();
  const { proxy, origin, get } = await behindProxy(connection);
  expect((await fetch(`${origin}${CONNECTION_PATH}`)).status).toBe(401);
  const windows = await Promise.all([1, 2].map(async () => (await get(CONNECTION_PATH)).body!.getReader()));
  const send = (action: unknown, headers: Record<string, string> = { origin }) => get(CONNECTION_PATH, { method: "POST", headers, body: JSON.stringify(action) }).then((r) => r.status);
  expect(await send({ do: "address", address: a.address }, {})).toBe(405);
  expect(await send("nonsense")).toBe(400);
  expect(await send({ do: "key" })).toBe(204);
  expect(await send({ do: "address", address: a.address })).toBe(204);
  for (const w of windows) expect((await until(w, (v) => v.at === "key" && !v.trying)).server!.id).toBe(a.address);
  await send({ do: "key", server: a.address, key: "key-a" });
  for (const w of windows) expect((await until(w, (v) => v.at === "in")).open!.server.id).toBe(a.address);
  // One window is closed; the other goes on.
  await windows[0]!.cancel();
  await Bun.sleep(20);
  await send({ do: "choose" });
  expect((await until(windows[1]!, (v) => v.at === "choosing")).back).toBe(true);
  proxy.stop();
  await connection.close();
  a.stop();
});

test("what the server packed arrives as it was packed", async () => {
  const text = "a page ".repeat(100);
  const a = serve("key-a", "a", (req) =>
    new URL(req.url).pathname === "/page"
      ? new Response(Bun.gzipSync(Buffer.from(text)), { headers: { "content-type": "text/html", "content-encoding": "gzip" } })
      : null,
  );
  const { store } = keychain();
  await store.set(a.address, "key-a");
  const connection = createConnection({ defaultPort: 4400, store: { load: () => ({ server: { id: a.address, name: "" } }), save: () => {} }, keys: keychainKeys(store), check, search });
  await connection.start();
  const { proxy, get } = await behindProxy(connection);
  const page = await get("/page");
  expect(page.headers.get("content-type")).toBe("text/html");
  expect(await page.text()).toBe(text);
  proxy.stop();
  await connection.close();
  a.stop();
});
