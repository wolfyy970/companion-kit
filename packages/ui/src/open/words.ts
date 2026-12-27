import type { OpenView, Problem, ServerView } from "./types.js";

export const DEFAULT_SECRET_LABEL = "Access key";

/** Why a server that was pressed, or an address that was typed, didn't open. */
export function problemWords(problem: Problem, app: string, server: ServerView | null, secretLabel: string, said?: string): string {
  const secret = secretLabel.toLowerCase();
  const name = server?.name ?? "it";
  switch (problem) {
    case "address":
      return "That isn't an address. Try one like http://name.local.";
    case "plain-http":
      return "Use https:// for an address outside your network.";
    case "no-answer":
      return "It doesn't answer. Check that it's on, then try again.";
    case "not-it":
      return `There's no ${app} at this address.`;
    case "trouble":
      return `${app} has a problem there. Try again in a minute.`;
    case "wrong-key":
      return `This ${secret} doesn't work. Check it and try again.`;
    case "too-little":
      return `This ${secret} works, but doesn't allow enough. Use one with more access.`;
    case "taken-back":
      return `The ${secret} for ${name} no longer works. Paste a new one.`;
    case "keychain":
      return `The Keychain didn't give the ${secret} for ${name}. Unlock it, then try again.`;
    case "not-kept":
      return `This ${secret} works, but the Keychain didn't take it. Unlock it, then try again.`;
    case "way":
      return said || `${app} couldn't open this.`;
  }
}

/** Why the address that was used until now isn't opened. */
export function unusedWords(problem: Problem, app: string): string {
  const until = `${app} used this address until now.`;
  if (problem === "plain-http") return `${until} It has to start with https:// outside your network.`;
  return `${until} It can't be used as it is. Check it, then connect.`;
}

/**
 * Why nothing on the network can be found, and where that is put right. An address still works: such a request goes by
 * way of a program of macOS's own.
 */
export function blockedWords(app: string): string {
  return `macOS doesn't let ${app} look on your network. Allow it in System Settings, Privacy & Security, Local Network. An address you enter works all the same.`;
}

/** What is said in place of an app whose server doesn't open. */
export function awayWords(view: OpenView, app: string, secretLabel: string): { title: string; text: string } {
  const name = view.server?.name ?? app;
  const place = `${app} on ${view.server?.address ?? "your network"}`;
  switch (view.problem) {
    case "way":
      return { title: `Couldn't open ${app}`, text: problemWords("way", app, view.server, secretLabel, view.said) };
    case "keychain":
      return { title: `Couldn't open ${name}`, text: problemWords("keychain", app, view.server, secretLabel) };
    case "trouble":
      return { title: `${name} has a problem`, text: `${place} answers that something is wrong. It opens by itself when it works again.` };
    case "not-it":
      return { title: `Can't reach ${name}`, text: `Something else answers at ${view.server?.address}. ${app} opens by itself when it's back.` };
    default:
      return { title: `Can't reach ${name}`, text: `${place} doesn't answer. It opens by itself when it's back.` };
  }
}
