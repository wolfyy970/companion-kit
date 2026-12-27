import { describe, expect, it } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { macOSBlocksTheNetwork } from "../src/discovery/index.js";
import { onANetwork } from "../src/discovery/local-network.js";

describe("whether macOS lets the app use the local network", () => {
  const blocked = (error: string | undefined, o = {}) => macOSBlocksTheNetwork({ platform: "darwin", onANetwork: () => true, send: async () => error, ...o });

  it("takes only macOS's own refusal for one", async () => {
    for (const code of ["EHOSTUNREACH", "EPERM", "EACCES"]) expect(await blocked(code)).toBe(true);
    for (const code of [undefined, "ENOBUFS", "ENETUNREACH", "unknown"]) expect(await blocked(code)).toBe(false);
    expect(await blocked("EHOSTUNREACH", { onANetwork: () => false })).toBe(false);
    expect(await blocked("EHOSTUNREACH", { platform: "linux" })).toBe(false);
  });

  it("M5: isn't on a network with only an address the Mac gave itself, or a VPN's", () => {
    const own = (address: string, netmask: string) => [{ address, netmask, family: "IPv4", internal: false, mac: "", cidr: null } as NetworkInterfaceInfo];
    expect(onANetwork({ en0: own("192.168.1.7", "255.255.255.0") })).toBe(true);
    expect(onANetwork({ en0: own("169.254.10.2", "255.255.0.0"), utun3: own("10.8.0.2", "255.255.255.0"), utun4: own("100.100.4.2", "255.255.255.255") })).toBe(false);
  });

  it("comes back with an answer when it really sends", async () => {
    const { send: _, ...real } = { platform: "darwin", onANetwork: () => true, send: null };
    expect(typeof (await macOSBlocksTheNetwork({ ...real, send: (await import("../src/discovery/local-network.js")).sendToEverybody }))).toBe("boolean");
  });
});
