import { useMemo, useState } from "react";
import { Agents, type AccessAgent, type AccessKey, type AgentAccess, type AgentsData } from "../access/index.js";
import type { ShellConnection } from "../shell/types.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Five agents and a key from before, as a server would tell of them at `now`. */
export function exampleAgents(now: number): AgentsData {
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const agent = (id: string, name: string, runs_in: string, apps: string[], access: AgentAccess, used: number, more: Partial<AccessAgent> = {}): AccessAgent => ({
    id, name, runs_in, apps, access, key: `key_${access}`, key_since: ago(20 * DAY), registered_at: ago(20 * DAY), last_used_at: ago(used), ...more,
  });
  return {
    connect: { address: "http://basil.lan:4400" },
    projects: [
      { id: "books", name: "Harbour Books" },
      { id: "shop", name: "Shop" },
      { id: "mail", name: "Mail" },
      { id: "garden", name: "Garden" },
    ],
    agents: [
      agent("agent_1", "shop-builder", "Terminal, the shop", ["shop", "mail"], "read", 0, { registered_at: ago(MINUTE), key_since: ago(MINUTE), new: true }),
      agent("agent_2", "books-lead", "Claude Code", ["books"], "read", 5 * MINUTE),
      agent("agent_3", "garden-helper", "Codex, the laptop", ["garden"], "read", 60 * MINUTE),
      agent("agent_4", "upkeep", "Terminal, upkeep", ["books", "shop"], "write", 2 * MINUTE),
      agent("agent_5", "mail-writer", "Antigravity", ["mail"], "write", 26 * 60 * MINUTE),
    ],
    keys: [
      { id: "key_read", access: "read", shared: true, holder: "All agents", made_at: ago(30 * DAY) },
      { id: "key_write", access: "write", shared: true, holder: "All agents", made_at: ago(30 * DAY) },
      { id: "key_mac", access: "owner", holder: "This Mac", made_at: ago(40 * DAY), last_used_at: ago(0) },
      { id: "key_old", access: "read", holder: "Old shared read key", older: true, made_at: ago(90 * DAY), last_used_at: ago(3 * DAY) },
    ],
    ownKeyId: "key_mac",
  };
}

/** The page Agents, with a server that is only in here: what is done to it shows. */
export function ExampleAgents({ app, connection, now }: { app: string; connection: ShellConnection; now: Date }) {
  const first = useMemo(() => exampleAgents(now.getTime()), [now]);
  const [changed, setChanged] = useState<AgentsData | null>(null);
  const data = changed ?? first;
  const keys = (change: (keys: readonly AccessKey[]) => readonly AccessKey[]) => setChanged({ ...data, keys: change(data.keys) });
  return (
    <Agents
      app={app}
      connection={connection}
      data={data}
      onFetchKey={async (access) => `example_${access}_key`}
      onNewKey={(id, changeOver) => {
        const at = new Date().toISOString();
        const stops_at = new Date(Date.now() + DAY).toISOString();
        keys((all) =>
          all.flatMap((k) => {
            if (k.id !== id) return [k];
            const next = { ...k, id: `${k.id}_new`, made_at: at };
            return changeOver ? [next, { ...k, replaced_at: at, stops_at }] : [next];
          }),
        );
      }}
      onStopKey={(id) => keys((all) => all.filter((k) => k.id !== id))}
      onSeen={() => undefined}
      onForget={(id) => setChanged({ ...data, agents: data.agents.filter((a) => a.id !== id) })}
      standsStill={(id) => (id === "agent_2" ? "2 things waiting" : undefined)}
    />
  );
}
