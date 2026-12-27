import { afterEach, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccessAgent, AccessKey, AgentsData, AgentsProps } from "../src/access/index";
import { installDOM } from "./dom.js";

const win = installDOM();
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Agents } = await import("../src/access/index");

const noop = () => undefined;
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const none: AgentsData = { connect: { address: "http://192.0.2.10:8090" }, projects: [], agents: [], keys: [] };
const view = (data: Partial<AgentsData>, props: Partial<AgentsProps> = {}) => (
  <Agents app="Notes" connection={{ state: "live", serverLabel: "server" }} data={{ ...none, ...data }} onFetchKey={async () => ""} onNewKey={noop} onStopKey={noop} onSeen={noop} onForget={noop} {...props} />
);
const page = (data: Partial<AgentsData>, props?: Partial<AgentsProps>) => renderToStaticMarkup(view(data, props));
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
        "Mira's Mac Your sign-in Owner 3 min ago This app " +
        "Shop Nightly backup Sends only Not used yet Stop " +
        "billing bot Older key, for anyone who still has it. Works on problems As before Stop " +
        "Mail (mail) Claude, older key Write Stop " +
        "Old shared read key Older key, for anyone who still has it Read Stop",
    );
  });

  it("recognizes the owner's sign-in among the app's existing keys, without renaming old agent keys", () => {
    const keys = [
      key({ id: "main", access: "owner", holder: "Server password", older: true }),
      key({ id: "reader", access: "read", holder: "Reader", older: true }),
      key({ id: "writer", access: "write", holder: "Writer", older: true }),
    ];
    const html = page({ keys, ownKeyId: "main" });
    expect(words(html)).toEndWith(
      "Server password Your sign-in Owner This app " +
        "Reader Older key, for anyone who still has it Read Stop " +
        "Writer Older key, for anyone who still has it Write Stop",
    );
    expect(html).not.toContain("Stop the key of Server password");
    expect(words(page({ keys }))).toContain("Server password Your sign-in Owner");
  });

  it("uses the signed-in id rather than guessing between owners or matching a holder's name", () => {
    const keys = ["one", "two"].map((id) => key({ id, access: "owner", holder: "Desktop", older: true }));
    expect(words(page({ keys }))).not.toContain("Your sign-in");
    expect(words(page({ keys, ownKeyId: "two" }))).toEndWith(
      "Desktop Older key, for anyone who still has it Owner Stop Desktop Your sign-in Owner This app",
    );
    expect(words(page({ keys: [keys[0]!], ownKeyId: "two" }))).not.toContain("Your sign-in");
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

let cleanup: () => void = noop;
afterEach(() => cleanup());

function show(data: Partial<AgentsData> = {}, props: Partial<AgentsProps> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  const draw = (next: Partial<AgentsData>, overrides: Partial<AgentsProps> = {}) =>
    act(() => root.render(view({ ...data, ...next }, { ...props, ...overrides })));
  draw({});
  return draw;
}

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label)!;
const press = (label: string) => act(async () => button(label).click());

describe("the access switch", () => {
  it("uses the original captions unless the app supplies its own, independently of the prompt", async () => {
    const caption = () => document.querySelector(".ck-agents__access .ck-agents__note")?.textContent;
    const draw = show({ connect: { ...none.connect, can: { read: "read all notes", write: "edit notes" } } });
    expect(caption()).toBe("Sees everything, changes nothing");
    await press("Write");
    expect(caption()).toBe("Sees everything, changes what belongs to its apps");
    draw({}, { captions: { read: "Views notes", write: "Edits notes" } });
    expect(caption()).toBe("Edits notes");
    expect(document.body.textContent).toContain("With it you can edit notes.");
    await press("Read");
    expect(caption()).toBe("Views notes");
    draw({}, { captions: { write: "Edits notes" } });
    expect(caption()).toBe("Sees everything, changes nothing");
  });
});

describe("replacing a shared key", () => {
  const now = new Date("2026-01-02T00:00:00Z");
  const hits = () => [...document.querySelectorAll(".ck-agents__hits strong")].map((e) => e.textContent);

  it("counts only agents that moved to the new key before replacing it again", async () => {
    const left = agent({ name: "left" });
    const moved = agent({ id: "b", name: "moved" });
    const replacements: unknown[] = [];
    const draw = show(
      { agents: [left, moved], keys: [key({ id: "ro", shared: true })] },
      { now, onNewKey: (id, over) => void replacements.push([id, over]) },
    );
    await press("New read key");
    expect(hits()).toEqual(["left", "moved"]);
    await act(async () => document.querySelectorAll<HTMLInputElement>(".ck-agents__choice input")[1]!.click());
    await press("Make the new key");
    expect(replacements).toEqual([["ro", false]]);

    draw({
      agents: [
        { ...left, tried: 1, tried_at: now.toISOString() },
        { ...moved, key: "next" },
        agent({ id: "c", name: "idle", key: "next", last_used_at: "2025-12-03T00:00:00Z" }),
      ],
      keys: [key({ id: "next", shared: true })],
    });
    await press("New read key");
    expect(hits()).toEqual(["moved"]);
    expect(document.querySelector(".ck-agents__new")?.textContent).toContain("This agent uses the read key now.");
    await press("Make the new key");
    expect(replacements[1]).toEqual(["next", true]);
  });

  it("falls back to access only for agents without a key id, not for a key still in changeover", async () => {
    const legacy = agent({ id: "legacy", name: "legacy" });
    Reflect.deleteProperty(legacy, "key");
    show({
      agents: [agent({}), legacy, { ...legacy, id: "writer", access: "write", name: "writer" }],
      keys: [key({ id: "ro", shared: true, replaced_at: now.toISOString() }), key({ id: "next", shared: true })],
    }, { now });
    await press("New read key");
    expect(hits()).toEqual(["legacy"]);
  });
});

describe("projects for read access", () => {
  const select = () => document.querySelector<HTMLSelectElement>(".ck-agents select");
  const input = (label: string) => [...document.querySelectorAll("label")].find((l) => l.textContent === label)!.control as HTMLInputElement;
  const type = (label: string, value: string) => act(() => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const error = () => document.querySelector('[role="alert"]')?.textContent;
  const projects = [{ id: "shop", name: "Shop" }, { id: "old", name: "Old", removing: true }];

  it("is opt-in, read only, and never creates a project while offline or without permission", async () => {
    const draw = show({ projects });
    expect(select()).toBeNull();
    expect(button("New project")).toBeUndefined();
    let calls = 0;
    const onCreateProject: AgentsProps["onCreateProject"] = async (p) => { calls++; return p; };
    draw({}, { onCreateProject });
    expect(select()?.options.length).toBe(2);
    await press("Write");
    expect(select()).toBeNull();
    expect(button("New project")).toBeUndefined();
    await press("Read");
    await press("New project");
    type("Project name", "Books");
    draw({}, { onCreateProject, connection: { state: "offline" } });
    expect(button("Create project").disabled).toBe(true);
    await press("Create project");
    await press("Cancel");
    draw({}, { onCreateProject, connection: { state: "live", readOnly: true } });
    expect(button("New project").disabled).toBe(true);
    expect(calls).toBe(0);
  });

  it("keeps the choice and access fixed during creation, then drops a removed project", async () => {
    let finish!: (p: { id: string; name: string }) => void;
    const draw = show({}, { onCreateProject: () => new Promise((resolve) => { finish = resolve; }) });
    await press("New project");
    type("Project name", "Books");
    await press("Create project");
    for (const label of ["Create project", "Write", "Copy the prompt"]) expect(button(label).disabled).toBe(true);
    const made = { id: "shelf", name: "Books" };
    await act(async () => finish(made));
    expect(select()?.value).toBe("shelf");
    draw({ projects: [made] });
    draw({ projects: [] });
    expect(select()?.value).toBe("");
    expect(document.body.textContent).not.toContain("shelf");
  });

  it("validates, keeps edits on failure, then selects the returned project before the list refreshes", async () => {
    const calls: unknown[] = [];
    const copied: string[] = [];
    const made = { id: "books", name: "Books" };
    const draw = show({ projects }, {
      onCreateProject: async (p) => {
        calls.push(p);
        if (calls.length === 1) throw new Error("That name is already taken.");
        return made;
      },
      onCopy: (s) => void copied.push(s),
    });
    await press("New project");
    await press("Create project");
    expect(error()).toContain("project name");
    expect(input("Project name").getAttribute("aria-invalid")).toBe("true");
    type("Project name", "  Book Shop  ");
    expect(input("Project ID").value).toBe("book-shop");
    type("Project ID", "-bad");
    await press("Create project");
    expect(error()).toContain("Start with a letter");
    expect(input("Project ID").getAttribute("aria-invalid")).toBe("true");
    type("Project ID", "shop");
    await press("Create project");
    expect(error()).toContain("already in the list");
    expect(calls).toEqual([]);
    type("Project ID", "books");
    await press("Create project");
    expect(error()).toBe("That name is already taken.");
    expect(input("Project name").value).toBe("  Book Shop  ");
    type("Project name", " Books ");
    await press("Create project");
    expect(calls).toEqual([{ id: "books", name: "Book Shop" }, made]);
    expect(error()).toBeUndefined();
    expect(select()?.value).toBe("books");
    expect(document.activeElement).toBe(select());
    await press("Copy the prompt");
    expect(copied[0]).toContain('Register with it for project id "books"');
    draw({ projects: [...projects, made] });
    expect(select()?.options.length).toBe(3);
    expect(select()?.value).toBe("books");
    await press("Write");
    await press("Copy the prompt");
    expect(copied[1]).not.toContain("books");
  });
});
