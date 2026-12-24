/**
 * Who may use an app's server: the requests waiting for the owner, the projects
 * with their keys, and what to tell an agent. The host fetches and sends; the
 * shapes are those of contract/access.md.
 */
import { useState } from "react";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { ago, parseWhen } from "../conversation/words.js";
import { Button } from "../primitives/Button.js";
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

/** What the owner tells an agent to get it connected. base is the server's address, from GET /v1/connect. */
export function ConnectAgent({ app, base, onCopy }: { app: string; base: string; onCopy?: (text: string) => void | Promise<void> }) {
  const text = `Set up ${app} for this project. Start at ${base.replace(/\/+$/, "")}/llms.txt`;
  return (
    <div className="ck-connect">
      <p>Tell your agent:</p>
      <div className="ck-connect__say">
        <span>{text}</span>
        <CopyButton value={text} {...(onCopy ? { onCopy } : {})} />
      </div>
      <p className="ck-keys__empty">
        It asks for access, and you allow it here.{onlyHere(base) ? " This address only works for agents on the server's own machine." : ""}
      </p>
    </div>
  );
}
