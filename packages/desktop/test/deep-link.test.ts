import { expect, test } from "bun:test";
import {
  buildLoginAgentPlist,
  extractConnectUrl,
  isNewerVersion,
  parseDeepLink,
  normalizeReleaseFeed,
  routeDeepLink,
} from "../src/host/index.js";

test("parseDeepLink accepts known actions and rejects foreign schemes", () => {
  const link = parseDeepLink("acme://connect?url=http%3A%2F%2Fexample.local%3A9100", "acme");
  expect(link).not.toBeNull();
  expect(link!.action).toBe("connect");
  expect(link!.params.url).toBe("http://example.local:9100");
  expect(extractConnectUrl(link!)).toBe("http://example.local:9100");

  expect(parseDeepLink("other://connect?url=x", "acme")).toBeNull();
  expect(parseDeepLink("acme://bogus?x=1", "acme")).toBeNull();
  expect(parseDeepLink("acme://focus", "acme")).toMatchObject({ action: "focus" });
});

test("routeDeepLink focuses the window and routes connect links", async () => {
  const connected: string[] = [];
  let focused = 0;
  const handled = await routeDeepLink("acme://connect?url=http%3A%2F%2Fexample.local%3A9100", {
    urlScheme: "acme",
    focusWindow: () => focused++,
    connectServer: (url) => {
      connected.push(url);
    },
  });
  expect(handled).toBe(true);
  expect(focused).toBe(1);
  expect(connected).toEqual(["http://example.local:9100"]);
});

test("routeDeepLink returns false for unknown or unhandled links", async () => {
  expect(await routeDeepLink("acme://connect", { urlScheme: "acme" })).toBe(false);
  expect(await routeDeepLink("nope://connect", { urlScheme: "acme" })).toBe(false);
});

test("buildLoginAgentPlist embeds the bundle id and open -g -b", () => {
  const plist = buildLoginAgentPlist("io.acme.desktop");
  expect(plist).toContain("<string>io.acme.desktop.login</string>");
  expect(plist).toContain("<string>/usr/bin/open</string>");
  expect(plist).toContain("<string>-b</string>");
  expect(plist).toContain("<string>io.acme.desktop</string>");
  expect(plist).toContain("<key>RunAtLoad</key>");
});

test("isNewerVersion compares semver tuples and normalizeReleaseFeed reads GitHub shape", () => {
  expect(isNewerVersion("1.2.0", "1.1.9")).toBe(true);
  expect(isNewerVersion("1.1.9", "1.2.0")).toBe(false);
  expect(isNewerVersion("1.2.0", "1.2.0")).toBe(false);
  expect(isNewerVersion("not-a-version", "1.0.0")).toBe(false);

  const gh = normalizeReleaseFeed({ tag_name: "v2.0.0", html_url: "https://example.com/r", body: "notes" });
  expect(gh).toEqual({ version: "2.0.0", url: "https://example.com/r", notes: "notes" });
  expect(normalizeReleaseFeed({ version: "1.0.1" })).toMatchObject({ version: "1.0.1" });
});
