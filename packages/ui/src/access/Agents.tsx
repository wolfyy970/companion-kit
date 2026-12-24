/**
 * The page "Agents": the two steps that connect one, and one list of who has
 * access. The host fetches and sends; the shapes are those of contract/access.md.
 */
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { ago, parseWhen } from "../conversation/words.js";
import { Button } from "../primitives/Button.js";
import { SegmentedControl } from "../primitives/Controls.js";
import { Badge } from "../primitives/StatusBits.js";
import { ConnectAgent, type AccessCan } from "./ConnectAgent.js";

export type AccessLevel = "read" | "write" | "owner" | "report";

/** GET /v1/projects. */
export interface AccessProject {
  id: string;
  name: string;
}

/** GET /v1/agents: one that has registered. All it says of itself is its own word. */
export interface AccessAgent {
  id: string;
  name: string;
  runs_in: string;
  purpose?: string;
  /** The ids of the projects it works on. */
  apps: readonly string[];
  access: "read" | "write";
  /** The id of the key it used last, and since when it has that one. */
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

/** What the app passes in. A call that fails throws an Error in words for the owner. */
export interface AgentsProps {
  /** What people call the app. */
  app: string;
  /** The server's address, from GET /v1/connect. */
  base: string;
  /** The app's own words, from GET /v1/connect. */
  can?: AccessCan;
  projects: readonly AccessProject[];
  agents: readonly AccessAgent[];
  keys: readonly AccessKey[];
  /** The key this app is signed in with. It can't be stopped from here. */
  ownKeyId?: string;
  /** POST /v1/keys with the access. Gives back the answer's key, and keeps it nowhere. */
  onFetchKey: (access: "read" | "write") => Promise<string>;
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
  disabled?: boolean;
}

/** As the contract has it, for a server that doesn't say it yet. */
const CONTRACT_CAN: AccessCan = {
  read: "see everything and change nothing",
  write: "see everything, and change only what belongs to your project",
};

const DAY = 24 * 60 * 60 * 1000;
const WORDS = { read: "Read access", write: "Write access", owner: "Owner access", report: "Only sends readings" } as const;

const clock = (when: string) => parseWhen(when);
const time = (when: string, now: Date) => {
  const at = new Date(clock(when));
  const hour = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? hour : `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${hour}`;
};

function keyMay(k: AccessKey): string {
  const words = k.older && k.can ? k.can : k.access ? WORDS[k.access] : "Works as before";
  return k.older ? `${words}, older key` : words;
}

type Asking = { kind: "stop"; key: AccessKey } | { kind: "new"; access: "read" | "write"; keyId: string };

export function Agents(props: AgentsProps) {
  const { app, base, can = CONTRACT_CAN, projects, agents, keys, ownKeyId, onSeen, standsStill, onCopy, now = new Date(), disabled = false } = props;
  const [access, setAccess] = useState<"read" | "write">("read");
  const [asking, setAsking] = useState<Asking | null>(null);
  const [changeOver, setChangeOver] = useState(true);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");

  // Whoever is new stays marked as long as he looks, though the server now knows
  // that he has seen it.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const told = useRef(new Set<string>());
  useEffect(() => {
    const unseen = agents.filter((a) => a.new && !told.current.has(a.id));
    if (unseen.length === 0) return;
    for (const a of unseen) {
      told.current.add(a.id);
      // It is marked again the next time if this fails.
      void Promise.resolve(onSeen(a.id)).catch(() => undefined);
    }
    setFresh(new Set(told.current));
  }, [agents, onSeen]);

  const called = (id: string) => {
    const p = projects.find((one) => one.id === id);
    if (!p) return id;
    return projects.some((one) => one.id !== id && one.name === p.name) ? `${p.name} (${id})` : p.name;
  };
  const current = (of: "read" | "write") => keys.find((k) => k.shared && k.access === of && !k.replaced_at);
  const used = (when?: string) => (when ? `Used ${ago(clock(when), now.getTime())}` : "Not used yet");

  /** Whether an agent has come along to the key that replaced its last one. */
  const change = (a: AccessAgent): string => {
    const key = current(a.access);
    if (a.tried && a.tried_at) return `Tried the old key ${a.tried === 1 ? "once" : `${a.tried} times`}, last ${time(a.tried_at, now)}`;
    if (key && a.key !== key.id) return "Still on the old key";
    if (key?.made_at && clock(a.registered_at) < clock(key.made_at) && now.getTime() - clock(key.made_at) < 7 * DAY) return `Has the new key since ${time(a.key_since, now)}`;
    return "";
  };
  const left = (a: AccessAgent) => now.getTime() - clock(a.last_used_at) >= 30 * DAY || !keys.some((k) => k.id === a.key);

  const run = async (what: () => void | Promise<unknown>) => {
    setBusy(true);
    setWrong("");
    try {
      await what();
    } catch (err) {
      setWrong(err instanceof Error && err.message ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  const chosen = current(access);
  const others = keys.filter((k) => !k.shared);
  const hit = asking?.kind === "new" ? agents.filter((a) => a.access === asking.access && now.getTime() - clock(a.last_used_at) < 30 * DAY) : [];

  return (
    <div className="ck-agents">
      <section className="ck-agents__card" aria-label="Connect an agent">
        <h3 className="ck-agents__title">Connect an agent</h3>
        <ConnectAgent
          app={app}
          base={base}
          can={can}
          access={access}
          onAccess={setAccess}
          onFetchKey={props.onFetchKey}
          {...(onCopy ? { onCopy } : {})}
          disabled={disabled}
        />
        {chosen ? (
          <Button
            size="sm"
            variant="quiet"
            disabled={disabled}
            onClick={() => {
              setChangeOver(true);
              setAsking({ kind: "new", access, keyId: chosen.id });
            }}
          >
            New {access} key
          </Button>
        ) : null}
      </section>

      <section className="ck-agents__card" aria-label="Who has access">
        <h3 className="ck-agents__title">Who has access</h3>
        {wrong ? (
          <p className="ck-field__error" role="alert">
            {wrong}
          </p>
        ) : null}
        {agents.length === 0 ? <p className="ck-agents__note">No agent has registered yet.</p> : null}
        <ul className="ck-agents__list">
          {agents.map((a) => {
            const apps = a.apps.map(called).join(", ") || "No app any more";
            const state = change(a);
            return (
              <li key={a.id} className="ck-agents__row">
                <div className="ck-agents__who">
                  <span className="ck-agents__apps">
                    {apps} {a.new || fresh.has(a.id) ? <Badge>New</Badge> : null}
                  </span>
                  <span className="ck-agents__note">
                    {a.name}, in {a.runs_in}
                  </span>
                  {a.purpose ? <span className="ck-agents__note">{a.purpose}</span> : null}
                </div>
                <span className="ck-agents__note">{WORDS[a.access]}</span>
                <span className="ck-agents__note">
                  {used(a.last_used_at)}
                  {state ? <span className="ck-agents__state">{state}</span> : null}
                </span>
                {left(a) ? (
                  <Button size="sm" variant="quiet" disabled={disabled || busy} aria-label={`Take ${a.name} off the list`} onClick={() => void run(() => props.onForget(a.id))}>
                    Take off
                  </Button>
                ) : null}
              </li>
            );
          })}
          {others.map((k) => (
            <li key={k.id} className="ck-agents__row">
              <div className="ck-agents__who">
                <span className="ck-agents__apps">{k.project ? called(k.project) : k.holder}</span>
                {k.project ? <span className="ck-agents__note">{k.holder}</span> : null}
              </div>
              <span className="ck-agents__note">{keyMay(k)}</span>
              <span className="ck-agents__note">{k.older && !k.last_used_at ? "" : used(k.last_used_at)}</span>
              {k.id === ownKeyId ? (
                <Badge>This app</Badge>
              ) : (
                <Button size="sm" variant="quiet" disabled={disabled || busy} aria-label={`Stop the key of ${k.holder}`} onClick={() => setAsking({ kind: "stop", key: k })}>
                  Stop
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        actionId={asking?.kind === "new" ? "new-key" : "stop-key"}
        tone="danger"
        pending={busy}
        title={asking?.kind === "new" ? `Make a new ${asking.access} key?` : `Stop the key of ${asking?.key.holder ?? "this one"}?`}
        description={
          asking?.kind === "new" ? (
            <div className="ck-agents__hits">
              <p>{hit.length === 0 ? "No agent has used this key in the last 30 days." : `${hit.length === 1 ? "This agent has" : `These ${hit.length} agents have`} used it in the last 30 days, and will ask you for the new one:`}</p>
              {hit.length > 0 ? (
                <ul>
                  {hit.map((a) => (
                    <li key={a.id}>
                      {[`${a.name}, for ${a.apps.map(called).join(", ") || "no app"}`, used(a.last_used_at).toLowerCase(), standsStill?.(a.id)].filter(Boolean).join(". ")}
                    </li>
                  ))}
                </ul>
              ) : null}
              <SegmentedControl
                label="What happens to the old key"
                fullWidth
                disabled={busy}
                value={changeOver ? "over" : "now"}
                options={[
                  { value: "over", label: "Change over without a break" },
                  { value: "now", label: "Stop the old key now" },
                ]}
                onChange={(v) => setChangeOver(v === "over")}
              />
              <p>{changeOver ? "The old key works for up to 24 hours more." : "Choose this if somebody else may have the old key. Every agent stands still until it has the new one."}</p>
            </div>
          ) : (
            "It stops working now. An agent can go on with the key that all agents have."
          )
        }
        confirmLabel={asking?.kind === "new" ? "Make the new key" : "Stop key"}
        onConfirm={() => run(() => (asking?.kind === "new" ? props.onNewKey(asking.keyId, changeOver) : asking ? props.onStopKey(asking.key.id) : undefined))}
      />
    </div>
  );
}
