/**
 * Opening an app: finding its server, the key for it, and coming back to it. It draws what `createConnection` in
 * @companion/desktop says and sends back what the person does. An app hands over its name, its mark and that state.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { Button } from "../primitives/Button.js";
import { Input } from "../primitives/Input.js";
import { OutOfSight } from "../primitives/out-of-sight.js";
import { PermissionBody, PermissionInset } from "../permissions/PermissionCard.js";
import type { PermissionAction, PermissionView } from "../permissions/types.js";
import { Line, contentOf } from "../permissions/words.js";
import { When } from "../time.js";
import type { FoundServer, OpenAction, OpenView, WayView } from "./types.js";
import { DEFAULT_SECRET_LABEL, awayWords, blockedWords, problemWords, unusedWords } from "./words.js";

/** What an app gives to the first screen and to `shellConnection` alike. */
export interface Opening {
  /** What people call the app. */
  app: string;
  /** What the app asks for, such as "Password". Defaults to "Access key". */
  secretLabel?: string;
  /** The state as it was last heard. Null until then. */
  view: OpenView | null;
  onAction: (action: OpenAction) => void;
}

export interface FirstScreenProps extends Opening {
  mark: ReactNode;
  /** Where a person gets the secret, when it isn't in the app on another device. */
  keyHint?: string;
  /**
   * The app itself, in its `AppShell`. It stays while its server is away, and the shell says so. It is out of sight
   * while another is chosen, and gone once its key was refused. Without it, as in a page that only opens an app whose
   * screens come from its server, this screen is there until the server is open.
   */
  children?: ReactNode;
}

export function FirstScreen({ children, ...props }: FirstScreenProps) {
  const { view } = props;
  useLook(props);
  const open = children === undefined ? null : view?.open;
  const shown = open && (view?.at === "in" || view?.at === "away");
  return (
    <>
      {open ? (
        // A server that is opened anew gets a new app: nothing of the one before is left in it.
        <div key={open.turn} hidden={!shown}>
          <OutOfSight.Provider value={!shown}>{children}</OutOfSight.Provider>
        </div>
      ) : null}
      {!shown && view?.at !== "in" ? <Screen {...props} /> : null}
    </>
  );
}

/** Back in the window, macOS may have been told something else: then it is looked at again, and at no other time. */
function useLook({ view, onAction }: Pick<FirstScreenProps, "view" | "onAction">) {
  const state = view?.permission?.state;
  const matters = state === "denied" || state === "waiting";
  const act = useRef(onAction);
  useEffect(() => void (act.current = onAction));
  useEffect(() => {
    if (!matters) return;
    const look = () => act.current({ do: "look" });
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [matters]);
}

/** What the person does about Local Network, as the connection knows it. */
function send(onAction: (action: OpenAction) => void) {
  return (action: PermissionAction) => {
    if (action.do === "ask") onAction({ do: "find" });
    else if (action.do === "open-settings" || action.do === "show-in-finder") onAction(action);
  };
}

const LOCAL_NETWORK: PermissionView = { id: "local-network", state: "denied", opens: "privacy", pageName: "Local Network", add: "asks", needsRestart: false };

/**
 * A button that works can't have the focus. Once it is done, and nobody has gone elsewhere meanwhile, whoever pressed
 * it is back on it.
 */
function useFocusBack(trying: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const was = useRef(trying);
  useEffect(() => {
    if (was.current && !trying && (!document.activeElement || document.activeElement === document.body)) button.current?.focus();
    was.current = trying;
  }, [trying]);
  return button;
}

/** Over a server that is away. On the way through System Settings it says what to do there. */
function titleOf(view: OpenView, app: string, secretLabel: string): string {
  const card = view.problem === "blocked" && view.permission ? contentOf({ app, view: view.permission }) : null;
  return card?.title ?? awayWords(view, app, secretLabel).title;
}

type Part = { app: string; secretLabel: string; view: OpenView; onAction: (action: OpenAction) => void };

function Screen({ app, mark, view: heard, onAction, keyHint, secretLabel = DEFAULT_SECRET_LABEL }: FirstScreenProps) {
  const asking = useQuestion(heard);
  // Under macOS's question nothing has been refused yet: it is still opening, or still looking.
  const view: OpenView | null = !heard || !asking ? heard : { ...heard, permission: undefined, ...(heard.at === "away" ? { at: "opening", problem: null } : { search: "looking" }) };
  const title = !view ? `Open ${app}` : view.at === "away" ? titleOf(view, app, secretLabel) : (view.question?.title ?? `Open ${app}`);
  const heading = useRef<HTMLHeadingElement>(null);
  const place = `${view?.at} ${view?.at === "key" ? view.server?.id : ""}`;
  const before = useRef(view?.open ? null : place); // With something open it came in place of the app.
  useEffect(() => {
    // What had the focus is gone or out of sight: whoever uses the keyboard or a screen reader goes on from the new heading.
    const on = document.activeElement;
    if (before.current !== place && (!on || on === document.body || on.closest("[hidden]"))) heading.current?.focus();
    before.current = place;
  }, [place]);
  const part = view && { app, view, onAction, secretLabel };
  return (
    <div className="ck-first ck-root" data-at={view?.at ?? "opening"}>
      <div className="ck-first__drag electrobun-webkit-app-region-drag" />
      <main className="ck-first__card" aria-labelledby="ck-first-title">
        <header className="ck-first__head">
          <span className="ck-first__mark" aria-hidden="true">
            {mark}
          </span>
          <h1 id="ck-first-title" ref={heading} tabIndex={-1}>
            {title}
          </h1>
          {view?.at === "choosing" && view.back ? (
            <button type="button" className="ck-first__link" onClick={() => onAction({ do: "back" })}>
              Back
            </button>
          ) : null}
        </header>
        {!part || part.view.at === "opening" ? (
          <Opening view={view} onAction={onAction} />
        ) : part.view.at === "choosing" ? (
          <Choosing {...part} />
        ) : part.view.at === "key" ? (
          <AskKey key={part.view.server?.id} {...part} hint={keyHint} />
        ) : part.view.at === "asking" ? (
          <Asking key={part.view.question?.id ?? "wait"} {...part} />
        ) : (
          <Away {...part} />
        )}
      </main>
    </div>
  );
}

function Working({ children }: { children: ReactNode }) {
  return (
    <p className="ck-first__working">
      <span className="ck-spinner" aria-hidden="true" />
      {children}
    </p>
  );
}

function Opening({ view, onAction }: { view: OpenView | null; onAction: Part["onAction"] }) {
  return (
    <section>
      <Working>{view?.said ?? (view?.server ? `Opening ${view.server.name}…` : "Opening…")}</Working>
      {view?.server ? (
        <div className="ck-first__buttons">
          <Button onClick={() => onAction({ do: "choose" })}>Choose another</Button>
        </div>
      ) : null}
    </section>
  );
}

function Away({ app, view, onAction, secretLabel }: Part) {
  const again = useFocusBack(view.trying);
  const blocked = view.problem === "blocked" ? contentOf({ app, view: view.permission ?? LOCAL_NETWORK, server: view.server?.name }) : null;
  if (blocked) {
    return (
      <section>
        <PermissionBody content={blocked} onAction={send(onAction)} more={<Button onClick={() => onAction({ do: "choose" })}>Choose another</Button>} />
      </section>
    );
  }
  return (
    <section>
      <p className="ck-first__text">
        {awayWords(view, app, secretLabel).text}
        {view.problem === "no-answer" && view.answeredAt ? (
          <>
            {" "}
            It last answered <When iso={view.answeredAt} />.
          </>
        ) : null}
      </p>
      <div className="ck-first__buttons">
        <Button ref={again} variant="primary" pending={view.trying} onClick={() => onAction({ do: "again" })}>
          Try again
        </Button>
        <Button onClick={() => onAction({ do: "choose" })}>Choose another</Button>
      </div>
      {view.trying && view.said ? <Working>{view.said}</Working> : null}
    </section>
  );
}

/** A server's name and address, with what can be done about it at the end. */
function ServerCard({ server, quiet, children }: { server: { name: string; address: string }; quiet?: boolean | undefined; children: ReactNode }) {
  return (
    <div className="ck-first__server" data-quiet={quiet || undefined}>
      <span className="ck-first__names">
        <strong>{server.name}</strong>
        <span>
          <span className="ck-mono">{server.address}</span>
          {quiet ? ", not answering now" : ""}
        </span>
      </span>
      {children}
    </div>
  );
}

function Problem({ children, id, past }: { children: ReactNode; id?: string; past?: boolean }) {
  return (
    <p className="ck-first__problem" role="alert" id={id} data-past={past || undefined}>
      {children}
    </p>
  );
}

/** What the list and what is under it look like. It is held still while the pointer or the focus is under the list. */
interface Shown {
  found: FoundServer[];
  search: OpenView["search"];
  permission?: PermissionView | undefined;
}

/** Stands for the address field where a server or a way in has its id. */
const ADDRESS = "address";

const isBlocked = (view: OpenView) => (view.at === "choosing" ? view.search === "blocked" : view.at === "away" && view.problem === "blocked");

/**
 * Whether macOS's question may still be open over a view that says it was refused: a long one has the window's focus. On
 * return wait for a fresh view, not the refusal underneath it.
 */
function useQuestion(view: OpenView | null): boolean {
  const [waiting, setWaiting] = useState<"away" | OpenView | null>(null);
  useEffect(() => {
    if (!view) return;
    const away = () => {
      if (view.at === "opening" || (view.at === "choosing" && view.search === "looking")) setWaiting("away");
    };
    const back = () => setWaiting((was) => (was === "away" && isBlocked(view) ? view : null));
    window.addEventListener("blur", away);
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("blur", away);
      window.removeEventListener("focus", back);
    };
  }, [view]);
  return view !== null && isBlocked(view) && (waiting === "away" || waiting === view);
}

function Choosing({ app, view, onAction, secretLabel }: Part) {
  const [held, setHeld] = useState(false);
  const [shown, setShown] = useState<Shown>(view);
  const [typing, setTyping] = useState(false);
  const [address, setAddress] = useState(view.unused ?? "");
  const field = useRef<HTMLInputElement>(null);
  const worked = useFocusBack(view.trying);

  // What is known stays up to date. What would move something waits until nobody is on it.
  const status = view.search;
  if (!held && (shown.found !== view.found || shown.search !== status || shown.permission !== view.permission)) setShown({ found: view.found, search: status, permission: view.permission });
  const found = held ? shown.found.map((s) => view.found.find((f) => f.id === s.id) ?? s) : view.found;
  const more = view.found.length - found.length;
  const search = held ? shown.search : status;
  const past = search === "blocked" && status !== "blocked";
  const permission = held ? shown.permission : view.permission;
  const before = search === "before" ? contentOf({ app, view: permission ?? { ...LOCAL_NETWORK, state: "before" } }) : null;

  const pressed = view.server?.id;
  const listed = found.some((s) => s.id === pressed) || view.ways.some((w) => w.id === pressed);
  const typed = !listed && (pressed !== undefined || view.problem !== null);
  const nobody = search !== "looking" && search !== "before" && found.length === 0;
  const open = typing || typed || nobody;
  if (open && !typing) setTyping(true); // Once it is there it stays: somebody may be on their way to it.

  const connect = (event: FormEvent) => {
    event.preventDefault();
    onAction({ do: "address", address });
  };
  // What was said about one stays until it is tried again, and its room until there is something new to say: a line that
  // went would move the buttons under it.
  const [said, setSaid] = useState<Record<string, string>>({});
  const about = typed ? ADDRESS : pressed;
  const words = !view.problem || view.trying ? null : view.unused !== undefined ? unusedWords(view.problem, app) : problemWords(view.problem, app, view.server, secretLabel, view.said);
  if (words && about && said[about] !== words) setSaid({ ...said, [about]: words });
  const problem = (id: string, name?: string) =>
    said[id] ? (
      <Problem id={name} past={view.trying && about === id}>
        {said[id]}
      </Problem>
    ) : null;
  const busy = (id: string) => view.trying && pressed === id;
  const wait = (e: { currentTarget: HTMLElement; relatedTarget: EventTarget | null }) => setHeld(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget));

  return (
    <>
      {view.saved?.length ? <Saved view={view} onAction={onAction} pressed={pressed} busy={busy} problem={problem} worked={worked} /> : null}
      {before ? (
        <section>
          <PermissionBody content={before} onAction={send(onAction)} />
        </section>
      ) : (
        <section aria-labelledby="ck-first-network">
          <div className="ck-first__line">
            <h2 id="ck-first-network">On your network</h2>
            {more > 0 ? (
              <button type="button" className="ck-first__link" onClick={() => setHeld(false)}>
                Show {more} more
              </button>
            ) : null}
          </div>
          {permission?.state === "granted" ? <Line tone="ok">{permission.pageName} is on.</Line> : null}
          {found.length ? (
            <ul className="ck-first__list">
              {found.map((server) => (
                <li key={server.id}>
                  <ServerCard server={server} quiet={server.quiet}>
                    <Button
                      ref={pressed === server.id ? worked : undefined}
                      variant={found.length === 1 ? "primary" : "secondary"}
                      pending={busy(server.id)}
                      aria-label={`Connect to ${server.name}, ${server.address}`}
                      onClick={() => onAction({ do: "connect", server: server.id })}
                    >
                      Connect
                    </Button>
                  </ServerCard>
                  {problem(server.id)}
                </li>
              ))}
            </ul>
          ) : search === "looking" ? (
            <Working>Looking…</Working>
          ) : search === "blocked" ? null : (
            <p className="ck-first__text">{search === "failed" ? "Couldn't look on your network. Trying again." : `No ${app} found yet. Still looking.`}</p>
          )}
          {search === "blocked" ? (
            <div className={past ? "ck-permission__past" : undefined}>
              <PermissionInset app={app} view={permission ?? LOCAL_NETWORK} onAction={send(onAction)} />
            </div>
          ) : null}
        </section>
      )}
      <div className="ck-first__below" onPointerEnter={() => setHeld(true)} onPointerLeave={(e) => setHeld(e.currentTarget.contains(document.activeElement))} onFocus={() => setHeld(true)} onBlur={wait}>
        {open ? (
          <form className="ck-first__form" onSubmit={connect}>
            <label htmlFor="ck-first-address">Enter an address</label>
            <div className="ck-first__entry">
              <Input
                id="ck-first-address"
                ref={field}
                placeholder="http://name.local"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={address}
                invalid={typed && words !== null}
                aria-describedby={said[ADDRESS] ? "ck-first-address-problem" : undefined}
                onChange={(e) => setAddress(e.target.value)}
              />
              <Button ref={typed ? worked : undefined} type="submit" pending={typed && view.trying}>
                Connect
              </Button>
            </div>
            {problem(ADDRESS, "ck-first-address-problem")}
          </form>
        ) : (
          <button
            type="button"
            className="ck-first__link"
            onClick={() => {
              setTyping(true);
              requestAnimationFrame(() => field.current?.focus());
            }}
          >
            Enter an address
          </button>
        )}
        {view.ways.map((way) => (
          <WayIn key={way.id} button={pressed === way.id ? worked : undefined} way={way} busy={busy(way.id)} said={busy(way.id) ? view.said : undefined} problem={problem(way.id)} onAction={onAction} />
        ))}
      </div>
      <Heard app={app} shown={{ found, search: past ? status : search }} more={more} />
    </>
  );
}

/** The connections that worked before, most recent first: one press opens one again. */
function Saved({ view, onAction, pressed, busy, problem, worked }: { view: OpenView; onAction: Part["onAction"]; pressed?: string; busy: (id: string) => boolean; problem: (id: string, name?: string) => ReactNode; worked: Ref<HTMLButtonElement> | undefined }) {
  const saved = view.saved ?? [];
  if (!saved.length) return null;
  return (
    <section aria-labelledby="ck-first-saved">
      <div className="ck-first__line">
        <h2 id="ck-first-saved">Saved connections</h2>
      </div>
      <ul className="ck-first__list">
        {saved.map((entry) => (
          <li key={entry.id}>
            <ServerCard server={entry}>
              <Button
                ref={pressed === entry.id ? worked : undefined}
                variant="secondary"
                pending={busy(entry.id)}
                aria-label={`Open ${entry.name}`}
                onClick={() => onAction({ do: "switch", id: entry.id })}
              >
                Open
              </Button>
            </ServerCard>
            {problem(entry.id)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function WayIn({ way, button, busy, said, problem, onAction }: { way: WayView; button: Ref<HTMLButtonElement> | undefined; busy: boolean; said: string | undefined; problem: ReactNode; onAction: Part["onAction"] }) {
  return (
    <section className="ck-first__way" aria-label={way.label}>
      <h2>{way.label}</h2>
      <div className="ck-first__line">
        <p className="ck-first__text">{said ?? way.about}</p>
        <Button ref={button} pending={busy} aria-label={`${way.button}: ${way.label}`} onClick={() => onAction({ do: "way", way: way.id })}>
          {way.button}
        </Button>
      </div>
      {problem}
    </section>
  );
}

/** Tells a screen reader what is new, each thing once, and not that another search went by. */
function Heard({ app, shown, more }: { app: string; shown: Shown; more: number }) {
  const told = useRef(new Set<string>());
  const [text, setText] = useState("");
  const { found, search } = shown;
  const things: Array<[id: string, words: string]> = found.map((s) => [s.id, `${s.name}, ${s.address}`]);
  if (more > 0) things.push([`more ${more}`, `${more} more`]);
  const names = things.map(([id]) => id).join("\n");
  useEffect(() => {
    const news = things.filter(([id]) => !told.current.has(id));
    for (const [id] of news) told.current.add(id);
    const says = news.length ? [`Found ${news.map(([, words]) => words).join("; ")}.`] : [];
    if (search === "blocked" && !told.current.has(search)) {
      told.current.add(search);
      says.push(blockedWords(app));
    }
    if (search !== "blocked" && told.current.delete("blocked")) setText("");
    if (says.length) return setText(says.join(" "));
    if (found.length || search === "looking" || search === "before" || told.current.has(search)) return;
    told.current.add(search);
    setText(search === "failed" ? "Couldn't look on your network." : `No ${app} found yet.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [names, search]);
  return (
    <p className="ck-visually-hidden" aria-live="polite">
      {text}
    </p>
  );
}

function AskKey({ app, view, onAction, secretLabel, hint }: Part & { hint: string | undefined }) {
  const [key, setKey] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const { server, problem, trying } = view;
  useEffect(() => {
    // Not when the key was taken back: then somebody may be typing something else.
    if (problem !== "taken-back") field.current?.focus();
    if (problem) field.current?.select();
  }, [problem, trying]);
  if (!server) return null;
  const words = problem && !trying ? problemWords(problem, app, server, secretLabel) : null;
  return (
    <section>
      <ServerCard server={server}>
        <button type="button" className="ck-first__link" onClick={() => onAction({ do: "back" })}>
          Back
        </button>
      </ServerCard>
      <form
        className="ck-first__form"
        onSubmit={(event) => {
          event.preventDefault();
          if (key.trim() && !trying) onAction({ do: "key", server: server.id, key });
        }}
      >
        <label htmlFor="ck-first-key">{secretLabel}</label>
        <div className="ck-first__entry">
          <Input
            id="ck-first-key"
            ref={field}
            type="password"
            placeholder="Paste it here"
            autoComplete="off"
            value={key}
            invalid={words !== null}
            aria-describedby={words ? "ck-first-key-problem ck-first-key-hint" : "ck-first-key-hint"}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" variant="primary" pending={trying}>
            Connect
          </Button>
        </div>
        {words ? <Problem id="ck-first-key-problem">{words}</Problem> : null}
        <p className="ck-first__hint" id="ck-first-key-hint">
          {hint ?? `Make one in ${app} on another device, under Settings, Agents.`}
        </p>
      </form>
    </section>
  );
}

function Asking({ view, onAction }: Part) {
  const [text, setText] = useState("");
  const { question } = view;
  if (!question) {
    return (
      <section>
        <Working>{view.said ?? "One moment…"}</Working>
      </section>
    );
  }
  const answer = (id: string) => onAction({ do: "answer", question: question.id, answer: id, ...(question.field ? { text } : {}) });
  return (
    <section>
      <p className="ck-first__text">{question.text}</p>
      {question.facts?.length ? (
        <dl className="ck-first__facts">
          {question.facts.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <form
        className="ck-first__form"
        onSubmit={(event) => {
          event.preventDefault();
          if (question.answers[0]) answer(question.answers[0].id);
        }}
      >
        {question.field ? (
          <>
            <label htmlFor="ck-first-answer">{question.field}</label>
            <Input id="ck-first-answer" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
          </>
        ) : null}
        <div className="ck-first__buttons">
          {question.answers.map(({ id, label }, i) =>
            i === 0 ? (
              <Button key={id} type="submit" variant="primary">
                {label}
              </Button>
            ) : (
              <Button key={id} onClick={() => answer(id)}>
                {label}
              </Button>
            ),
          )}
          {view.back ? (
            <Button variant="quiet" onClick={() => onAction({ do: "back" })}>
              Back
            </Button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
