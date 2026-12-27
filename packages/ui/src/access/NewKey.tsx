/** A new key in the place of one that all agents have: whom it hits, and what becomes of the old one. */
import { useState } from "react";
import { Key01Icon } from "@hugeicons/core-free-icons";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { Icon } from "../primitives/Icon.js";
import { When } from "../time.js";
import type { AccessAgent } from "./Agents.js";
import type { AgentAccess } from "./ConnectAgent.js";

export interface NewKeyProps {
  app: string;
  access: AgentAccess;
  /** Only agents that used this key in the last 30 days. */
  agents: ReadonlyArray<AccessAgent & { appNames: string }>;
  standsStill?: ((agentId: string) => string | undefined) | undefined;
  now?: Date | undefined;
  pending: boolean;
  wrong: string;
  onClose: () => void;
  /** Whether the old key goes on for a day. */
  onMake: (changeOver: boolean) => void;
}

export function NewKey({ app, access, agents, standsStill, now, pending, wrong, onClose, onMake }: NewKeyProps) {
  const [changeOver, setChangeOver] = useState(true);
  const n = agents.length;
  const hears =
    n === 0
      ? `No agent has used the ${access} key in the last 30 days.`
      : n === 1
        ? `This agent uses the ${access} key now. It hears from ${app} that there is a new one, and asks you for it.`
        : `These ${n} agents use the ${access} key now. Each hears from ${app} that there is a new one, and asks you for it.`;
  const still = n === 0 ? "" : n === 1 ? ". This agent stands still until it has the new one" : `. ${n === 2 ? "Both" : `All ${n}`} stand still until they have the new one`;
  // Whoever has something waiting comes first.
  const hit = agents.map((a) => ({ ...a, waits: standsStill?.(a.id) })).sort((a, b) => Number(Boolean(b.waits)) - Number(Boolean(a.waits)));

  const choice = (over: boolean, title: string, about: string) => (
    <label className="ck-agents__choice">
      <input type="radio" className="ck-visually-hidden" name="ck-old-key" checked={changeOver === over} disabled={pending} onChange={() => setChangeOver(over)} />
      <strong>{title}</strong>
      <span>{about}</span>
    </label>
  );

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      actionId="new-key"
      icon={<Icon icon={Key01Icon} size={18} />}
      pending={pending}
      title={`New ${access} key for ${app}`}
      description={
        <div className="ck-agents__new">
          <p>
            {hears} The {access === "read" ? "write" : "read"} key stays as it is.
          </p>
          {n > 0 ? (
            <ul className="ck-agents__hits" tabIndex={0} aria-label={`Who uses the ${access} key`}>
              {hit.map((a) => (
                <li key={a.id}>
                  <strong>{a.name}</strong>
                  <When iso={a.last_used_at} {...(now ? { now } : {})} />
                  <span>{a.appNames}</span>
                  {a.waits ? <span>{a.waits}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <div role="radiogroup" aria-label="What happens to the old key" className="ck-agents__choices">
            {choice(true, "Change over without a break", "The old key works for 24 more hours")}
            {choice(false, "Stop the old key now", `If somebody else may have it${still}`)}
          </div>
          {wrong ? (
            <p className="ck-field__error" role="alert">
              {wrong}
            </p>
          ) : null}
        </div>
      }
      confirmLabel="Make the new key"
      onConfirm={() => onMake(changeOver)}
    />
  );
}
