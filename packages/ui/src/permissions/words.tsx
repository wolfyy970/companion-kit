import type { ReactNode } from "react";
import type { PermissionAction, PermissionView } from "./types.js";

/** What an app says about a permission of its own. The rest of the words are the kit's. */
export interface PermissionWords {
  /** Over the card before the person decided: "Read Messages and Safari". */
  title?: string;
  /** What the app needs it for, in a sentence. */
  why?: string;
  /** What of it the app reads. */
  opens?: string;
  /** What works all the same, in a sentence. */
  without?: string;
}

export interface CardButton {
  label: string;
  action: PermissionAction;
  main?: boolean;
}

/** Everything the card shows in one state. */
export interface CardContent {
  title: string;
  text: ReactNode;
  buttons: CardButton[];
}

export interface About {
  app: string;
  view: PermissionView;
  words?: PermissionWords | undefined;
  /** The server that can't be reached because of it. */
  server?: string | undefined;
}

const list = (labels: string[]) => (labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : (labels[0] ?? ""));
const are = (labels: string[]) => `${list(labels)} ${labels.length > 1 ? "are" : "is"}`;

/** What macOS blocks, in one sentence, where there is no room for the card. */
export const blockedTitle = (app: string) => `macOS blocks ${app}`;
export const turnOnWords = (app: string) => `Turn on Local Network for ${app} in System Settings.`;

const nameOf = ({ app, view }: About) => view.subject ?? app;

export function Working({ children }: { children: ReactNode }) {
  return (
    <p className="ck-permission__working">
      <span className="ck-spinner ck-spinner--sm" aria-hidden="true" />
      {children}
    </p>
  );
}

export function Line({ tone, children }: { tone: "ok" | "warn"; children: ReactNode }) {
  return (
    <p className="ck-permission__line">
      <span className="ck-dot" data-tone={tone} aria-hidden="true" />
      {children}
    </p>
  );
}

function Facts({ facts }: { facts: Array<readonly [name: string, value: string | undefined]> }) {
  const known = facts.filter(([, value]) => value);
  return known.length ? (
    <dl className="ck-permission__facts">
      {known.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  ) : null;
}

/** What to do in System Settings, on this macOS. The names are macOS's own. */
export function Steps(about: About) {
  const { view } = about;
  const name = <strong>{nameOf(about)}</strong>;
  const page = <strong>{view.pageName}</strong>;
  const labels = view.parts?.map((part) => part.label) ?? [];
  return (
    <>
      <ol className="ck-permission__steps">
        {view.id === "local-network" ? (
          <>
            <li>Scroll down and click {page}.</li>
            <li>Turn on {name}.</li>
          </>
        ) : (
          <>
            {view.opens === "privacy" ? <li>Click {page}.</li> : null}
            {view.add === "plus" ? (
              <>
                <li>
                  Click <strong>+</strong> and choose {name}.
                </li>
                <li>{labels.length ? `Allow ${list(labels)}, or everything.` : "Allow it."}</li>
              </>
            ) : (
              <>
                <li>
                  Click <strong>Show in Finder</strong> here, then drag {name} into the list.
                </li>
                <li>Turn it on. macOS asks for your password.</li>
              </>
            )}
          </>
        )}
      </ol>
      {view.id === "local-network" && view.add === "plus" ? <p className="ck-permission__small">Not in the list? Click + and choose {nameOf(about)}.</p> : null}
    </>
  );
}

/** Whether the app is dragged into the list, which is what Finder is for. */
export const isDragged = (view: PermissionView) => view.add === "drag";

/** The button for System Settings, and the one for Finder where that is of use. */
function again(view: PermissionView): CardButton[] {
  return [{ label: "Open System Settings again", action: { do: "open-settings" } }, ...(isDragged(view) ? [{ label: "Show in Finder", action: { do: "show-in-finder" } as const }] : [])];
}

const OPEN: CardButton = { label: "Open System Settings", action: { do: "open-settings" }, main: true };

function network(about: About): CardContent | null {
  const { app, view, words = {}, server } = about;
  const without = words.without ?? `${app} can't reach servers on your network.`;
  switch (view.state) {
    case "before":
      return {
        title: words.title ?? `Open ${app}`,
        text: (
          <>
            <p>{words.why ?? `${app} looks for its server on your network.`} macOS asks you about that once. Choose Allow.</p>
            <Facts facts={[["Without it", without]]} />
          </>
        ),
        buttons: [{ label: "Find my server", action: { do: "ask" }, main: true }],
      };
    case "waiting":
      if (view.waitsFor !== "settings") return { title: "Choose Allow", text: <Working>{`macOS asks whether ${app} may use your network.`}</Working>, buttons: [] };
      return {
        title: `Turn on ${view.pageName}`,
        text: (
          <>
            <p>System Settings is open at Privacy &amp; Security.</p>
            <Steps {...about} />
            <Working>{`${app} ${server ? "connects" : "goes on"} by itself once it's on.`}</Working>
          </>
        ),
        buttons: again(view),
      };
    case "granted":
    case "partly":
      return { title: `${view.pageName} is on`, text: <Line tone="ok">macOS lets {app} use your network.</Line>, buttons: [] };
    case "denied":
      return {
        title: blockedTitle(app),
        text: (
          <>
            <p>{server ? `Your server may be fine. macOS doesn't let ${app} use your network, so it can't reach ${server}.` : `macOS doesn't let ${app} look for servers on your network.`}</p>
            <Facts
              facts={[
                ["To fix it", turnOnWords(app)],
                ["Without it", without],
              ]}
            />
          </>
        ),
        buttons: [OPEN],
      };
    default:
      return null;
  }
}

function fullDisk(about: About): CardContent | null {
  const { app, view, words = {} } = about;
  const parts = view.parts ?? [];
  const on = parts.filter((part) => part.on).map((part) => part.label);
  const off = parts.filter((part) => !part.on).map((part) => part.label);
  const all = parts.length ? parts.map((part) => part.label) : [view.pageName];
  const without = words.without ? <p>{words.without}</p> : null;
  switch (view.state) {
    case "before":
      return {
        title: words.title ?? `Turn on ${view.pageName}`,
        text: (
          <>
            <p>
              {words.why ? `${words.why} macOS keeps that locked` : "macOS keeps some of your files locked"} until you turn on {view.pageName}.
            </p>
            <Facts
              facts={[
                ["What it opens", words.opens],
                ["What macOS allows", view.add === "plus" ? "Every file on this Mac, or only the folders you choose." : "Every file on this Mac."],
                ["Without it", words.without],
              ]}
            />
          </>
        ),
        buttons: [OPEN, { label: "Not now", action: { do: "later" } }],
      };
    case "waiting":
      return {
        title: `Turn on ${view.pageName}`,
        text: (
          <>
            <p>System Settings is open at {view.opens === "page" ? view.pageName : "Privacy & Security"}.</p>
            <Steps {...about} />
            <Working>{app} goes on by itself once it's on.</Working>
          </>
        ),
        buttons: [...again(view), { label: "Not now", action: { do: "later" } }],
      };
    case "granted":
      return {
        title: `${are(all)} on`,
        text: (
          <>
            <Line tone="ok">{parts.length ? `macOS lets ${app} read ${list(all)}.` : `macOS lets ${app} read what it needs.`}</Line>
            <p>You can turn this off at any time in System Settings.</p>
          </>
        ),
        buttons: [{ label: "Done", action: { do: "later" }, main: true }],
      };
    case "partly":
      return {
        title: on.length && off.length ? `${are(on)} on, ${are(off)} off` : `${view.pageName} is on in part`,
        text: (
          <>
            <Line tone="warn">{on.length && off.length ? `macOS lets ${app} read ${list(on)}, but not ${list(off)}.` : `macOS lets ${app} read only some of what it needs.`}</Line>
            {without}
          </>
        ),
        buttons: [
          { ...OPEN, label: off.length ? `Add ${list(off)}` : OPEN.label },
          { label: "Leave it off", action: { do: "later" } },
        ],
      };
    case "denied":
      return {
        title: `${are(all)} off`,
        text: (
          <>
            <Line tone="warn">
              {view.pageName} is off for {nameOf(about)}.
            </Line>
            {without}
            <p className="ck-permission__small">
              {view.needsRestart ? `Did you just turn it on? Then ${app} has to restart.` : "Is it already on in the list? Then it belongs to an older version. Remove it with \u2212, then add it again."}
            </p>
          </>
        ),
        buttons: [...(view.needsRestart ? [{ label: `Restart ${app}`, action: { do: "restart" } as const, main: true }, { ...OPEN, main: false }] : [OPEN]), { label: "Leave it off", action: { do: "later" } }],
      };
    default:
      return null;
  }
}

/** What the card shows, and nothing while it isn't known. */
export const contentOf = (about: About): CardContent | null => (about.view.id === "local-network" ? network(about) : fullDisk(about));
