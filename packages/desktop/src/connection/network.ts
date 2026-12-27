import dns from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { isLocalMdnsName } from "../discovery/lan-http.js";
import { addressesWithOthers, macOSBlocksTheNetwork } from "../discovery/local-network.js";
import { isAtLeast, openSettings, runningApp, settingsPage, showInFinder, thisMac, type Mac, type SettingsPage } from "../permissions/mac.js";

/** What a connection asks macOS about the local network, and has it open. */
export interface LocalNetwork {
  /** Whether this macOS asks the person before an app may use it: since macOS 15. */
  asks: boolean;
  page: Omit<SettingsPage, "addresses">;
  /** On any network at all. */
  online(): boolean;
  /** `macOSBlocksTheNetwork` */
  blocked(): Promise<boolean>;
  /** Whether a host is on the network this Mac is on. What macOS blocks is only that. */
  reaches(host: string): Promise<boolean>;
  /** False when System Settings couldn't be opened. */
  openSettings(): Promise<boolean>;
  showInFinder(): Promise<void>;
}

const asNumber = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The eight numbers of an IPv6 address. */
function groups(ip: string): number[] {
  const [first = [], last = []] = ip.split("%")[0]!.split("::").map((part) => (part ? part.split(":") : []));
  return [...first, ...Array<string>(Math.max(0, 8 - first.length - last.length)).fill("0"), ...last].map((part) => parseInt(part, 16));
}

/**
 * On the same network as one of this Mac's addresses, which a VPN's never is. A server on another network at home, behind
 * the router, doesn't count: whether macOS blocks those isn't known.
 */
export function isOnOneOf(address: string, all?: ReturnType<typeof networkInterfaces>): boolean {
  if (/^fe[89ab]/i.test(address)) return true;
  const four = IPV4_RE.test(address);
  return addressesWithOthers(all).some((a) => {
    if ((a.family === "IPv4") !== four) return false;
    if (!four) {
      const [one, other, mask] = [groups(address), groups(a.address), groups(a.netmask)];
      return mask.every((bits, i) => (one[i]! & bits) === (other[i]! & bits));
    }
    const size = 2 ** 32 - asNumber(a.netmask);
    return Math.floor(asNumber(address) / size) === Math.floor(asNumber(a.address) / size);
  });
}

async function reaches(host: string): Promise<boolean> {
  // Such a name is asked of the network itself, so a block keeps it from being known at all.
  if (isLocalMdnsName(host)) return true;
  const plain = host.replace(/^\[|\]$/g, "");
  if (IPV4_RE.test(plain) || plain.includes(":")) return isOnOneOf(plain);
  return (await dns.lookup(host, { all: true })).some(({ address }) => isOnOneOf(address));
}

/** Without a network a Mac still has addresses that it gave itself. */
const online = () => Object.values(networkInterfaces()).some((list) => list?.some((a) => !a.internal && !/^(169\.254\.|fe[89ab])/i.test(a.address)));

export function thisLocalNetwork(mac: Mac = thisMac): LocalNetwork {
  const { addresses: _, ...page } = settingsPage("local-network", mac);
  return {
    asks: mac.version !== null && isAtLeast(mac, 15),
    page,
    online: mac.version === null ? () => true : online,
    blocked: () => macOSBlocksTheNetwork(),
    reaches,
    openSettings: () => openSettings("local-network", mac),
    showInFinder: async () => {
      const app = runningApp();
      if (app) await showInFinder(app, mac);
    },
  };
}
