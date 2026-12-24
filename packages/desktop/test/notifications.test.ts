import { expect, test } from "bun:test";
import {
  accessRequestNotification,
  BoundedDedupeRing,
  DesktopNotifier,
  scrubSecrets,
  sanitizeNotificationText,
} from "../src/host/notifications.js";

const SCRUB = { tokenPrefix: "ex_" };

test("scrubSecrets removes app tokens, Bearer tokens, URL credentials, and query params", () => {
  expect(scrubSecrets("token ex_AbC123_- leaked", SCRUB)).toBe("token [redacted-token] leaked");
  expect(scrubSecrets("Authorization: Bearer eyJ.abc.def", SCRUB)).toBe("Authorization: [redacted-auth]");
  expect(scrubSecrets("go to https://user:pass@host.example:9100/path", SCRUB)).toBe(
    "go to https://[redacted-url]@host.example:9100/path",
  );
  expect(scrubSecrets("https://host/?token=abc123&x=1", SCRUB)).toBe("https://host/?token=[redacted]&x=1");
});

test("scrubSecrets only scrubs the configured token prefix", () => {
  expect(scrubSecrets("ex_abc and other_abc", SCRUB)).toBe("[redacted-token] and other_abc");
  expect(scrubSecrets("ex_abc", { tokenPrefix: "zz_" })).toBe("ex_abc");
});

test("sanitizeNotificationText normalizes whitespace and truncates with an ellipsis", () => {
  const out = sanitizeNotificationText("  hello   world  ", "fallback", SCRUB, 180);
  expect(out).toBe("hello world");
  const long = "a".repeat(200);
  expect(sanitizeNotificationText(long, "fallback", SCRUB, 20)).toBe(`${"a".repeat(17)}...`);
  expect(sanitizeNotificationText("   ", "fallback", SCRUB)).toBe("fallback");
});

test("DesktopNotifier redacts secrets before delivering", () => {
  const delivered: Array<[string, string, string | undefined]> = [];
  const notifier = new DesktopNotifier({
    appName: "Example",
    tokenPrefix: "ex_",
    deliver: (title, body, subtitle) => delivered.push([title, body, subtitle]),
  });
  const ok = notifier.notify({ title: "Alert ex_SECRET", body: "Bearer abc.def leaked" });
  expect(ok).toBe(true);
  expect(delivered).toHaveLength(1);
  expect(delivered[0]![0]).not.toContain("ex_SECRET");
  expect(delivered[0]![0]).toContain("[redacted-token]");
  expect(delivered[0]![1]).not.toContain("abc.def");
});

test("DesktopNotifier dedupes repeated notifications by id", () => {
  let count = 0;
  const notifier = new DesktopNotifier({ appName: "Example", tokenPrefix: "ex_", deliver: () => count++ });
  expect(notifier.notify({ id: "same", title: "t", body: "b" })).toBe(true);
  expect(notifier.notify({ id: "same", title: "t", body: "b" })).toBe(false);
  expect(notifier.notify({ id: "other", title: "t", body: "b" })).toBe(true);
  expect(count).toBe(2);
});

test("DesktopNotifier applies exponential backoff and resets on success", () => {
  let now = 0;
  const delivered: string[] = [];
  const notifier = new DesktopNotifier({
    appName: "Example",
    tokenPrefix: "ex_",
    initialBackoffMs: 1000,
    maxBackoffMs: 8000,
    now: () => now,
    deliver: (t) => delivered.push(t),
  });

  expect(notifier.notify({ id: "a", title: "a", body: "b" })).toBe(true);

  const d1 = notifier.recordFailure();
  expect(d1.delayMs).toBe(1000);
  expect(notifier.canNotify().allowed).toBe(false);
  expect(notifier.notify({ id: "b", title: "b", body: "b" })).toBe(false);

  now += 1000;
  expect(notifier.canNotify().allowed).toBe(true);
  const d2 = notifier.recordFailure();
  expect(d2.delayMs).toBe(2000);
  const d3 = notifier.recordFailure();
  expect(d3.delayMs).toBe(4000);
  const d4 = notifier.recordFailure();
  expect(d4.delayMs).toBe(8000);
  const d5 = notifier.recordFailure();
  expect(d5.delayMs).toBe(8000); // capped

  notifier.recordSuccess();
  now += 100000;
  expect(notifier.canNotify().allowed).toBe(true);
  expect(notifier.notify({ id: "c", title: "c", body: "b" })).toBe(true);
});

test("BoundedDedupeRing evicts the oldest key past its capacity", () => {
  const ring = new BoundedDedupeRing(3);
  expect(ring.add("a")).toBe(true);
  expect(ring.add("b")).toBe(true);
  expect(ring.add("c")).toBe(true);
  expect(ring.add("a")).toBe(false);
  expect(ring.add("d")).toBe(true); // evicts "a"
  expect(ring.has("a")).toBe(false);
  expect(ring.has("d")).toBe(true);
});

test("a request for access says who wants what, and never the phrase", () => {
  const say = (access: string, more = {}) =>
    accessRequestNotification("Notes", { ...more, id: "req_1", access, project: "shop", project_name: "Shop", holder: "Mira's Mac", phrase: "amber-cedar-41" } as never);
  expect(say("write")).toEqual({ id: "req_1", title: "Shop wants to set up Notes", body: "Open Notes to allow or refuse it." });
  expect(say("read").title).toBe("Shop wants to look at Notes");
  expect(say("read", { same_name: true }).title).toBe("Shop (shop) wants to look at Notes");
  expect(say("owner").title).toBe("Mira's Mac wants to sign in to Notes");
});
