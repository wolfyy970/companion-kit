import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Agents, type AccessAgent, type AccessKey, type AgentsData, type AgentsProps } from "../src/access/index";

const noop = () => undefined;
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const none: AgentsData = { connect: { address: "http://192.0.2.10:8090" }, projects: [], agents: [], keys: [] };
const page = (data: Partial<AgentsData>, props: Partial<AgentsProps> = {}) =>
  renderToStaticMarkup(
    <Agents app="Notes" connection={{ state: "live", serverLabel: "basil" }} data={{ ...none, ...data }} onFetchKey={async () => ""} onNewKey={noop} onStopKey={noop} onSeen={noop} onForget={noop} {...props} />,
  );
const agent = (o: Partial<AccessAgent>): AccessAgent => ({
  id: "a", name: "x", runs_in: "Terminal", apps: ["shop"], access: "read", key: "ro", key_since: "2026-01-01T00:00:00Z", registered_at: "2026-01-01T00:00:00Z", last_used_at: "2026-01-01T00:00:00Z", ...o,
});
const key = (o: Partial<AccessKey>): AccessKey => ({ id: "k", access: "read", holder: "x", ...o });

describe("the page Agents", () => {
  it("has the two steps and one list, in the words of the drawing, and nothing to fill in or to allow", () => {
    const html = page({});
    expect(words(html)).toStartWith(
      "Connect an agent Read Write Sees everything, changes nothing 1. Copy the prompt and give it to your agent " +
        "You get READ access to Notes. With it you can see everything and change nothing. " +
        "Open http://192.0.2.10:8090/llms.txt first. Then ask me for the key through your form for secrets, never in the chat. Register with it: which app or apps you work on, and who you are. Then tell me which access you have. " +
        "2. Copy the read key when your agent asks for it. The same one for all agents",
    );
    expect(words(html)).toEndWith("Who has access No agent has registered yet.");
    expect(html).not.toContain("<input");
    expect(html).not.toMatch(/Allow|Refuse|Make a key/);
  });

  it("lists read and then write, in each whoever was there last, and then every other key", () => {
    const text = words(
      page(
        {
          projects: [{ id: "shop", name: "Shop" }, { id: "mail", name: "Mail" }, { id: "mail-2", name: "Mail" }],
          agents: [
            agent({ name: "Infra", apps: ["shop", "mail-2", "gone"], access: "write", key: "rw", last_used_at: "2026-01-01T00:02:00Z" }),
            agent({ id: "b", name: "lost", runs_in: "Codex, the laptop", apps: [] }),
            agent({ id: "c", name: "newest", last_used_at: "2026-01-01T00:03:00Z", new: true }),
          ],
          keys: [
            key({ id: "ro", shared: true, holder: "All agents" }),
            key({ id: "rw", shared: true, access: "write", holder: "All agents" }),
            key({ id: "1", access: "owner", holder: "Mira's Mac", last_used_at: "2026-01-01T00:00:00Z" }),
            key({ id: "2", access: "report", holder: "Nightly backup", project: "shop" }),
            key({ id: "3", access: "", holder: "billing bot", older: true, can: "Works on problems" }),
            key({ id: "4", access: "write", project: "mail", holder: "Claude", older: true }),
            key({ id: "5", access: "read", holder: "Old shared read key", older: true }),
          ],
          ownKeyId: "1",
        },
        { now: new Date("2026-01-01T00:03:00Z") },
      ),
    );
    expect(text.slice(text.indexOf("Who has access"))).toBe(
      "Who has access Shop New newest, in Terminal Read just now " +
        "No app any more lost, in Codex, the laptop Read 3 min ago " +
        "Shop, Mail (mail-2), gone Infra, in Terminal Write 1 min ago " +
        "Mira's Mac Owner 3 min ago This app " +
        "Shop Nightly backup Sends only Not used yet Stop " +
        "billing bot Older key, for anyone who still has it. Works on problems As before Stop " +
        "Mail (mail) Claude, older key Write Stop " +
        "Old shared read key Older key, for anyone who still has it Read Stop",
    );
  });

  it("says when the address only works on the server's own machine", () => {
    const at = (address: string) => words(page({ connect: { address } }));
    expect(words(page({}))).not.toContain("only works");
    for (const here of ["http://127.0.0.1:8090", "http://localhost:8090", "http://[::1]:8090"]) {
      expect(at(here)).toContain("This address only works for agents on the server's own machine.");
    }
    expect(at("http://localhost.example")).not.toContain("only works");
  });

  it("stays while the server is away, to be read, with the prompt to copy and nothing else to press", () => {
    const some = { agents: [agent({})], keys: [key({ id: "ro", shared: true }), key({ id: "old", holder: "Codex", older: true })] };
    const buttons = (html: string) => [...html.matchAll(/<button[^>]*>/g)].map(([b]) => `${/aria-label="([^"]*)"/.exec(b)?.[1] ?? "?"}${/ disabled=""/.test(b) ? " (off)" : ""}`).filter((b) => !b.startsWith("?"));
    const away = page(some, { connection: { state: "offline", serverLabel: "basil" } });
    expect(words(away)).toStartWith("Nothing can be changed here until basil answers again. Connect an agent");
    expect(words(away)).toContain("x, in Terminal");
    expect(buttons(away)).toEqual(["Copy the prompt", "New read key (off)", "Copy the read key (off)", "Take x off the list (off)", "Stop the key of Codex (off)"]);
    const looking = page(some, { connection: { state: "live", readOnly: true } });
    expect(words(looking)).toStartWith("This app may only look, so nothing can be changed here.");
    expect(buttons(looking).filter((b) => !b.endsWith("(off)"))).toEqual(["Copy the prompt"]);
  });

  it("says what is so when there is nothing to show", () => {
    const why = (data: AgentsProps["data"], state: "live" | "offline" = "live") => words(page({}, { data, connection: { state, serverLabel: "basil" } }));
    expect(why("older-server")).toBe("Notes on basil has to be updated first Its program is older than this page, and has no keys for all agents yet. The keys your agents have go on working.");
    expect(why(null, "offline")).toBe("There is nothing to show until basil answers for the first time.");
    expect(why(new Error("This needs OWNER access. You have READ access to Notes."))).toBe("The agents couldn't be read This needs OWNER access. You have READ access to Notes.");
    expect(page({}, { data: null })).toContain('aria-label="Loading"');
  });
});
