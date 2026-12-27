import { afterEach, describe, expect, it } from "bun:test";
import { installDOM } from "./dom.js";
import type { OpenAction, OpenView } from "../src/open/types.js";
import type { PermissionView } from "../src/permissions/types.js";

const page = installDOM();

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FirstScreen, shellConnection } = await import("../src/open/index.js");

const attic = { id: "http://attic.local:4400", name: "attic", address: "attic.local" };
const basil = { id: "http://basil.lan:4400", name: "basil", address: "basil.lan" };
const office = { id: "http://office.lan:4400", name: "office", address: "office.lan" };
const mac = { id: "mac", label: "Use this Mac", about: "Keep notes on this Mac.", button: "Set up" };
const base: OpenView = { at: "choosing", server: null, trying: false, problem: null, open: null, back: false, found: [], search: "looking", ways: [] };

let clean = () => {};
afterEach(() => clean());

async function show(first: Partial<OpenView>, children?: React.ReactNode, props: { secretLabel?: string } = {}) {
  const actions: OpenAction[] = [];
  const holder = document.createElement("div");
  document.body.append(holder);
  const root = createRoot(holder);
  let view: OpenView = { ...base, ...first };
  const draw = (next: Partial<OpenView> = {}) =>
    act(async () => {
      view = { ...view, ...next };
      root.render(
        <FirstScreen {...props} app="Notes" mark="N" view={view} onAction={(a) => actions.push(a)}>
          {children}
        </FirstScreen>,
      );
    });
  clean = () => {
    act(() => root.unmount());
    holder.remove();
  };
  await draw();
  const text = () => (holder.querySelector("main")?.textContent ?? holder.textContent ?? "").replace(/\s+/g, " ").trim();
  const button = (label: string) => {
    const found = [...holder.querySelectorAll("button")].filter((b) => !b.closest("[hidden]") && (b.getAttribute("aria-label") ?? b.textContent) === label);
    expect([label, found.length]).toEqual([label, 1]);
    return found[0]!;
  };
  const press = (label: string) => act(async () => button(label).click());
  const field = (label: string) => {
    const id = [...holder.querySelectorAll("label")].find((l) => l.textContent === label)?.getAttribute("for");
    return holder.querySelector<HTMLInputElement>(`#${id}`)!;
  };
  const type = (label: string, value: string) =>
    act(async () => {
      const input = field(label);
      Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new page.Event("input", { bubbles: true }) as unknown as Event);
    });
  const submit = (label: string) => act(async () => field(label).form!.dispatchEvent(new page.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event));
  const rows = () => [...holder.querySelectorAll("li strong")].map((s) => s.textContent);
  const heard = () => holder.querySelector("[aria-live]")?.textContent ?? "";
  return { holder, actions, draw, text, button, press, field, type, submit, rows, heard };
}

describe("choosing a server", () => {
  it("looks, and offers an address and this Mac from the start", async () => {
    const s = await show({ ways: [mac] });
    expect(s.text()).toBe("NOpen NotesOn your networkLooking…Enter an addressUse this MacKeep notes on this Mac.Set up");
    await s.press("Set up: Use this Mac");
    expect(s.actions).toEqual([{ do: "way", way: "mac" }]);
  });

  it("gives each server a button of its own that names it", async () => {
    const s = await show({ search: "done", found: [attic, { ...basil, name: "attic" }] });
    await s.press("Connect to attic, basil.lan");
    expect(s.actions).toEqual([{ do: "connect", server: basil.id }]);
    expect(s.holder.querySelectorAll(".ck-btn--primary")).toHaveLength(0);
    await s.draw({ found: [attic] });
    expect(s.holder.querySelectorAll(".ck-btn--primary")).toHaveLength(1);
  });

  it("opens the address field when nothing is found, and says when it couldn't look", async () => {
    const s = await show({ search: "done" });
    expect(s.text()).toContain("No Notes found yet. Still looking.");
    await s.type("Enter an address", "attic.local");
    await s.submit("Enter an address");
    expect(s.actions).toEqual([{ do: "address", address: "attic.local" }]);
    await s.draw({ search: "failed" });
    expect(s.text()).toContain("Couldn't look on your network. Trying again.");
    // It stays, with what was typed, when a server turns up after all.
    await s.draw({ search: "done", found: [attic] });
    expect(s.field("Enter an address").value).toBe("attic.local");
  });

  it("says what went wrong beside the server or the address it is about", async () => {
    const s = await show({ search: "done", found: [attic, basil], server: basil, trying: true });
    expect(s.button("Connect to basil, basil.lan").disabled).toBe(true);
    expect(s.button("Connect to attic, attic.local").disabled).toBe(false);
    await s.draw({ trying: false, problem: "no-answer" });
    expect(s.holder.querySelectorAll("li")[1]!.textContent).toContain("It doesn't answer.");
    await s.draw({ server: office, problem: "not-it" });
    expect(s.holder.querySelector("form")!.textContent).toContain("There's no Notes at this address.");
    await s.draw({ server: null, problem: "plain-http" });
    expect(s.holder.querySelector("form")!.textContent).toContain("Use https:// for an address outside your network.");
  });

  it("shows the address that was used until now and why it isn't opened, to be corrected", async () => {
    const s = await show({ search: "done", found: [attic], problem: "plain-http", unused: "http://notes.example.com:4400" });
    expect(s.field("Enter an address").value).toBe("http://notes.example.com:4400");
    expect(s.holder.querySelector("form")!.textContent).toContain("Notes used this address until now. It has to start with https:// outside your network.");
    await s.type("Enter an address", "https://notes.example.com");
    await s.submit("Enter an address");
    expect(s.actions).toEqual([{ do: "address", address: "https://notes.example.com" }]);
    await s.draw({ problem: "no-answer", unused: undefined as never, server: { id: "https://notes.example.com", name: "notes", address: "https://notes.example.com" } });
    expect(s.holder.querySelector("form [role=alert]")!.textContent).toBe("It doesn't answer. Check that it's on, then try again.");
    expect(s.field("Enter an address").value).toBe("https://notes.example.com");
  });

  it("keeps the room of what was said, so the button under it doesn't move when it is pressed", async () => {
    const s = await show({ search: "done", found: [attic, basil], server: attic, problem: "no-answer" });
    const line = () => s.holder.querySelectorAll("li")[0]!.querySelector("[role=alert]")!;
    expect(line().textContent).toContain("It doesn't answer.");
    await s.draw({ server: basil, trying: true, problem: null });
    expect(line().hasAttribute("data-past")).toBe(false);
    await s.draw({ server: attic });
    expect(line().hasAttribute("data-past")).toBe(true);
    await s.draw({ trying: false, problem: "trouble" });
    expect(line().textContent).toContain("Notes has a problem there.");
  });

  it("leaves the keyboard where it was when a server didn't open", async () => {
    const s = await show({ search: "done", found: [attic, basil] });
    s.button("Connect to basil, basil.lan").focus();
    await s.draw({ server: basil, trying: true });
    // A browser takes the focus from a button that can't be pressed.
    (document.activeElement as HTMLElement).blur();
    await s.draw({ trying: false, problem: "no-answer" });
    expect(document.activeElement).toBe(s.button("Connect to basil, basil.lan"));
    // To another page of the screen it goes along to the heading.
    await s.draw({ server: basil, trying: true });
    (document.activeElement as HTMLElement).blur();
    await s.draw({ at: "away", trying: false });
    expect(document.activeElement?.tagName).toBe("H1");
  });

  it("moves nothing under the pointer or the focus, and says that there is more", async () => {
    const s = await show({ search: "done", found: [attic], ways: [mac] });
    const below = s.holder.querySelector(".ck-first__below")!;
    const over = (type: string) => act(async () => void below.dispatchEvent(new page.MouseEvent(type, { bubbles: true, relatedTarget: null }) as unknown as Event));
    await over("pointerover");
    await s.draw({ found: [attic, basil] });
    expect(s.rows()).toEqual(["attic"]);
    expect(s.text()).toContain("Show 1 more");
    await over("pointerout");
    expect(s.rows()).toEqual(["attic", "basil"]);

    await s.press("Enter an address");
    await act(async () => s.field("Enter an address").focus());
    await s.draw({ found: [attic, basil, office] });
    expect(s.rows()).toEqual(["attic", "basil"]);
    await s.press("Show 1 more");
    expect(s.rows()).toEqual(["attic", "basil", "office"]);
  });

  it("tells a screen reader each server once, and nothing when only another search went by", async () => {
    const s = await show({});
    expect(s.heard()).toBe("");
    await s.draw({ search: "done" });
    expect(s.heard()).toBe("No Notes found yet.");
    await s.draw({ found: [attic] });
    expect(s.heard()).toBe("Found attic, attic.local.");
    await s.draw({ found: [{ ...attic }], search: "failed" });
    await s.draw({ found: [{ ...attic, quiet: true }], search: "done" });
    expect(s.heard()).toBe("Found attic, attic.local.");
    await s.draw({ found: [attic, basil] });
    expect(s.heard()).toBe("Found basil, basil.lan.");
  });

  it("shows a confirmed refusal and hides it on Allow even while the address field holds the list still", async () => {
    const s = await show({});
    await s.draw({ search: "blocked" });
    expect(s.heard()).toContain("System Settings");
    await act(async () => s.field("Enter an address").focus());
    await s.draw({ search: "looking" });
    expect(s.holder.querySelector(".ck-permission__past .ck-permission")).not.toBeNull(); // Its room stays.
    expect(s.heard()).toBe("");
    await s.draw({ search: "done", found: [attic] });
    expect(s.text()).toContain("Show 1 more");
    await s.press("Show 1 more");
    expect(s.text()).not.toContain("System Settings");
    expect(s.rows()).toEqual(["attic"]);
  });

  it("says that macOS doesn't allow it to look, and where to allow it, with a server on the list and without", async () => {
    const words = "macOS blocks NotesmacOS doesn't let Notes look for servers on your network.To fix itTurn on Local Network for Notes in System Settings.Without itNotes can't reach servers on your network.Open System Settings";
    const s = await show({ search: "blocked" });
    expect(s.text()).toContain(words);
    expect(s.text()).not.toContain("Still looking");
    s.field("Enter an address"); // That still works, so it is there at once.
    expect(s.heard()).toBe("macOS blocks Notes. Turn on Local Network for Notes in System Settings.");
    await s.press("Open System Settings");
    expect(s.actions).toEqual([{ do: "open-settings" }]);
    await s.draw({ found: [attic] });
    expect(s.rows()).toEqual(["attic"]);
    expect(s.text()).toContain(words);
    expect(s.heard()).toBe("Found attic, attic.local.");
    await s.draw({ search: "done" });
    expect(s.text()).not.toContain("macOS");
  });
});

describe("Local Network", () => {
  const network = (state: PermissionView["state"], more: Partial<PermissionView> = {}): PermissionView => ({ id: "local-network", state, opens: "privacy", pageName: "Local Network", add: "asks", needsRestart: false, ...more });
  const focus = (type: "focus" | "blur") => act(async () => void window.dispatchEvent(new Event(type)));

  it("is asked for by a press before the very first search, and an address still opens without one", async () => {
    const s = await show({ search: "before", permission: network("before"), ways: [mac] });
    expect(s.text()).toBe(
      "NOpen NotesNotes looks for its server on your network. macOS asks you about that once. Choose Allow.Without itNotes can't reach servers on your network.Find my serverEnter an addressUse this MacKeep notes on this Mac.Set up",
    );
    expect(s.heard()).toBe("");
    await s.press("Find my server");
    expect(s.actions).toEqual([{ do: "find" }]);
    await s.draw({ search: "looking", permission: undefined });
    expect(s.text()).toContain("On your networkLooking…");
    s.button("Enter an address");
  });

  it("blocked for a saved server is said in place of no answer, with the way to System Settings", async () => {
    const s = await show({ at: "away", server: attic, problem: "blocked", permission: network("denied") });
    expect(s.text()).toBe(
      "NmacOS blocks NotesYour server may be fine. macOS doesn't let Notes use your network, so it can't reach attic.To fix itTurn on Local Network for Notes in System Settings.Without itNotes can't reach servers on your network.Open System SettingsChoose another",
    );
    await s.press("Open System Settings");
    await s.draw({ permission: network("waiting", { waitsFor: "settings", add: "plus" }) });
    expect(s.text()).toBe(
      "NTurn on Local NetworkSystem Settings is open at Privacy & Security.Scroll down and click Local Network.Turn on Notes.Not in the list? Click + and choose Notes.Notes connects by itself once it's on.Open System Settings againChoose another",
    );
    await s.press("Open System Settings again");
    await s.press("Choose another");
    expect(s.actions).toEqual([{ do: "open-settings" }, { do: "open-settings" }, { do: "choose" }]);
  });

  it("has a card also from a connection that says nothing about the permission", async () => {
    const s = await show({ at: "away", server: attic, problem: "blocked" });
    expect(s.text()).toContain("macOS blocks Notes");
    s.button("Open System Settings");
  });

  it("H4: tells when the window gets the focus and when it loses it, also to a question that was there first", async () => {
    const s = await show({ at: "opening", server: attic, trying: true });
    await focus("blur");
    await focus("focus");
    expect(s.actions).toEqual([{ do: "look-away" }, { do: "look" }]);
    clean();
    await focus("focus");
    expect(s.actions).toHaveLength(2);
    const { hasFocus } = document;
    document.hasFocus = () => false;
    try {
      expect((await show({ at: "opening", server: attic, trying: true })).actions).toEqual([{ do: "look-away" }]);
    } finally {
      document.hasFocus = hasFocus;
    }
  });

  it("recovers focus on pointer or keyboard interaction when a web view misses window.focus", async () => {
    const s = await show({ at: "opening", server: attic, trying: true });
    await focus("blur");
    expect(s.actions).toEqual([{ do: "look-away" }]);
    await act(async () => {
      window.dispatchEvent(new Event("pointerdown"));
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(s.actions).toEqual([{ do: "look-away" }, { do: "look" }]);
  });

  it("H4: says what the connection says at once, with the focus just back", async () => {
    const s = await show({ at: "opening", server: attic, trying: true });
    await focus("blur");
    await focus("focus");
    await s.draw({ at: "away", trying: false, problem: "blocked", permission: network("denied") });
    expect(s.text()).toContain("macOS blocks Notes");
  });

  it("M2: once it is on, nothing beside an address says any more that macOS blocks it", async () => {
    const s = await show({ search: "blocked", server: office, problem: "blocked", permission: network("denied") });
    const alert = () => s.holder.querySelector("[role=alert]")!;
    expect(alert().textContent).toContain("macOS blocks Notes, so it can't tell whether this answers.");
    expect(alert().hasAttribute("data-past")).toBe(false);
    await s.draw({ search: "looking", problem: null, permission: network("granted") });
    expect(s.text()).toContain("Local Network is on.");
    expect(alert().hasAttribute("data-past")).toBe(true); // Out of sight, and its room stays.
    expect(s.field("Enter an address").getAttribute("aria-describedby")).toBeNull();
  });

  it("H5.4: a server on this Mac is there above the first search", async () => {
    const here = { id: "http://localhost:4400", name: "localhost", address: "localhost" };
    const s = await show({ search: "before", permission: network("before"), found: [here] });
    expect(s.text()).toContain("NOpen NotesFound alreadylocalhostlocalhostConnectNotes looks for its server");
    expect([...s.holder.querySelectorAll(".ck-btn--primary")].map((b) => b.textContent)).toEqual(["Find my server"]);
    await s.press("Connect to localhost, localhost");
    expect(s.actions).toEqual([{ do: "connect", server: here.id }]);
  });

  it("says that it is on, above what was found", async () => {
    const s = await show({ search: "done", found: [attic], permission: network("granted") });
    expect(s.text()).toContain("On your networkLocal Network is on.attic");
  });

  it("is said in the shell too, where the button leads to System Settings and not to another try", async () => {
    const actions: OpenAction[] = [];
    const say = (view: Partial<OpenView>) => shellConnection({ app: "Notes", view: { ...base, at: "away", server: attic, open: { server: attic, turn: 1 }, ...view }, onAction: (a) => actions.push(a) });
    const denied = say({ problem: "blocked", permission: network("denied") });
    expect(denied).toMatchObject({ state: "offline", problem: "macOS blocks Notes." });
    denied.onOpenSystemSettings!();
    expect(actions).toEqual([{ do: "open-settings" }]);
    expect(say({ problem: "blocked", permission: network("waiting", { waitsFor: "settings" }) }).problem).toBe("Turn on Local Network for Notes in System Settings.");
    const down = say({ problem: "no-answer" });
    expect(down.problem).toBeUndefined();
    expect(down.onOpenSystemSettings).toBeUndefined();
    expect(say({ problem: "no-network" }).problem).toBe("This Mac isn't on a network.");
  });

  it("without a network blames nobody", async () => {
    const s = await show({ at: "away", server: attic, problem: "no-network" });
    expect(s.text()).toBe("NCan't reach atticThis Mac isn't on a network. Notes opens by itself when it's back on one.Try againChoose another");
  });
});

describe("saved connections", () => {
  const saved = [
    { id: "http://attic.local:4400", name: "The attic", address: "attic.local", kind: "server" as const },
    { id: "mac", name: "This Mac", address: "This Mac", kind: "way" as const },
  ];

  it("are offered on the choosing screen, one press opens one again", async () => {
    const s = await show({ search: "done", saved });
    expect(s.text()).toContain("Saved connections");
    expect(s.rows().slice(0, 2)).toEqual(["The attic", "This Mac"]);
    await s.press("Open This Mac");
    expect(s.actions).toEqual([{ do: "switch", id: "mac" }]);
    await s.press("Open The attic");
    expect(s.actions).toEqual([{ do: "switch", id: "mac" }, { do: "switch", id: "http://attic.local:4400" }]);
  });

  it("are not there when none is kept, nor on the screens that are not the list", async () => {
    const none = await show({ search: "done" });
    expect(none.text()).not.toContain("Saved connections");
    expect(none.field("Enter an address")).toBeTruthy();
    const key = await show({ at: "key", server: attic, back: true, saved });
    expect(key.text()).not.toContain("Saved connections");
    const away = await show({ at: "away", server: attic, problem: "no-answer", saved });
    expect(away.text()).not.toContain("Saved connections");
  });

  it("go through shellConnection as saved, with the callbacks for switch, rename and forget", async () => {
    const actions: OpenAction[] = [];
    const opening = { app: "Notes", view: { ...base, at: "in" as const, server: attic, open: { server: attic, turn: 1 }, saved } as OpenView, onAction: (a: OpenAction) => actions.push(a) };
    const shell = shellConnection(opening);
    expect(shell.saved).toEqual([
      { id: "http://attic.local:4400", name: "The attic", address: "attic.local", kind: "server" },
      { id: "mac", name: "This Mac", kind: "way" },
    ]);
    shell.onSwitch!("mac");
    shell.onRename!("http://attic.local:4400", "Attic notes");
    shell.onForget!("mac");
    expect(actions).toEqual([{ do: "switch", id: "mac" }, { do: "rename", id: "http://attic.local:4400", name: "Attic notes" }, { do: "forget", id: "mac" }]);
    // Nothing saved: no switcher at all.
    expect(shellConnection({ app: "Notes", view: { ...base, at: "in", server: attic, open: { server: attic, turn: 1 }, saved: [] } as OpenView, onAction: () => undefined }).saved).toBeUndefined();
  });
});

describe("the access key", () => {
  it("is asked for beside the server it is for, and sent with its name", async () => {
    const s = await show({ at: "key", server: attic, back: true });
    expect(s.text()).toBe("NOpen Notesatticattic.localBackAccess keyConnectMake one in Notes on another device, under Settings, Agents.");
    expect(document.activeElement).toBe(s.field("Access key"));
    expect(s.field("Access key").type).toBe("password");
    await s.type("Access key", "key-a");
    await s.submit("Access key");
    expect(s.actions).toEqual([{ do: "key", server: attic.id, key: "key-a" }]);
  });

  for (const [props, label, noun] of [[{}, "Access key", "access key"], [{ secretLabel: "Password" }, "Password", "password"]] as const) {
    it(`uses ${label} for the field, refusals and Keychain errors`, async () => {
      const s = await show({ at: "key", server: attic }, undefined, props);
      expect(s.field(label).id).toBe("ck-first-key");
      const alert = () => s.holder.querySelector("[role=alert]")?.textContent;
      await s.draw({ problem: "wrong-key" });
      expect(alert()).toBe(`This ${noun} doesn't work. Check it and try again.`);
      await s.draw({ problem: "too-little" });
      expect(alert()).toBe(`This ${noun} works, but doesn't allow enough. Use one with more access.`);
      await s.draw({ problem: "taken-back" });
      expect(alert()).toBe(`The ${noun} for attic no longer works. Paste a new one.`);
      await s.draw({ problem: "not-kept" });
      expect(alert()).toBe(`This ${noun} works, but the Keychain didn't take it. Unlock it, then try again.`);
      const locked = `The Keychain didn't give the ${noun} for attic. Unlock it, then try again.`;
      await s.draw({ at: "choosing", found: [attic], problem: "keychain" });
      expect(alert()).toBe(locked);
      await s.draw({ at: "away" });
      expect(s.text()).toContain(locked);
    });
  }

  it("is dropped when the server changes, or the person goes back", async () => {
    const s = await show({ at: "key", server: attic, back: true });
    await s.type("Access key", "key-a");
    await s.draw({ server: basil });
    expect(s.field("Access key").value).toBe("");
    await s.type("Access key", "key-b");
    await s.press("Back");
    await s.draw({ at: "choosing" });
    await s.draw({ at: "key" });
    expect(s.field("Access key").value).toBe("");
  });

  it("wrong, too little, taken back and no answer are said in different words", async () => {
    const s = await show({ at: "key", server: attic });
    const said = new Set<string>();
    for (const problem of ["wrong-key", "too-little", "taken-back", "no-answer", "trouble", "not-kept"] as const) {
      await s.draw({ problem });
      said.add(s.holder.querySelector("[role=alert]")!.textContent!);
      expect(s.field("Access key").getAttribute("aria-invalid")).toBe("true");
    }
    expect(said.size).toBe(6);
  });
});

describe("a server that is away", () => {
  it("is named, with when it last answered", async () => {
    const answeredAt = new Date(Date.now() - 8 * 60_000).toISOString();
    const s = await show({ at: "away", server: attic, problem: "no-answer", answeredAt });
    expect(s.text()).toBe("NCan't reach atticNotes on attic.local doesn't answer. It opens by itself when it's back. It last answered 8 min ago.Try againChoose another");
    await s.press("Try again");
    await s.press("Choose another");
    expect(s.actions).toEqual([{ do: "again" }, { do: "choose" }]);
    await s.draw({ answeredAt: undefined as never });
    expect(s.text()).not.toContain("last answered");
  });
});

function Counter() {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 1)}>{`Pressed ${n}`}</button>;
}

describe("the app itself", () => {
  const open = { server: attic, turn: 1 };

  it("goes on as it was while its server is away or another one is looked for", async () => {
    const s = await show({ at: "in", server: attic, open }, <Counter />);
    await s.press("Pressed 0");
    await s.draw({ at: "away", problem: "no-answer" });
    // Nothing is said here: that is the shell's.
    expect(s.holder.textContent).toBe("Pressed 1");
    s.button("Pressed 1").focus();
    await s.draw({ at: "choosing", back: true, server: null, problem: null });
    expect(s.holder.querySelector("[hidden]")!.textContent).toBe("Pressed 1");
    // Whoever uses the keyboard goes on from its heading.
    expect(document.activeElement?.tagName).toBe("H1");
    await s.press("Back");
    await s.draw({ at: "in" });
    s.button("Pressed 1");
    expect(s.holder.querySelector("main")).toBeNull();
    expect(s.holder.textContent).toBe("Pressed 1");
  });

  it("is gone when the key is refused, and starts anew with another server", async () => {
    const s = await show({ at: "in", server: attic, open }, <Counter />);
    await s.press("Pressed 0");
    await s.draw({ at: "key", problem: "taken-back", open: null });
    expect(s.holder.textContent).not.toContain("Pressed");
    expect(s.text()).toContain("The access key for attic no longer works. Paste a new one.");
    await s.draw({ at: "in", problem: null, server: basil, open: { server: basil, turn: 5 } });
    s.button("Pressed 0");
  });
});

describe("the shell of the app", () => {
  const open = { server: attic, turn: 1 };
  const view: OpenView = { ...base, at: "in", server: attic, open };
  const say = (more: Partial<OpenView> = {}) => shellConnection({ app: "Notes", view: { ...view, ...more }, onAction: () => {} });

  it("is told where the app is, and only what is wrong when something is", () => {
    expect(say()).toMatchObject({ state: "live", serverLabel: "attic", address: "attic.local", unencrypted: true });
    // One request that failed is looked into first.
    expect(say({ trying: true, answeredAt: "2026-12-24T09:41:00.000Z" })).toMatchObject({ state: "live", lastReadAt: "2026-12-24T09:41:00.000Z" });
    const away = say({ at: "away", problem: "no-answer", trying: true, answeredAt: "2026-12-24T09:41:00.000Z" });
    expect(away).toMatchObject({ state: "offline", serverLabel: "attic", trying: true, lastReadAt: "2026-12-24T09:41:00.000Z" });
    expect(away.problem).toBeUndefined();
    expect(shellConnection({ app: "Notes", view: null, onAction: () => {} })).toEqual({ state: "unknown" });
  });

  it("says in the first screen's words what is wrong with a server that answers, a locked Keychain and a way in", () => {
    expect(say({ at: "away", problem: "trouble" }).problem).toBe("attic has a problem.");
    expect(say({ at: "away", problem: "keychain" }).problem).toBe("The Keychain didn't give the access key for attic. Unlock it, then try again.");
    const here = { id: "mac", name: "This Mac", address: "This Mac" };
    const way = say({ at: "away", problem: "way", said: "The data is in use.", server: here, open: { server: here, turn: 1 } });
    expect(way).toMatchObject({ state: "offline", serverLabel: "This Mac", problem: "The data is in use.", unencrypted: false });
    expect(way.address).toBeUndefined();
  });

  it("uses the opening's label for a locked Keychain", () => {
    const connection = shellConnection({ app: "Notes", secretLabel: "Board password", view: { ...view, at: "away", problem: "keychain" }, onAction: () => {} });
    expect(connection.problem).toBe("The Keychain didn't give the board password for attic. Unlock it, then try again.");
  });

  it("knows what others could read along", () => {
    const at = (id: string) => say({ open: { server: { ...attic, id }, turn: 1 } }).unencrypted;
    expect(["http://attic.local:4400", "https://attic.local", "http://localhost:4400", "http://127.0.0.1:4400"].map(at)).toEqual([true, false, false, false]);
  });
});

describe("a page without the app in it", () => {
  // As in an app whose screens come from its server: they are another page.
  it("is there until the server is open, also when the app was open before", async () => {
    const open = { server: attic, turn: 1 };
    const s = await show({ at: "away", server: attic, problem: "no-answer", open });
    expect(s.text()).toContain("Can't reach attic");
    s.button("Try again");
    await s.draw({ at: "in", problem: null });
    expect(s.holder.textContent).toBe("");
  });
});

describe("a way in", () => {
  it("asks what it has to ask, and names the question it answers", async () => {
    const question = { id: 3, title: "Connect to Shop?", text: "It reads the data of Shop.", facts: [["File", "~/shop/settings.env"]] as const, field: "Recovery key", answers: [{ id: "yes", label: "Connect" }, { id: "no", label: "Not now" }] };
    const s = await show({ at: "asking", back: true, server: { id: "mac", name: "This Mac", address: "This Mac" }, question });
    expect(s.text()).toBe("NConnect to Shop?It reads the data of Shop.File~/shop/settings.envRecovery keyConnectNot nowBack");
    await s.type("Recovery key", "k1");
    await s.submit("Recovery key");
    await s.press("Not now");
    expect(s.actions).toEqual([
      { do: "answer", question: 3, answer: "yes", text: "k1" },
      { do: "answer", question: 3, answer: "no", text: "k1" },
    ]);
  });
});
