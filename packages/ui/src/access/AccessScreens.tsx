/**
 * Who may use an app's server: the requests waiting for the owner, the projects
 * with their keys, and what to tell an agent. The host fetches and sends; the
 * shapes are those of contract/access.md.
 */
import { useState } from "react";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { ago, parseWhen } from "../conversation/words.js";
import { Button } from "../primitives/Button.js";
import { CodeBlock } from "../primitives/CodeBlock.js";
import { CopyButton } from "../primitives/CopyButton.js";
import { Badge } from "../primitives/StatusBits.js";

export type AccessLevel = "read" | "write" | "owner" | "report";

/** GET /v1/requests. Everything but the phrase is only what the asker said. */
export interface AccessRequest {
  id: string;
  phrase: string;
  access: AccessLevel;
  project?: string;
  project_name?: string;
  new_project?: boolean;
  /** Another project has this name too, so the id is shown with it. */
  same_name?: boolean;
  holder: string;
}

/** GET /v1/projects. */
export interface AccessProject {
  id: string;
  name: string;
}

/** GET /v1/keys. The key itself is never in the list. */
export interface AccessKey {
  id: string;
  /** Empty for an older key that is none of the four. */
  access: AccessLevel | "";
  project?: string;
  holder: string;
  last_used_at?: string;
  older?: boolean;
  can?: string;
}

export type AccessAnswer = { allow: false } | { allow: true; access?: "read" };

export interface AccessRequestsProps {
  /** What people call the app. */
  app: string;
  requests: readonly AccessRequest[];
  onAnswer: (id: string, answer: AccessAnswer) => void | Promise<void>;
  disabled?: boolean;
}

function requestWords(app: string, r: AccessRequest): { title: string; about: string } {
  const called = r.project_name || r.project || r.holder;
  const name = r.same_name ? `${called} (${r.project})` : called;
  switch (r.access) {
    case "owner":
      return { title: `${r.holder} wants to sign in to ${app}`, about: "It can do everything you can. Allow it only if this is your own device." };
    case "write":
      return { title: `${name} wants to set up ${app}`, about: `Says it is ${r.holder}. Write access lets it see everything, and change what belongs to ${name}.` };
    default:
      return { title: `${name} wants to look at ${app}`, about: `Says it is ${r.holder}. Read access lets it see everything, and change nothing.` };
  }
}

/** Everybody waiting for the owner, one card each. Nothing when nobody is. */
export function AccessRequests({ app, requests, onAnswer, disabled = false }: AccessRequestsProps) {
  const [busy, setBusy] = useState("");
  const answer = async (id: string, a: AccessAnswer) => {
    setBusy(id);
    try {
      await onAnswer(id, a);
    } finally {
      setBusy("");
    }
  };
  return (
    <>
      {requests.map((r) => {
        const { title, about } = requestWords(app, r);
        const off = disabled || busy === r.id;
        return (
          <section key={r.id} className="ck-ask" aria-label={title} data-access-request={r.id}>
            <div className="ck-ask__text">
              <h2 className="ck-ask__title">{title}</h2>
              <p className="ck-ask__about">{about}</p>
              <p className="ck-ask__phrase">
                Did your agent give you this phrase? <strong className="ck-mono">{r.phrase}</strong>
              </p>
            </div>
            <div className="ck-ask__actions">
              <Button variant="primary" disabled={off} onClick={() => void answer(r.id, { allow: true })}>
                Allow
              </Button>
              {r.access === "write" ? (
                <Button disabled={off} onClick={() => void answer(r.id, { allow: true, access: "read" })}>
                  Read access
                </Button>
              ) : null}
              <Button variant="quiet" disabled={off} onClick={() => void answer(r.id, { allow: false })}>
                Refuse
              </Button>
            </div>
          </section>
        );
      })}
    </>
  );
}

export interface ProjectKeysProps {
  projects: readonly AccessProject[];
  keys: readonly AccessKey[];
  /** The key this app is signed in with. It can't be removed from here. */
  ownKeyId?: string;
  /** What a project has, in the app's words, such as "1 website, 2 jobs". */
  holds: (projectId: string) => string;
  /** What becomes of a removed project's things, in the app's words. */
  removing: (projectId: string) => string;
  onRemoveKey: (id: string) => void | Promise<void>;
  onRemoveProject: (id: string) => void | Promise<void>;
  now?: Date;
  disabled?: boolean;
}

function mayDo(k: AccessKey, project: string): string {
  if (k.older) return k.can || "Works as before";
  switch (k.access) {
    case "owner":
      return "Owner access";
    case "write":
      return `Write access to ${project}`;
    case "report":
      return "Only sends readings";
    default:
      return "Read access";
  }
}

type Removing = { kind: "key"; key: AccessKey } | { kind: "project"; project: AccessProject; keys: number };

/** Every key that works: each project's, then the owner's and any other, then the older ones that have no project. */
export function ProjectKeys(props: ProjectKeysProps) {
  const { projects, keys, ownKeyId, holds, now = new Date(), disabled = false } = props;
  const [removing, setRemoving] = useState<Removing | null>(null);
  const [busy, setBusy] = useState(false);

  const called = (p: AccessProject) => (projects.some((o) => o.id !== p.id && o.name === p.name) ? `${p.name} (${p.id})` : p.name);
  const keysOf = (project: string) => keys.filter((k) => k.project === project);
  const rest = keys.filter((k) => !projects.some((p) => p.id === k.project));
  const row = (k: AccessKey, project = "") => (
    <li key={k.id} className="ck-keys__row">
      <span className="ck-keys__holder">{k.holder}</span>
      <span className="ck-keys__may">{mayDo(k, project)}</span>
      <span className="ck-keys__used">{k.last_used_at ? `Used ${ago(parseWhen(k.last_used_at), now.getTime())}` : k.older ? "" : "Not used yet"}</span>
      {k.id === ownKeyId ? (
        <Badge>This app</Badge>
      ) : (
        <Button size="sm" variant="quiet" disabled={disabled} aria-label={`Remove ${k.holder}`} onClick={() => setRemoving({ kind: "key", key: k })}>
          Remove
        </Button>
      )}
    </li>
  );
  const group = (title: string, list: readonly AccessKey[]) =>
    list.length === 0 ? null : (
      <section className="ck-keys" aria-label={title}>
        <div className="ck-keys__head">
          <h3 className="ck-keys__title">{title}</h3>
        </div>
        <ul className="ck-keys__list">{list.map((k) => row(k))}</ul>
      </section>
    );

  const confirm = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      if (removing.kind === "key") await props.onRemoveKey(removing.key.id);
      else await props.onRemoveProject(removing.project.id);
      setRemoving(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-keys-stack">
      {projects.length === 0 ? <p className="ck-keys__empty">No projects yet. An agent adds its own when you connect it.</p> : null}
      {projects.map((p) => {
        const own = keysOf(p.id);
        const name = called(p);
        return (
          <section key={p.id} className="ck-keys" aria-label={name}>
            <div className="ck-keys__head">
              <h3 className="ck-keys__title">{name}</h3>
              <span className="ck-keys__holds">{holds(p.id)}</span>
              <Button size="sm" variant="quiet" disabled={disabled} onClick={() => setRemoving({ kind: "project", project: p, keys: own.filter((k) => k.access !== "report").length })}>
                Remove project
              </Button>
            </div>
            {own.length === 0 ? <p className="ck-keys__empty">No keys. Its agent can ask again.</p> : <ul className="ck-keys__list">{own.map((k) => row(k, name))}</ul>}
          </section>
        );
      })}
      {group("Yours", rest.filter((k) => !k.older))}
      {group("Older keys", rest.filter((k) => k.older))}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        actionId="remove-access"
        tone="danger"
        pending={busy}
        title={removing?.kind === "project" ? `Remove ${called(removing.project)}?` : `Remove ${removing?.key.holder ?? "this key"}?`}
        description={
          removing?.kind === "project"
            ? `${removing.keys === 0 ? "" : removing.keys === 1 ? "Its key stops working now. " : `Its ${removing.keys} keys stop working now. `}${props.removing(removing.project.id)}`
            : "Its key stops working now. It can ask for a new one."
        }
        confirmLabel={removing?.kind === "project" ? "Remove project" : "Remove key"}
        onConfirm={confirm}
      />
    </div>
  );
}

function onlyHere(base: string): boolean {
  try {
    return /^(localhost|127\.[\d.]+|\[::1\])$/.test(new URL(base).hostname);
  } catch {
    return false;
  }
}

/** What each access lets an agent do in this app, to go after "you can". */
export interface AccessCan {
  read: string;
  write: string;
}

/** As the contract has it, for a server that doesn't say it yet. */
const CONTRACT_CAN: AccessCan = {
  read: "see everything and change nothing",
  write: "see everything, and change only what belongs to your project",
};

/** What an agent that knows nothing yet is told. The server's guide holds the steps. */
function agentPrompt(app: string, base: string, access: keyof AccessCan, can: string): string {
  const only = access === "read" ? " Don't ask for write access: you aren't meant to change anything there." : "";
  const then = access === "write" ? ", and then set this project up there as that page says" : "";
  return [
    `Get ${access.toUpperCase()} access to ${app} for this project. With it you can ${can}.`,
    `Open ${base.replace(/\/+$/, "")}/llms.txt first. It says how to ask for a key of your own. Ask for ${access} access, and I allow it in ${app}.${only} Never put a key in this chat.`,
    `When you have the key, tell me which access ${app} says it has${then}. If you can't open that address, stop and tell me why.`,
  ].join("\n\n");
}

export interface ConnectAgentProps {
  app: string;
  /** The server's address, from GET /v1/connect. */
  base: string;
  /** The app's own words, from GET /v1/connect. */
  can?: AccessCan;
  onCopy?: (text: string) => void | Promise<void>;
}

/** The two prompts that get an agent connected, one for each access. Neither has a key in it. */
export function ConnectAgent({ app, base, can = CONTRACT_CAN, onCopy }: ConnectAgentProps) {
  return (
    <div className="ck-connect">
      <p>Give your agent one of these prompts. It asks for access, and you allow it here.</p>
      {(["read", "write"] as const).map((access) => (
        <PromptToCopy key={access} access={access} can={can[access]} text={agentPrompt(app, base, access, can[access])} {...(onCopy ? { onCopy } : {})} />
      ))}
      {onlyHere(base) ? <p className="ck-keys__empty">This address only works for agents on the server's own machine.</p> : null}
    </div>
  );
}

function PromptToCopy({ access, can, text, onCopy }: { access: keyof AccessCan; can: string; text: string; onCopy?: ConnectAgentProps["onCopy"] }) {
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = access === "read" ? "Read access" : "Write access";
  return (
    <section className="ck-connect__prompt" aria-label={title}>
      <div className="ck-connect__what">
        <h3 className="ck-keys__title">{title}</h3>
        <p className="ck-keys__empty">Your agent can {can}.</p>
      </div>
      <CopyButton
        value={text}
        label={`Copy prompt for ${access}`}
        onCopied={() => setFailed(false)}
        onError={() => {
          setFailed(true);
          setShown(true);
        }}
        {...(onCopy ? { onCopy } : {})}
      />
      <details className="ck-connect__text" open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
        <summary>Show the prompt</summary>
        <CodeBlock code={text} hideCopy />
      </details>
      {failed ? (
        <p className="ck-connect__failed" role="status">
          It couldn't be copied. Select the text to copy it.
        </p>
      ) : null}
    </section>
  );
}
