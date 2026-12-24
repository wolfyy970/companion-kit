/**
 * Connecting an agent, in two steps: a prompt to copy, and a key to copy. All
 * agents have the same two keys. The page never has one in it but on its way to
 * the clipboard.
 */
import { useState } from "react";
import { Button } from "../primitives/Button.js";
import { SegmentedControl } from "../primitives/Controls.js";
import { CopyBox } from "../primitives/CopyBox.js";

/** What each access lets an agent do in this app, to go after "you can". */
export interface AccessCan {
  read: string;
  write: string;
}

export type AgentAccess = keyof AccessCan;

export interface ConnectAgentProps {
  app: string;
  /** Where agents on other machines reach the server. */
  address: string;
  can: AccessCan;
  access: AgentAccess;
  onAccess: (access: AgentAccess) => void;
  onFetchKey: (access: AgentAccess) => Promise<string>;
  /** Null while there is no key yet that another could take the place of. */
  onNewKey: (() => void) | null;
  onCopy?: (text: string) => void | Promise<void>;
  /** What needs the server can't be done now. */
  disabled: boolean;
}

const IN_SHORT: AccessCan = {
  read: "Sees everything, changes nothing",
  write: "Sees everything, changes what belongs to its apps",
};

/** What an agent that knows nothing yet is told. The server's guide holds the steps. */
function agentPrompt(app: string, address: string, access: AgentAccess, can: string): string {
  return [
    `You get ${access.toUpperCase()} access to ${app}. With it you can ${can}.`,
    `Open ${address.replace(/\/+$/, "")}/llms.txt first. Then ask me for the key through your form for secrets, never in the chat. Register with it: which app or apps you work on, and who you are. Then tell me which access you have.`,
  ].join("\n\n");
}

function onlyHere(address: string): boolean {
  try {
    return /^(localhost|127\.[\d.]+|\[::1\])$/.test(new URL(address).hostname);
  } catch {
    return false;
  }
}

export function ConnectAgent({ app, address, can, access, onAccess, onFetchKey, onNewKey, onCopy, disabled }: ConnectAgentProps) {
  const [busy, setBusy] = useState(false);
  const host = onCopy ? { onCopy } : {};
  return (
    <>
      <div className="ck-agents__access">
        <SegmentedControl
          label="Access"
          value={access}
          disabled={busy} // Or the key for read would come as the one for write.
          options={[
            { value: "read", label: "Read" },
            { value: "write", label: "Write" },
          ]}
          onChange={onAccess}
        />
        <span className="ck-agents__note">{IN_SHORT[access]}</span>
      </div>

      <div className="ck-agents__step">
        <p className="ck-agents__line">
          <strong>1. Copy the prompt</strong> and give it to your agent
        </p>
        <CopyBox label="Copy the prompt" value={agentPrompt(app, address, access, can[access])} {...host} />
        {onlyHere(address) ? <p className="ck-agents__note">This address only works for agents on the server's own machine.</p> : null}
      </div>

      <div className="ck-agents__step">
        <div className="ck-agents__line">
          <p>
            <strong>2. Copy the {access} key</strong> when your agent asks for it. The same one for all agents
          </p>
          {onNewKey ? (
            <Button size="sm" variant="quiet" aria-label={`New ${access} key`} disabled={disabled || busy} onClick={onNewKey}>
              New key
            </Button>
          ) : null}
        </div>
        <CopyBox key={access} label={`Copy the ${access} key`} value={() => onFetchKey(access)} busyLabel="Fetching the key…" onBusy={setBusy} disabled={disabled} {...host}>
          <span className="ck-agents__dots" aria-hidden="true">{"•".repeat(16)}</span>
        </CopyBox>
      </div>
    </>
  );
}
