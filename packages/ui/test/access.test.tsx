import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AccessRequests, ConnectAgent, ProjectKeys, type AccessKey, type AccessRequest, type ConnectAgentProps } from "../src/access/index";

const noop = () => undefined;
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const ask = (o: Partial<AccessRequest>): AccessRequest => ({
  id: "req_1", phrase: "amber-cedar-41", access: "write", project: "shop", project_name: "Shop", holder: "Claude on Mira's laptop", ...o,
});
const requests = (o: Partial<AccessRequest>) => words(renderToStaticMarkup(<AccessRequests app="Notes" requests={[ask(o)]} onAnswer={noop} />));

describe("who may use the server", () => {
  it("says who asks, for what, and shows the phrase to compare", () => {
    expect(requests({})).toBe(
      "Shop wants to set up Notes Says it is Claude on Mira's laptop. Write access lets it see everything, and change what belongs to Shop. " +
        "Did your agent give you this phrase? amber-cedar-41 Allow Read access Refuse",
    );
    const read = requests({ access: "read" });
    expect(read).toContain("Read access lets it see everything, and change nothing.");
    expect(read).toEndWith("amber-cedar-41 Allow Refuse");
    const owner = requests({ access: "owner", project: "", project_name: "" });
    expect(owner).toContain("Claude on Mira's laptop wants to sign in to Notes");
    expect(owner).toContain("Allow it only if this is your own device.");
    expect(owner).not.toContain("Read access");
  });

  it("shows the id of a project only when another has the same name", () => {
    const same = requests({ project: "shop-2", same_name: true });
    expect(same).toContain("Shop (shop-2) wants to set up Notes");
    expect(same).toContain("change what belongs to Shop (shop-2).");
    expect(requests({ project: "shop-2" })).not.toContain("shop-2");

    const projects = [{ id: "shop", name: "Shop" }, { id: "shop-2", name: "Shop" }, { id: "post", name: "Mail" }];
    const html = renderToStaticMarkup(
      <ProjectKeys
        projects={projects}
        keys={[{ id: "1", access: "write", project: "shop-2", holder: "Claude" }]}
        holds={() => ""}
        removing={() => ""}
        onRemoveKey={noop}
        onRemoveProject={noop}
      />,
    );
    expect(html).toContain('aria-label="Shop (shop)"');
    expect(words(html)).toContain("Shop (shop-2) Remove project Claude Write access to Shop (shop-2)");
    expect(words(html)).toContain("Mail Remove project");
    expect(html).not.toContain("post");
  });

  it("shows nothing when nobody is waiting", () => {
    expect(renderToStaticMarkup(<AccessRequests app="Notes" requests={[]} onAnswer={noop} />)).toBe("");
  });

  it("lists every key under who it belongs to, in the same words", () => {
    const key = (o: Partial<AccessKey>): AccessKey => ({ id: "k", access: "read", holder: "x", ...o });
    const html = renderToStaticMarkup(
      <ProjectKeys
        projects={[{ id: "shop", name: "Shop" }, { id: "mail", name: "Mail" }, { id: "till", name: "Till" }]}
        keys={[
          key({ id: "1", access: "write", project: "shop", holder: "Claude" }),
          key({ id: "2", access: "read", project: "shop", holder: "Codex" }),
          key({ id: "3", access: "report", project: "shop", holder: "Nightly backup" }),
          key({ id: "4", access: "owner", holder: "Mira's Mac" }),
          key({ id: "5", access: "", holder: "billing bot", older: true, can: "Works on problems" }),
          key({ id: "6", access: "report", holder: "Disk check" }),
          key({ id: "7", access: "report", project: "gone", holder: "Left over" }),
          key({ id: "8", access: "write", project: "till", holder: "Its first key", older: true, can: "Write access to Till" }),
        ]}
        ownKeyId="4"
        holds={(id) => (id === "shop" ? "1 website" : "Nothing yet")}
        removing={() => "Its history stays."}
        onRemoveKey={noop}
        onRemoveProject={noop}
      />,
    );
    const text = words(html);
    expect(text).toContain("Shop 1 website Remove project Claude Write access to Shop Not used yet Remove Codex Read access Not used yet Remove Nightly backup Only sends readings");
    expect(text).toContain("Mail Nothing yet Remove project No keys. Its agent can ask again.");
    // A key from before this that belongs to a project is one of the project's.
    expect(text).toContain("Till Nothing yet Remove project Its first key Write access to Till Remove Yours");
    expect(text).toContain("Yours Mira's Mac Owner access Not used yet This app Disk check Only sends readings Not used yet Remove Left over Only sends readings Not used yet Remove Older keys billing bot Works on problems Remove");
    expect(html).not.toContain('aria-label="Remove Mira');
  });

  it("has a prompt for read and one for write, each with its own access and no key", () => {
    const prompts = (props: Partial<ConnectAgentProps>) => {
      const html = renderToStaticMarkup(<ConnectAgent app="Notes" base="http://192.0.2.10:8090/" {...props} />);
      return { text: words(html), said: [...html.matchAll(/<code[^>]*>(.*?)<\/code>/gs)].map((m) => m[1]!.replace(/&#x27;/g, "'")) };
    };
    const { text, said } = prompts({ can: { read: "read every note and change none", write: "read every note, and write your project's" } });
    expect(text).toContain("Read access Your agent can read every note and change none. Copy prompt for read");
    expect(text).toContain("Write access Your agent can read every note, and write your project's. Copy prompt for write");
    expect(said).toEqual([
      "Get READ access to Notes for this project. With it you can read every note and change none.\n\n" +
        "Open http://192.0.2.10:8090/llms.txt first. It says how to ask for a key of your own. Ask for read access, and I allow it in Notes. " +
        "Don't ask for write access: you aren't meant to change anything there. Never put a key in this chat.\n\n" +
        "When you have the key, tell me which access Notes says it has. If you can't open that address, stop and tell me why.",
      "Get WRITE access to Notes for this project. With it you can read every note, and write your project's.\n\n" +
        "Open http://192.0.2.10:8090/llms.txt first. It says how to ask for a key of your own. Ask for write access, and I allow it in Notes. " +
        "Never put a key in this chat.\n\n" +
        "When you have the key, tell me which access Notes says it has, and then set this project up there as that page says. If you can't open that address, stop and tell me why.",
    ]);
    // A server from before this doesn't say what each access means there.
    expect(prompts({}).said[0]).toContain("With it you can see everything and change nothing.");
  });

  it("says when the address only works on the server's own machine", () => {
    const say = (base: string) => words(renderToStaticMarkup(<ConnectAgent app="Notes" base={base} />));
    expect(say("http://192.0.2.10:8090")).not.toContain("only works");
    for (const here of ["http://127.0.0.1:8090", "http://localhost:8090", "http://[::1]:8090"]) {
      expect(say(here)).toContain("This address only works for agents on the server's own machine.");
    }
    expect(say("http://localhost.example")).not.toContain("only works");
  });
});
