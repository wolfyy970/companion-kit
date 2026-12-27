/**
 * The page "Agents": the two steps that connect one, and one list of who has
 * access. It goes in Settings, as `panes.agents` of `SettingsShell`. The host
 * fetches and sends; the shapes are those of contract/access.md.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plug01Icon, WifiOff01Icon } from "@hugeicons/core-free-icons";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { parseWhen, When } from "../time.js";
import { Button } from "../primitives/Button.js";
import { Badge, Spinner, StatusDot } from "../primitives/StatusBits.js";
import type { ShellConnection } from "../shell/types.js";
import { EmptyState, ErrorState } from "../status/States.js";
import { ConnectAgent, type AccessCan, type AgentAccess } from "./ConnectAgent.js";
import { NewKey } from "./NewKey.js";

export type AccessLevel = "read" | "write" | "owner" | "report";

/** GET /v1/projects. */
export interface AccessProject {
  id: string;
  name: string;
  removing?: boolean;
}

/** GET /v1/agents: one that has registered. All it says of itself is its own word. */
export interface AccessAgent {
  id: string;
  name: string;
  runs_in: string;
  purpose?: string;
  /** The ids of the projects it works on. */
  apps: readonly string[];
  access: AgentAccess;
  /** The id of the key it last used successfully, never the secret. */
  key: string;
  key_since: string;
  registered_at: string;
  last_used_at: string;
  new?: boolean;
  /** How often it came back with a key that has stopped. */
  tried?: number;
  tried_at?: string;
}

/** GET /v1/keys. The key itself is never in the list. */
export interface AccessKey {
  id: string;
  /** Empty for an older key that is none of the four. */
  access: AccessLevel | "";
  /** One of the two that all agents have. */
  shared?: boolean;
  project?: string;
  holder: string;
  made_at?: string;
  last_used_at?: string;
  /** A new key came in its place, and it goes on until stops_at. */
  replaced_at?: string;
  stops_at?: string;
  older?: boolean;
  can?: string;
}

/** What the server says about its agents, as it comes. */
export interface AgentsData {
  /** GET /v1/connect. `can` is in the app's own words. */
  connect: { address: string; can?: AccessCan };
  /** GET /v1/projects. */
  projects: readonly AccessProject[];
  /** GET /v1/agents. */
  agents: readonly AccessAgent[];
  /** GET /v1/keys. */
  keys: readonly AccessKey[];
  /** The `id` from GET /v1/me: the key this app is signed in with. It can't be stopped from here. */
  ownKeyId?: string;
}

/** What the app passes in. A call that fails throws an Error in words for the owner. */
export interface AgentsProps {
  /** What people call the app. */
  app: string;
  /** The same object `AppShell` and `SettingsShell` get. While it isn't live, nothing can be changed here. */
  connection: ShellConnection;
  /**
   * What was last read. It stays while the server is away. Null until there is something, "older-server" when GET
   * /v1/agents is 404: that server's program is from before it. An Error when it couldn't be read: its message is shown.
   */
  data: AgentsData | "older-server" | Error | null;
  /** Short captions beside the Read/Write switch. The prompt still uses connect.can. */
  captions?: Partial<AccessCan>;
  /** Owner only. POST /v1/projects with {id, name} and return the response's project. */
  onCreateProject?: (project: AccessProject) => Promise<AccessProject>;
  /** POST /v1/keys with the access. Gives back the answer's key, and keeps it nowhere. */
  onFetchKey: (access: AgentAccess) => Promise<string>;
  /** POST /v1/keys/{id}/replace, with change_over. */
  onNewKey: (keyId: string, changeOver: boolean) => void | Promise<unknown>;
  /** DELETE /v1/keys/{id}. */
  onStopKey: (keyId: string) => void | Promise<unknown>;
  /** POST /v1/agents/{id}/seen. */
  onSeen: (agentId: string) => void | Promise<unknown>;
  /** DELETE /v1/agents/{id}. */
  onForget: (agentId: string) => void | Promise<unknown>;
  /** What would stand still without an agent now, as a fact, such as "2 runs waiting". */
  standsStill?: (agentId: string) => string | undefined;
  /** Writes to the clipboard, for a host where a page can't. */
  onCopy?: (text: string) => void | Promise<void>;
  now?: Date;
}

/** As the contract has it, for a server that doesn't say it. */
const CONTRACT_CAN: AccessCan = {
  read: "see everything and change nothing",
  write: "see everything, and change only what belongs to your project",
};

const DAY = 24 * 60 * 60 * 1000;
const ACCESS_WORDS = { read: "Read", write: "Write", owner: "Owner", report: "Sends only" } as const;

/** The page, or in its place why there is nothing to show yet. */
export function Agents({ data, ...props }: AgentsProps) {
  const { connection } = props;
  const server = connection.serverLabel ?? "the server";
  if (data === "older-server")
    return (
      <EmptyState
        icon={Plug01Icon}
        title={`${props.app} on ${server} has to be updated first`}
        description="Its program is older than this page, and has no keys for all agents yet. The keys your agents have go on working."
      />
    );
  if (data instanceof Error) return <ErrorState title="The agents couldn't be read" description={data.message} {...(connection.onReconnect ? { onRetry: connection.onReconnect } : {})} />;
  if (data) return <Page {...props} data={data} />;
  if (connection.state === "offline") return <EmptyState icon={WifiOff01Icon} title={`There is nothing to show until ${server} answers for the first time.`} />;
  return (
    <div className="ck-state">
      <Spinner />
    </div>
  );
}

type Asking = { kind: "stop"; key: AccessKey } | { kind: "new"; access: AgentAccess; keyId: string };

function Page({ app, connection, data, captions, onCreateProject, onFetchKey, onNewKey, onStopKey, onSeen, onForget, standsStill, onCopy, now }: AgentsProps & { data: AgentsData }) {
  const { connect, projects, agents, keys, ownKeyId } = data;
  const [access, setAccess] = useState<AgentAccess>("read");
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const nowMs = (now ?? new Date()).getTime();
  const clock = now ? { now } : {};
  const live = connection.state === "live" && !connection.readOnly;

  // Whoever is new stays marked as long as he looks, though the server now knows
  // that he has seen it.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const told = useRef(new Set<string>());
  useEffect(() => {
    const unseen = live ? agents.filter((a) => a.new && !told.current.has(a.id)) : [];
    if (unseen.length === 0) return;
    for (const a of unseen) {
      told.current.add(a.id);
      // It is marked again the next time if this fails.
      void Promise.resolve(onSeen(a.id)).catch(() => undefined);
    }
    setFresh(new Set(told.current));
  }, [agents, live, onSeen]);

  const called = (id: string) => {
    const p = projects.find((one) => one.id === id);
    if (!p) return id;
    return projects.some((one) => one.id !== id && one.name === p.name) ? `${p.name} (${id})` : p.name;
  };
  const appNames = (a: AccessAgent) => a.apps.map(called).join(", ") || "No app any more";
  const current = (of: AgentAccess) => keys.find((k) => k.shared && k.access === of && !k.replaced_at);
  const recent = (a: AccessAgent) => nowMs - parseWhen(a.last_used_at) < 30 * DAY;

  const run = async (what: () => void | Promise<unknown>) => {
    setBusy(true);
    setWrong("");
    try {
      await what();
      setAsking(null);
    } catch (err) {
      setWrong(err instanceof Error && err.message ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const ask = (what: Asking | null) => {
    setWrong("");
    setAsking(what);
  };
  const problem = wrong ? (
    <p className="ck-field__error" role="alert">
      {wrong}
    </p>
  ) : null;

  // Only an owner can read this list. Without /me a sole owner is unambiguous for the label,
  // but only the id from /me decides which key can't be stopped here.
  const owners = keys.filter((k) => k.access === "owner");
  const signIn = ownKeyId ?? (owners.length === 1 ? owners[0]?.id : undefined);
  const chosen = current(access);
  // Read first, and in each whoever was there last.
  const sorted = [...agents].sort((a, b) => a.access.localeCompare(b.access) || parseWhen(b.last_used_at) - parseWhen(a.last_used_at));

  return (
    <>
      {live ? null : (
        <p className="ck-agents__note">
          {connection.readOnly ? "This app may only look, so nothing can be changed here." : `Nothing can be changed here until ${connection.serverLabel ?? "the server"} answers again.`}
        </p>
      )}
      <section className="ck-agents" aria-labelledby="ck-agents-connect">
        <h3 id="ck-agents-connect" className="ck-agents__title">
          Connect an agent
        </h3>
        <ConnectAgent
          key={onCreateProject ? connect.address : undefined}
          app={app}
          address={connect.address}
          can={{ ...CONTRACT_CAN, ...connect.can }}
          captions={captions}
          projects={projects}
          onCreateProject={onCreateProject}
          access={access}
          onAccess={setAccess}
          onFetchKey={onFetchKey}
          onNewKey={chosen ? () => ask({ kind: "new", access, keyId: chosen.id }) : null}
          {...(onCopy ? { onCopy } : {})}
          disabled={!live}
        />
      </section>

      <section className="ck-agents" aria-labelledby="ck-agents-who">
        <h3 id="ck-agents-who" className="ck-agents__title">
          Who has access
        </h3>
        {asking ? null : problem}
        <ul className="ck-agents__list">
          {agents.length === 0 ? <li className="ck-agents__note">No agent has registered yet.</li> : null}
          {sorted.map((a) => {
            const change = changed(a, current(a.access), keys, nowMs);
            const gone = !recent(a) || (Boolean(a.key) && !keys.some((k) => k.id === a.key));
            const name = `${a.name}, in ${a.runs_in}`;
            return (
              <Row
                key={a.id}
                title={appNames(a)}
                badge={a.new || fresh.has(a.id) ? <Badge tone="accent">New</Badge> : null}
                hint={[name, a.purpose].filter(Boolean).join(". ")}
                access={ACCESS_WORDS[a.access]}
                used={<When iso={a.last_used_at} {...clock} />}
                action={
                  gone ? (
                    <Button size="sm" variant="quiet" disabled={!live || busy} aria-label={`Take ${a.name} off the list`} onClick={() => void run(() => onForget(a.id))}>
                      Take off
                    </Button>
                  ) : null
                }
              >
                {change?.instead ? null : <span>{name}</span>}
                {change ? (
                  <span className="ck-agents__state">
                    <StatusDot tone={change.tone} />
                    <span>
                      {change.says} {change.when ? <When iso={change.when} form="at" {...clock} /> : null}
                    </span>
                  </span>
                ) : null}
              </Row>
            );
          })}
          {keys
            .filter((k) => !k.shared)
            .map((k) => {
              const detail = about(k, signIn);
              return (
                <Row
                  key={k.id}
                  title={k.project ? called(k.project) : k.holder}
                  access={k.access ? ACCESS_WORDS[k.access] : "As before"}
                  used={k.last_used_at ? <When iso={k.last_used_at} {...clock} /> : k.older ? null : "Not used yet"}
                  action={
                    k.id === ownKeyId ? (
                      <Badge>This app</Badge>
                    ) : (
                      <Button size="sm" variant="quiet" disabled={!live || busy} aria-label={`Stop the key of ${k.holder}`} onClick={() => ask({ kind: "stop", key: k })}>
                        Stop
                      </Button>
                    )
                  }
                >
                  {detail ? <span>{detail}</span> : null}
                </Row>
              );
            })}
        </ul>
      </section>

      {asking?.kind === "new" ? (
        <NewKey
          app={app}
          access={asking.access}
          agents={sorted
            // Only an older server that leaves out the key id needs the access-only fallback.
            .filter((a) => a.access === asking.access && (!a.key || a.key === asking.keyId) && recent(a))
            .map((a) => ({ ...a, appNames: appNames(a) }))}
          standsStill={standsStill}
          now={now}
          pending={busy}
          wrong={wrong}
          onClose={() => ask(null)}
          onMake={(changeOver) => void run(() => onNewKey(asking.keyId, changeOver))}
        />
      ) : null}
      {asking?.kind === "stop" ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) ask(null);
          }}
          actionId="stop-key"
          tone="danger"
          pending={busy}
          title={`Stop the key of ${asking.key.holder}?`}
          description={
            <>
              It stops working now, for anyone who has it.{asking.key.access === "read" || asking.key.access === "write" ? ` An agent can go on with the ${asking.key.access} key above.` : ""}
              {problem}
            </>
          }
          confirmLabel="Stop key"
          onConfirm={() => run(() => onStopKey(asking.key.id))}
        />
      ) : null}
    </>
  );
}

interface RowProps {
  title: string;
  badge?: ReactNode;
  /** More about who it is, on hover. */
  hint?: string;
  access: string;
  used: ReactNode;
  action: ReactNode;
  /** The lines under the title. */
  children: ReactNode;
}

function Row({ title, badge, hint, access, used, action, children }: RowProps) {
  return (
    <li className="ck-agents__row">
      <div className="ck-agents__who" title={hint}>
        <strong>
          {title} {badge}
        </strong>
        {children}
      </div>
      <span className="ck-agents__may">{access}</span>
      <span className="ck-agents__used">{used}</span>
      <span className="ck-agents__do">{action}</span>
    </li>
  );
}

/** Whose key it is that isn't one of the two, and what it can do if that isn't one of the four. */
function about(k: AccessKey, signIn: string | undefined): string {
  if (k.access === "owner" && k.id === signIn) return "Your sign-in";
  if (!k.older) return k.project ? k.holder : "";
  const what = k.project ? `${k.holder}, older key` : "Older key, for anyone who still has it";
  return k.can && !k.access ? `${what}. ${k.can}` : what;
}

/**
 * Whether an agent has come along to the key that replaced its last one. On the day of the change that is what the
 * owner looks for, so it stands there instead of the agent's name. `when` goes after `says`.
 */
function changed(a: AccessAgent, key: AccessKey | undefined, keys: readonly AccessKey[], nowMs: number): { tone: "ok" | "warn" | "danger"; says: string; when?: string; instead: boolean } | null {
  if (a.tried && a.tried_at) return { tone: "danger", says: `Tried the old key ${a.tried === 1 ? "once" : `${a.tried} times`}, last at`, when: a.tried_at, instead: false };
  if (!key || !a.key) return null;
  if (a.key !== key.id) {
    const stops = keys.find((k) => k.id === a.key)?.stops_at;
    if (stops) return { tone: "warn", says: "Still on the old key, which works until", when: stops, instead: true };
    return { tone: "danger", says: "Has only the old key, which has stopped", instead: false };
  }
  const made = parseWhen(key.made_at ?? "");
  if (parseWhen(a.registered_at) < made && nowMs - made < DAY) return { tone: "ok", says: "Has the new key since", when: a.key_since, instead: true };
  return null;
}
