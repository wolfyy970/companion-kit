import { describe, expect, it } from "bun:test";
import { macOSBlocksTheNetwork } from "../src/discovery/index.js";

describe("whether macOS lets the app use the local network", () => {
  const blocked = (error: string | undefined, o = {}) => macOSBlocksTheNetwork({ platform: "darwin", onANetwork: () => true, send: async () => error, ...o });

  it("takes only macOS's own refusal for one", async () => {
    for (const code of ["EHOSTUNREACH", "EPERM", "EACCES"]) expect(await blocked(code)).toBe(true);
    for (const code of [undefined, "ENOBUFS", "ENETUNREACH", "unknown"]) expect(await blocked(code)).toBe(false);
    expect(await blocked("EHOSTUNREACH", { onANetwork: () => false })).toBe(false);
    expect(await blocked("EHOSTUNREACH", { platform: "linux" })).toBe(false);
  });

  it("comes back with an answer when it really sends", async () => {
    const { send: _, ...real } = { platform: "darwin", onANetwork: () => true, send: null };
    expect(typeof (await macOSBlocksTheNetwork({ ...real, send: (await import("../src/discovery/local-network.js")).sendToEverybody }))).toBe("boolean");
  });
});
