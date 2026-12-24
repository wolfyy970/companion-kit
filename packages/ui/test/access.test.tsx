import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Agents, type AccessAgent, type AccessKey, type AgentsProps } from "../src/access/index";

const noop = () => undefined;
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const page = (props: Partial<AgentsProps>) =>
  renderToStaticMarkup(
    <Agents app="Notes" base="http://192.0.2.10:8090" projects={[]} agents={[]} keys={[]} onFetchKey={async () => ""} onNewKey={noop} onStopKey={noop} onSeen={noop} onForget={noop} {...props} />,
  );
const agent = (o: Partial<AccessAgent>): AccessAgent => ({
  id: "a", name: "x", runs_in: "Flow", apps: ["shop"], access: "read", key: "ro", key_since: "2026-01-01T00:00:00Z", registered_at: "2026-01-01T00:00:00Z", last_used_at: "2026-01-01T00:00:00Z", ...o,
});
const key = (o: Partial<AccessKey>): AccessKey => ({ id: "k", access: "read", holder: "x", ...o });

describe("the page Agents", () => {
  it("has the two steps and one list, and nothing to fill in or to allow", () => {
    const html = page({});
    expect(words(html)).toStartWith("Connect an agent Read Write Your agent can see everything and change nothing. 1. Copy the prompt Connect to Notes. You get READ access");
    expect(words(html)).toContain("2. Copy the key");
    expect(words(html)).toEndWith("Who has access No agent has registered yet.");
    expect(html).not.toContain("<input");
    expect(html).not.toMatch(/Allow|Refuse|Make a key/);
  });

  it("lists agents by their apps, and then every other key", () => {
    const text = words(
      page({
        now: new Date("2026-01-01T00:03:00Z"),
        projects: [{ id: "shop", name: "Shop" }, { id: "mail", name: "Mail" }, { id: "mail-2", name: "Mail" }],
        agents: [
          agent({ name: "Infra", apps: ["shop", "mail-2", "gone"], access: "write", key: "rw", purpose: "Looks after the servers", new: true }),
          agent({ id: "b", name: "lost", runs_in: "Codex, the laptop", apps: [] }),
        ],
        keys: [
          key({ id: "ro", shared: true, holder: "All agents" }),
          key({ id: "rw", shared: true, access: "write", holder: "All agents" }),
          key({ id: "1", access: "owner", holder: "Mira's Mac", last_used_at: "2026-01-01T00:00:00Z" }),
          key({ id: "2", access: "report", holder: "Nightly backup", project: "shop" }),
          key({ id: "3", access: "", holder: "billing bot", older: true, can: "Works on problems" }),
          key({ id: "4", access: "write", project: "mail", holder: "Claude", older: true }),
        ],
        ownKeyId: "1",
      }),
    );
    expect(text.slice(text.indexOf("Who has access"))).toBe(
      "Who has access Shop, Mail (mail-2), gone New Infra, in Flow Looks after the servers Write access Used 3 min ago " +
        "No app any more lost, in Codex, the laptop Read access Used 3 min ago " +
        "Mira's Mac Owner access Used 3 min ago This app " +
        "Shop Nightly backup Only sends readings Not used yet Stop " +
        "billing bot Works on problems, older key Stop " +
        "Mail (mail) Claude Write access, older key Stop",
    );
    expect(text).not.toContain("All agents Read access");
  });

  it("says when the address only works on the server's own machine", () => {
    expect(words(page({}))).not.toContain("only works");
    for (const here of ["http://127.0.0.1:8090", "http://localhost:8090", "http://[::1]:8090"]) {
      expect(words(page({ base: here }))).toContain("This address only works for agents on the server's own machine.");
    }
    expect(words(page({ base: "http://localhost.example" }))).not.toContain("only works");
  });

  it("names the key as the guide does", () => {
    expect(words(page({ app: "Shop-list 2" }))).toContain("under the name SHOP_LIST_2_KEY.");
  });
});
