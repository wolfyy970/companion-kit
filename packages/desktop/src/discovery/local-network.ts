import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";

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

/** On a network with others in it. A tunnel such as a VPN's has only its two ends, and nobody to send to. */
const onANetwork = () => Object.values(networkInterfaces()).some((all) => all?.some((a) => a.family === "IPv4" && !a.internal && a.netmask !== "255.255.255.255"));

/**
 * Whether macOS keeps this app from the local network (System Settings, Privacy & Security, Local Network). There is no
 * way to ask. But a program that was refused, or that nobody has allowed yet, can't send to its network: macOS answers
 * "no route to host", although there is a network. So this sends something and looks at the answer. Whatever else
 * goes wrong is not macOS's doing.
 */
export async function macOSBlocksTheNetwork(o = { platform: process.platform as string, onANetwork, send: sendToEverybody }): Promise<boolean> {
  if (o.platform !== "darwin" || !o.onANetwork()) return false;
  return REFUSALS.includes((await o.send()) ?? "");
}
