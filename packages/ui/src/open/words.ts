import { clock, dayLabel, parseWhen } from "../conversation/words.js";
import type { OpenView, Problem, ServerView } from "./types.js";

/** Every word of the first screen, the same in every app. */

/** Why a server that was pressed, or an address that was typed, didn't open. */
export function problemWords(problem: Problem, app: string, server: ServerView | null, said?: string): string {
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
      return "This access key doesn't work. Check it and try again.";
    case "too-little":
      return "This access key works, but doesn't allow enough. Use one with more access.";
    case "taken-back":
      return `The access key for ${name} no longer works. Paste a new one.`;
    case "keychain":
      return `The Keychain didn't give the access key for ${name}. Unlock it, then try again.`;
    case "not-kept":
      return "This access key works, but the Keychain didn't take it. Unlock it, then try again.";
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

/** "today at 9:41 AM", "yesterday at 7:22 PM", "on Mon, Dec 21 at 7:22 PM". Empty without a time. */
export function whenWords(iso: string | undefined, now: number): string {
  const ms = parseWhen(iso ?? "");
  if (!Number.isFinite(ms)) return "";
  const day = dayLabel(ms, now);
  return `${/day$/.test(day) ? day.toLowerCase() : `on ${day}`} at ${clock(ms)}`;
}

/** What is said in place of an app whose server doesn't open. */
export function awayWords(view: OpenView, app: string, now: number): { title: string; text: string } {
  const name = view.server?.name ?? app;
  const place = `${app} on ${view.server?.address ?? "your network"}`;
  switch (view.problem) {
    case "way":
      return { title: `Couldn't open ${app}`, text: problemWords("way", app, view.server, view.said) };
    case "keychain":
      return { title: `Couldn't open ${name}`, text: problemWords("keychain", app, view.server) };
    case "trouble":
      return { title: `${name} has a problem`, text: `${place} answers that something is wrong. It opens by itself when it works again.` };
    case "not-it":
      return { title: `Can't reach ${name}`, text: `Something else answers at ${view.server?.address}. ${app} opens by itself when it's back.` };
    default: {
      const when = whenWords(view.answeredAt, now);
      return { title: `Can't reach ${name}`, text: `${place} ${when ? `last answered ${when}` : "doesn't answer"}. It opens by itself when it's back.` };
    }
  }
}
