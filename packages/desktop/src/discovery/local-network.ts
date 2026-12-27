import { createSocket } from "node:dgram";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/** What macOS answers in place of sending. */
const REFUSALS = ["EHOSTUNREACH", "EPERM", "EACCES"];

/** Sends an empty question to everybody on the network, where Bonjour listens, and says why that failed, if it did. */
export function sendToEverybody(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    let over = false;
    const end = (error?: Error | null) => {
      if (over) return;
      over = true;
      clearTimeout(tooLong);
      socket.close();
      resolve(error ? ((error as NodeJS.ErrnoException).code ?? "unknown") : undefined);
    };
    const tooLong = setTimeout(end, 1000);
    socket.on("error", end);
    socket.bind(0, () => {
      try {
        socket.send(new Uint8Array(12), 5353, "224.0.0.251", end);
      } catch (error) {
        end(error as Error);
      }
    });
  });
}

type Interfaces = ReturnType<typeof networkInterfaces>;

/** A VPN's, by the names macOS gives them. Local Network isn't about those. */
const TUNNEL_RE = /^(utun|ipsec|ppp|tun|tap|wg)\d/;
/** An address alone, with no network around it: that is a tunnel's too. */
const ALONE_RE = /^(255\.255\.255\.255|ffff(:ffff){7})$/i;

/** This Mac's addresses that have a network of others around them. */
export function addressesWithOthers(all: Interfaces = networkInterfaces()): NetworkInterfaceInfo[] {
  return Object.entries(all).flatMap(([name, list]) => (TUNNEL_RE.test(name) ? [] : (list ?? []).filter((a) => !a.internal && !ALONE_RE.test(a.netmask))));
}

/** On a network with others in it. An address that a Mac gave itself says that it is on none. */
export const onANetwork = (all?: Interfaces) => addressesWithOthers(all).some((a) => a.family === "IPv4" && !a.address.startsWith("169.254."));

/**
 * Whether macOS keeps this app from the local network (System Settings, Privacy & Security, Local Network). There is no
 * way to ask. But a program that was refused, or that nobody has allowed yet, can't send to its network: macOS answers
 * "no route to host", although there is a network. So this sends something and looks at the answer. Whatever else
 * goes wrong is not macOS's doing.
 */
export async function macOSBlocksTheNetwork(o = { platform: process.platform as string, onANetwork: () => onANetwork(), send: sendToEverybody }): Promise<boolean> {
  if (o.platform !== "darwin" || !o.onANetwork()) return false;
  return REFUSALS.includes((await o.send()) ?? "");
}
