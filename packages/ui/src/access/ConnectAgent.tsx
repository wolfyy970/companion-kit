/**
 * Connecting an agent, in two steps: a prompt to copy, and a key to copy. All
 * agents have the same two keys. The page never has one in it but on its way to
 * the clipboard.
 */
import { useId, useState } from "react";
import { SegmentedControl } from "../primitives/Controls.js";
import { CopyBox } from "../primitives/CopyBox.js";

/** What each access lets an agent do in this app, to go after "you can". */
export interface AccessCan {
  read: string;
  write: string;
}

export interface ConnectAgentProps {
  app: string;
  base: string;
  can: AccessCan;
  access: keyof AccessCan;
  onAccess: (access: keyof AccessCan) => void;
  onFetchKey: (access: keyof AccessCan) => Promise<string>;
  onCopy?: (text: string) => void | Promise<void>;
  disabled: boolean;
}

/** The environment variable the key goes in, the same as in the server's guide: NOTES_KEY for Notes. */
function keyEnv(app: string): string {
  return `${[...app].map((c) => (/[a-zA-Z0-9]/.test(c) ? c.toUpperCase() : "_")).join("")}_KEY`;
}

/** What an agent that knows nothing yet is told. The server's guide holds the steps. */
function agentPrompt(app: string, base: string, access: keyof AccessCan, can: string): string {
  const then = access === "write" ? ", and set up there what your work needs, as that page says" : "";
  return [
    `Connect to ${app}. You get ${access.toUpperCase()} access: you can ${can}.`,
    `Open ${base.replace(/\/+$/, "")}/llms.txt first. It says how to connect. Ask me for the key through your environment's own form for secrets, under the name ${keyEnv(app)}. Never ask for it in the chat, and never write it there.`,
    `Register with it: which app or apps you work on, and who you are. Then tell me which access ${app} says you have${then}. If you can't open that address, stop and tell me why.`,
  ].join("\n\n");
}

function onlyHere(base: string): boolean {
  try {
    return /^(localhost|127\.[\d.]+|\[::1\])$/.test(new URL(base).hostname);
  } catch {
    return false;
  }
}

export function ConnectAgent({ app, base, can, access, onAccess, onFetchKey, onCopy, disabled }: ConnectAgentProps) {
  const [busy, setBusy] = useState(false);
  const id = useId();
  const host = onCopy ? { onCopy } : {};
  return (
    <div className="ck-agents__connect">
      <SegmentedControl
        label="Access"
        value={access}
        disabled={busy}
        options={[
          { value: "read", label: "Read" },
          { value: "write", label: "Write" },
        ]}
        onChange={onAccess}
      />
      <p className="ck-agents__note">Your agent can {can[access]}.</p>

      <h4 className="ck-agents__step">1. Copy the prompt</h4>
      <CopyBox label="Copy the prompt" value={agentPrompt(app, base, access, can[access])} {...host} />
      {onlyHere(base) ? <p className="ck-agents__note">This address only works for agents on the server's own machine.</p> : null}

      <h4 className="ck-agents__step">2. Copy the key</h4>
      <CopyBox
        key={access}
        label="Copy the key"
        value={() => onFetchKey(access)}
        busyLabel="Fetching the key…"
        onBusy={setBusy}
        disabled={disabled}
        aria-describedby={id}
        {...host}
      >
        <span aria-hidden="true">{"•".repeat(24)}</span>
      </CopyBox>
      <p id={id} className="ck-agents__note">
        Paste it into the form for secrets where your agent runs, never into a chat. All agents with {access} access have the same key, and you can copy it again at any time.
      </p>
    </div>
  );
}
