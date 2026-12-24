import { afterAll, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { OpenAction, OpenView } from "../src/open/types.js";

/**
 * DOM interaction tests for the stateful pieces: AppShell's keys, links and
 * drawer, CommandPalette keyboard navigation, ConfirmDialog
 * typing guard, InlineConfirm two-tap timer, and ConversationBoard adapter flow.
 */

const win = new Window({ url: "http://localhost/" });
const g = globalThis as unknown as Record<string, unknown>;

/**
 * Every global this file writes, so it can put the environment back exactly as it
 * found it. Two details matter:
 *
 *  - Keys this environment never had are DELETED on restore, never set to
 *    undefined. A key left present counts as defined for `typeof x !== "undefined"`
 *    in other test files' module scope.
 *  - `window` and `document` go up LAST and come down FIRST.
 *
 * `@ui-sdk/core` caches `isBrowser = typeof window !== "undefined" && typeof
 * document !== "undefined"` when it is first imported. `bun test` evaluates every
 * test module in one process, so a half-installed DOM (window + document present,
 * `HTMLElement` not yet attached) makes `isBrowser` true for every later file and
 * leaves `platform.js` reading `HTMLElement.prototype` with no `HTMLElement`.
 * Installing the whole DOM before exposing it, and removing the window first,
 * keeps any window where `isBrowser` is true one where `HTMLElement` exists.
 */
const DOM_KEYS = [
  "navigator", "matchMedia", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent",
  "MouseEvent", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
  "MutationObserver", "customElements",
] as const;
const EXTRA_DOM_KEYS = [
  "ShadowRoot", "DocumentFragment", "Text", "Comment",
  "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "HTMLAnchorElement",
  "SVGElement", "CSSStyleSheet", "DOMRect", "Range", "Selection", "FocusEvent", "InputEvent",
  "MessageChannel", "queueMicrotask", "IntersectionObserver", "ResizeObserver",
] as const;

const saved: Record<string, unknown> = {};
const added: string[] = [];
const saveKey = (key: string): void => {
  if (Object.prototype.hasOwnProperty.call(saved, key)) return;
  saved[key] = g[key];
  if (!Object.prototype.hasOwnProperty.call(g, key)) added.push(key);
};

for (const key of DOM_KEYS) saveKey(key);
for (const key of DOM_KEYS) {
  if (key === "navigator") g[key] = win.navigator;
  else if (key === "matchMedia") g[key] = (win as unknown as { matchMedia: (q: string) => unknown }).matchMedia.bind(win);
  else g[key] = (win as unknown as Record<string, unknown>)[key];
}
for (const name of EXTRA_DOM_KEYS) {
  if ((win as unknown as Record<string, unknown>)[name] === undefined) continue;
  saveKey(name);
  g[name] = (win as unknown as Record<string, unknown>)[name];
}
// The complete DOM is attached before `window` exists in the global scope.
saveKey("window");
saveKey("document");
g.document = win.document;
g.window = win;
saveKey("IS_REACT_ACT_ENVIRONMENT");
g.IS_REACT_ACT_ENVIRONMENT = true;

// React needs these before it is imported by the components under test.
const React = await import("react");
const { createRoot: mount } = await import("react-dom/client");
const { AppShell } = await import("../src/shell/AppShell.js");
const { FirstScreen, shellConnection } = await import("../src/open/index.js");
const { SettingsShell } = await import("../src/shell/SettingsShell.js");
const { CommandPalette, rankCommands } = await import("../src/command/CommandPalette.js");
const { ConfirmDialog } = await import("../src/confirm/ConfirmDialog.js");
const { InlineConfirm } = await import("../src/confirm/InlineConfirm.js");
const { ConversationBoard } = await import("../src/conversation/ConversationBoard.js");
const { DashboardSquare01Icon } = await import("@hugeicons/core-free-icons");
const { Dialog } = await import("../src/primitives/Dialog.js");
const { Tabs } = await import("../src/primitives/Controls.js");
const { AccessRequests, ProjectKeys } = await import("../src/access/index.js");

const host = () => {
  const div = win.document.createElement("div");
  win.document.body.appendChild(div);
  return div;
};

function render(node: React.ReactNode): { root: Root; container: HTMLElement } {
  win.document.body.innerHTML = "";
  const container = host();
  const root = mount(container);
  act(() => root.render(node));
  return { root, container };
}

function key(target: EventTarget, k: string, init: Record<string, unknown> = {}) {
  act(() => {
    target.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }) as unknown as Event);
  });
}

describe("AppShell in the DOM", () => {
  /** The shell with what was done written down. It starts `width` wide. */
  function open(overrides: Record<string, unknown> = {}, width = 1200) {
    Object.defineProperty(win.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
    const did: string[] = [];
    const props = {
      brand: { name: "Kit", mark: null },
      places: [
        { id: "queue", label: "Queue", icon: DashboardSquare01Icon, href: "/queue", waiting: { count: 3, todo: "review", leadsTo: { href: "/review", onSelect: () => did.push("review") } } },
        { id: "fleet", label: "Fleet", icon: DashboardSquare01Icon },
        { id: "settings", label: "Settings", icon: DashboardSquare01Icon },
      ],
      activeId: "queue",
      onSelect: (id: string) => did.push(id),
      onRefresh: () => did.push("refresh"),
      connection: { state: "live" as const },
      ...overrides,
    };
    const { root, container } = render(
      <AppShell {...props}>
        <p>Body</p>
      </AppShell>,
    );
    const all = (selector: string) => [...win.document.querySelectorAll(selector)] as unknown as HTMLElement[];
    const named = (name: string) => all("a,button").find((e) => (e.getAttribute("aria-label") ?? e.textContent) === name)!;
    return { did, container, all, named, close: () => act(() => root.unmount()) };
  }

  it("goes to the places with Cmd+1 to 9 in their order, to Settings with Cmd+, and refreshes with Cmd+R", () => {
    const { did, close } = open();
    for (const [k, code] of [["2", "Digit2"], ["1", "Digit1"], ["3", "Digit3"], [",", "Comma"], ["r", "KeyR"]] as const) key(win, k, { metaKey: true, code });
    // There are two places, so Cmd+3 does nothing.
    expect(did).toEqual(["fleet", "queue", "settings", "refresh"]);
    close();
  });

  it("collapses with Cmd+\\ and stays so in the next shell an app puts up", () => {
    const first = open({ connection: { state: "live", readOnly: true } });
    expect(first.named("Collapse the sidebar")).toBeTruthy();
    key(win, "\\", { metaKey: true });
    first.close();
    const next = open({ connection: { state: "live", readOnly: true } });
    expect(next.named("Expand the sidebar")).toBeTruthy();
    // There is no room for words then, so they are on hover.
    expect(next.all(".ck-server")[0]!.title).toBe("Live, read only");
    act(() => next.named("Expand the sidebar").click());
    next.close();
  });

  it("takes a plain press itself and leaves one with Cmd to the browser", () => {
    const { did, named, close } = open();
    act(() => named("Fleet").click());
    const link = named("Fleet");
    const withCmd = new win.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    act(() => void link.dispatchEvent(withCmd as unknown as Event));
    expect(did).toEqual(["fleet"]);
    expect(withCmd.defaultPrevented).toBe(false);
    close();
  });

  it("has a number that leads somewhere as a link of its own, right after its place", () => {
    const { did, all, named, close } = open();
    const number = named("3 to review, Queue");
    expect(number.getAttribute("href")).toBe("/review");
    const links = all("a");
    expect(links.indexOf(number)).toBe(links.findIndex((a) => a.getAttribute("href") === "/queue") + 1);
    act(() => number.click());
    expect(did).toEqual(["review"]);
    close();
  });

  it("finds places, what waits, Settings and the app's commands with Cmd+K, with their keys", async () => {
    const { did, all, close } = open({ commands: [{ id: "add", group: "Create", label: "Add a project", onSelect: () => did.push("add") }] });
    key(win, "k", { metaKey: true });
    const options = all('[role="option"]');
    const said = options.map((o) => o.textContent ?? "");
    for (const part of ["Queue", "3 to review", "Fleet", "Settings", "Add a project", "Refresh"]) expect(said.some((t) => t.includes(part))).toBe(true);
    expect(said.find((t) => t.startsWith("Fleet"))).toMatch(/(Cmd|Ctrl)\+2/);
    await act(async () => options.find((o) => o.textContent?.startsWith("3 to review"))!.click());
    expect(did).toEqual(["review"]);
    expect(all('[role="option"]')).toHaveLength(0);
    close();
  });

  it("finds nothing that was read once the access key is refused", () => {
    const { all, close } = open({ connection: { state: "unauthorized" }, commands: [{ id: "job", group: "Jobs", label: "Nightly backup", onSelect: () => undefined }] });
    key(win, "k", { metaKey: true });
    const said = all('[role="option"]').map((o) => o.textContent ?? "").join("\n");
    for (const part of ["Queue", "Fleet", "Settings", "Refresh"]) expect(said).toContain(part);
    for (const part of ["3 to review", "Nightly backup"]) expect(said).not.toContain(part);
    close();
  });

  it("becomes a drawer when the shell itself is narrow, and gives the focus back", () => {
    const { did, all, named, close } = open({}, 375);
    expect(named("Fleet")).toBeUndefined();
    act(() => named("Open navigation").click());
    expect(all('[role="dialog"]')).toHaveLength(1);
    key(win, "Escape");
    expect(all('[role="dialog"]')).toHaveLength(0);
    expect(win.document.activeElement as unknown as HTMLElement).toBe(named("Open navigation"));
    act(() => named("Open navigation").click());
    act(() => named("Fleet").click());
    expect(did).toEqual(["fleet"]);
    expect(all('[role="dialog"]')).toHaveLength(0);
    // The top bar has the state, Refresh and Search as well, and Search in the drawer closes it.
    for (const part of [".ck-server", '[aria-label="Refresh"]', '[aria-label="Search"]']) expect(all(`.ck-topbar ${part}`)).toHaveLength(1);
    act(() => named("Open navigation").click());
    act(() => all(".ck-drawer .ck-searchbtn")[0]!.click());
    expect(all(".ck-drawer")).toHaveLength(0);
    expect(all('[role="option"]').length).toBeGreaterThan(0);
    close();
  });

  describe("with something picked", () => {
    const { useState } = React;
    /** An app as the real ones are: `onClose` is another function at every render. */
    function App({ did, title = "nightly-backup" }: { did: string[]; title?: string }) {
      const [picked, setPicked] = useState(false);
      return (
        <AppShell
          brand={{ name: "Kit", mark: null }}
          places={[]}
          activeId={null}
          onSelect={() => undefined}
          connection={{ state: "live" }}
          inspector={picked ? { title, content: <input aria-label="Name" />, onClose: () => (did.push("closed"), setPicked(false)) } : null}
        >
          <button onClick={() => setPicked(true)}>Pick</button>
        </AppShell>
      );
    }
    function pick() {
      const did: string[] = [];
      const { root } = render(<App did={did} />);
      const one = (selector: string) => win.document.querySelector(selector) as unknown as HTMLElement | null;
      const button = [...win.document.querySelectorAll("button")].find((b) => b.textContent === "Pick") as unknown as HTMLElement;
      button.focus();
      act(() => button.click());
      const focused = () => win.document.activeElement as unknown as HTMLElement;
      return { did, root, one, button, focused, close: () => act(() => root.unmount()) };
    }

    it("closes once on Esc, wherever the focus is, and gives it back", () => {
      for (const from of ["window", "field"] as const) {
        const { did, one, button, focused, close } = pick();
        expect(focused()).toBe(one(".ck-inspector")!);
        if (from === "field") one("input")!.focus();
        key(from === "field" ? one("input")! : win, "Escape");
        expect(did).toEqual(["closed"]);
        expect(one(".ck-inspector")).toBeNull();
        expect(focused()).toBe(button);
        close();
      }
    });

    it("leaves the focus in its field while the app draws itself again", () => {
      const { did, root, one, focused, close } = pick();
      one("input")!.focus();
      act(() => root.render(<App did={did} title="weekly-backup" />));
      expect(one("h2")!.textContent).toBe("weekly-backup");
      expect(focused()).toBe(one("input")!);
      close();
    });

    it("stays when something in it has taken the key", () => {
      const { did, one, close } = pick();
      one("input")!.addEventListener("keydown", (e) => e.preventDefault());
      key(one("input")!, "Escape");
      expect(did).toEqual([]);
      close();
    });
  });
});

describe("AppShell in the first screen", () => {
  const server = { id: "http://attic.local:4400", name: "attic", address: "attic.local" };
  const open: OpenView = { at: "in", server, trying: false, problem: null, open: { server, turn: 1 }, back: false, found: [], search: "done", ways: [] };

  it("is the one that says that the server is away, once, and its keys do nothing while it is out of sight", () => {
    const did: unknown[] = [];
    const app = (view: OpenView) => {
      const opening = { app: "Notes", view, onAction: (a: OpenAction) => void did.push(a.do) };
      return (
        <FirstScreen {...opening} mark="N">
          <AppShell
            brand={{ name: "Notes", mark: "N" }}
            places={[{ id: "notes", label: "All notes", icon: DashboardSquare01Icon }]}
            activeId="notes"
            onSelect={(id) => did.push(id)}
            connection={shellConnection(opening)}
          >
            A note
          </AppShell>
        </FirstScreen>
      );
    };
    const { root, container } = render(app({ ...open, at: "away", problem: "no-answer", answeredAt: new Date(Date.now() - 8 * 60_000).toISOString() }));
    expect(container.textContent!.match(/Can't reach attic/g)).toHaveLength(1);
    for (const part of ["Can't reach attic. Last read 8 min ago.", "Offline, read 8 min ago", "A note"]) expect(container.textContent).toContain(part);
    const press = (name: string) => act(() => [...container.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
    press("Try again");
    press("Choose another");
    expect(did).toEqual(["again", "choose"]);

    act(() => root.render(app({ ...open, at: "choosing", server: null, back: true })));
    expect(container.querySelector("[hidden]")!.textContent).toContain("A note");
    key(win, "1", { metaKey: true, code: "Digit1" });
    expect(did).toHaveLength(2);
    act(() => root.render(app(open)));
    key(win, "1", { metaKey: true, code: "Digit1" });
    expect(did).toEqual(["again", "choose", "notes"]);
    act(() => root.unmount());
  });
});

describe("Tabs in the DOM", () => {
  /** Goes through three tabs with the keys, and says which was open and focused after each. */
  function press(node: (value: string, onChange: (v: string) => void) => React.ReactNode, keys: string[]) {
    const { root } = render(<Held>{node}</Held>);
    const said = keys.map((k) => {
      key(win.document.activeElement === (win.document.body as unknown) ? selected() : (win.document.activeElement as unknown as HTMLElement), k);
      expect(win.document.activeElement as unknown as HTMLElement).toBe(selected());
      return selected().textContent;
    });
    act(() => root.unmount());
    return said;
  }
  const selected = () => win.document.querySelector('[role="tab"][aria-selected="true"]') as unknown as HTMLElement;
  function Held({ children }: { children: (value: string, onChange: (v: string) => void) => React.ReactNode }) {
    const [value, setValue] = React.useState("a");
    return children(value, setValue);
  }
  const tabs = ["a", "b", "c"].map((value) => ({ value, label: value.toUpperCase() }));

  it("go with Left and Right in a row, and with Up and Down in a column, and take the focus along", () => {
    const row = (value: string, onChange: (v: string) => void) => <Tabs label="Row" value={value} tabs={tabs} onChange={onChange} />;
    const column = (value: string, onChange: (v: string) => void) => <Tabs label="Column" orientation="vertical" value={value} tabs={tabs} onChange={onChange} />;
    expect(press(row, ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft"])).toEqual(["B", "C", "A", "C"]);
    expect(press(column, ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp"])).toEqual(["B", "C", "A", "C"]);
  });

  it("stand in a column in Settings, and in a row where the shell is narrow", () => {
    for (const [width, orientation] of [[1200, "vertical"], [375, "horizontal"]] as const) {
      Object.defineProperty(win.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
      const { root } = render(
        <AppShell brand={{ name: "Kit", mark: null }} places={[]} activeId="settings" onSelect={() => undefined} connection={{ state: "live" }}>
          <SettingsShell connection={{ state: "live" }} account={null} colorScheme="dark" onColorSchemeChange={() => undefined} />
        </AppShell>,
      );
      expect(win.document.querySelector('[role="tablist"]')!.getAttribute("aria-orientation")).toBe(orientation);
      act(() => root.unmount());
    }
  });
});

describe("SettingsShell in the DOM", () => {
  it("signs out only after it was asked", async () => {
    let out = 0;
    const { root } = render(<SettingsShell connection={{ state: "live" }} account={{ onSignOut: () => out++ }} colorScheme="dark" onColorSchemeChange={() => undefined} />);
    const press = () => (win.document.querySelector('[data-agent-confirm="settings-sign-out"]') as unknown as HTMLButtonElement).click();
    act(() => ([...win.document.querySelectorAll("button")].find((b) => b.textContent === "Sign out") as unknown as HTMLButtonElement).click());
    expect(out).toBe(0);
    await act(async () => press());
    expect(out).toBe(1);
    act(() => root.unmount());
  });
});

describe("CommandPalette in the DOM", () => {
  it("filters as you type, moves with arrows and runs with Enter, closes on Esc", async () => {
    const ran: string[] = [];
    let open = true;
    const onChange = (next: boolean) => (open = next);
    const items = [
      { id: "a", group: "Views", label: "Go to Overview", onSelect: () => ran.push("a") },
      { id: "b", group: "Views", label: "Go to Servers", onSelect: () => ran.push("b") },
      { id: "c", group: "Appearance", label: "Toggle theme", onSelect: () => ran.push("c") },
    ];
    const { root, container } = render(<CommandPalette open onOpenChange={onChange} items={items} />);
    const input = win.document.querySelector(".ck-palette__input") as HTMLInputElement;
    expect(input).toBeTruthy();
    // React's onChange is driven by the value tracker; set through the native setter.
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "serv");
      input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    const labels = [...win.document.querySelectorAll(".ck-palette__label")].map((n) => n.textContent);
    expect(labels).toEqual(["Go to Servers"]);
    key(input, "Enter");
    await act(async () => undefined);
    expect(ran).toEqual(["b"]);
    expect(open).toBe(false);
    act(() => root.unmount());
  });

  it("moves the highlight with ArrowDown and wraps", async () => {
    const ran: string[] = [];
    const items = [
      { id: "a", group: "G", label: "Alpha", onSelect: () => ran.push("a") },
      { id: "b", group: "G", label: "Beta", onSelect: () => ran.push("b") },
    ];
    const { root, container } = render(<CommandPalette open onOpenChange={() => undefined} items={items} />);
    const palette = win.document.querySelector(".ck-palette") as HTMLElement;
    key(palette, "ArrowDown");
    let active = win.document.querySelector('[aria-selected="true"]')?.textContent;
    expect(active).toContain("Beta");
    key(palette, "ArrowDown");
    active = win.document.querySelector('[aria-selected="true"]')?.textContent;
    expect(active).toContain("Alpha");
    key(palette, "Enter");
    await act(async () => undefined);
    expect(ran).toEqual(["a"]);
    act(() => root.unmount());
  });
});

describe("ConfirmDialog in the DOM", () => {
  it("keeps confirm disabled until confirmText matches, then runs it", async () => {
    let confirmed = 0;
    const { root, container } = render(
      <ConfirmDialog open onOpenChange={() => undefined} actionId="delete-server" title="Delete?" confirmLabel="Delete" confirmText="delete" onConfirm={() => confirmed++} />,
    );
    const btn = win.document.querySelector('[data-agent-confirm="delete-server"]') as HTMLButtonElement;
    const input = win.document.querySelector(".ck-confirm__guard input") as HTMLInputElement;
    expect(btn.disabled).toBe(true);
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "delete");
      input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    expect(btn.disabled).toBe(false);
    act(() => btn.click());
    await act(async () => undefined);
    expect(confirmed).toBe(1);
    act(() => root.unmount());
  });

  it("blocks Esc and Cancel while pending, and lets Esc dismiss once settled", () => {
    const changes: boolean[] = [];
    let cancels = 0;
    const { root } = render(
      <ConfirmDialog
        open
        onOpenChange={(next) => changes.push(next)}
        actionId="delete-server"
        title="Delete?"
        confirmLabel="Delete"
        pending
        onConfirm={() => undefined}
        onCancel={() => cancels++}
      />,
    );
    const content = win.document.querySelector(".ck-confirm") as HTMLElement;
    expect(content).toBeTruthy();
    expect(content.getAttribute("data-pending")).toBe("true");
    expect(win.document.querySelector(".ck-confirm-backdrop")?.getAttribute("data-pending")).toBe("true");
    const cancelBtn = [...win.document.querySelectorAll(".ck-confirm__actions button")].find((b) => b.textContent === "Cancel") as HTMLButtonElement;
    expect(cancelBtn.disabled).toBe(true);
    // The pending confirm button is locked too: it is disabled and cannot re-fire.
    const confirmBtn = win.document.querySelector('[data-agent-confirm="delete-server"]') as HTMLButtonElement;
    expect(confirmBtn).toBeTruthy();
    expect(confirmBtn.disabled).toBe(true);
    act(() => cancelBtn.click());
    act(() => confirmBtn.click());
    key(content, "Escape");
    // A document-level Esc and a backdrop press are refused by the popup layer too.
    key(win.document.body, "Escape");
    const backdrop = win.document.querySelector(".ck-confirm-backdrop") as HTMLElement;
    act(() => {
      backdrop.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true, clientX: 1, clientY: 1 }) as unknown as Event);
    });
    act(() => backdrop.click());
    // Still open and no dismiss callback fired.
    expect(win.document.querySelector(".ck-confirm")?.getAttribute("data-pending")).toBe("true");
    expect(changes).toEqual([]);
    expect(cancels).toBe(0);
    act(() => root.unmount());
  });

  it("Esc dismisses normally when not pending", () => {
    const changes: boolean[] = [];
    let cancels = 0;
    const { root } = render(
      <ConfirmDialog
        open
        onOpenChange={(next) => changes.push(next)}
        actionId="delete-server"
        title="Delete?"
        confirmLabel="Delete"
        onConfirm={() => undefined}
        onCancel={() => cancels++}
      />,
    );
    const content = win.document.querySelector(".ck-confirm") as HTMLElement;
    expect(content).toBeTruthy();
    expect(content.getAttribute("data-pending")).toBeNull();
    key(content, "Escape");
    expect(changes).toEqual([false]);
    expect(cancels).toBe(1);
    act(() => root.unmount());
  });
});

describe("InlineConfirm in the DOM", () => {
  it("arms on first tap, then confirms on the inverted pill", async () => {
    let confirmed = 0;
    const { root, container } = render(<InlineConfirm actionId="claim:net" label="Claim" confirmLabel="Confirm claim" onConfirm={() => confirmed++} timeoutMs={50} />);
    const trigger = container.querySelector(".ck-inline-confirm__trigger") as HTMLButtonElement;
    expect(container.querySelector("[data-agent-confirm]")).toBeNull();
    act(() => trigger.click());
    const pill = container.querySelector('[data-agent-confirm="claim:net"]') as HTMLButtonElement;
    expect(pill).toBeTruthy();
    expect(pill.className).toContain("ck-btn--inverted");
    act(() => pill.click());
    await act(async () => undefined);
    expect(confirmed).toBe(1);
    act(() => root.unmount());
  });

  it("auto-resets after the timeout", async () => {
    const { root, container } = render(<InlineConfirm actionId="ack:1" label="Ack" onConfirm={() => undefined} timeoutMs={30} />);
    const trigger = container.querySelector(".ck-inline-confirm__trigger") as HTMLButtonElement;
    act(() => trigger.click());
    expect(container.querySelector(".ck-inline-confirm")?.getAttribute("data-armed")).toBe("true");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector(".ck-inline-confirm")?.getAttribute("data-armed")).toBe("false");
    act(() => root.unmount());
  });
});

describe("ConversationBoard in the DOM", () => {
  const labels = { first: "Needs you", working: "Agents on it", resolved: "Recently resolved" };
  const topic = {
    id: "net",
    title: "Alpha's network is slow",
    gist: "Two checks failed.",
    group: "first" as const,
    owner: { name: "team-alpha lead", kind: "agent" as const },
    people: [{ name: "team-alpha lead", kind: "agent" as const, action: "asked you", at: "2026-12-22T16:36:00Z" }],
    lastAt: "2026-12-22T16:36:00Z",
  };

  it("lists topics from the adapter, opens a topic and sends a reply", async () => {
    const calls: string[] = [];
    const adapter = {
      groupLabels: labels,
      listTopics: async () => [topic],
      getTopic: async () => ({ ...topic, items: [{ type: "message" as const, by: { name: "team-alpha lead", kind: "agent" as const }, at: "2026-12-22T16:34:00Z", text: "It came up slow." }] }),
      reply: async (id: string, text: string) => {
        calls.push(`${id}:${text}`);
      },
      resolve: async (id: string) => {
        calls.push(`resolve:${id}`);
      },
      claim: async (id: string) => {
        calls.push(`claim:${id}`);
      },
    };
    const { root, container } = render(<ConversationBoard adapter={adapter} viewer={{ name: "You", kind: "person" }} now={new Date("2026-12-22T17:05:00Z")} />);
    await act(async () => new Promise((r) => setTimeout(r, 30)));
    const card = [...container.querySelectorAll("a.conv-item")].find((a) => a.getAttribute("href") === "#/topic/net") as HTMLAnchorElement | undefined;
    expect(card).toBeTruthy();
    act(() => card!.click());
    await act(async () => new Promise((r) => setTimeout(r, 30)));
    expect(container.querySelector(".conv-topic__title")?.textContent).toContain("Alpha's network is slow");
    expect(container.querySelector(".conv-msg__text")?.textContent).toContain("It came up slow.");
    const box = container.querySelector(".conv-reply textarea") as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(box, "On it.");
      box.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    const replyBtn = [...container.querySelectorAll(".conv-reply__bar button")].find((b) => b.textContent?.includes("Reply")) as HTMLButtonElement;
    expect(replyBtn.disabled).toBe(false);
    await act(async () => {
      replyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(calls).toContain("net:On it.");
    act(() => root.unmount());
  });
});

describe("Dialog in the DOM", () => {
  it("closes on Escape, on a backdrop click, and not on a panel click", () => {
    const changes: boolean[] = [];
    const { root, container } = render(
      <Dialog open onOpenChange={(next: boolean) => changes.push(next)} title="Rename server" description="Shown everywhere.">
        <p>Body</p>
      </Dialog>,
    );
    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    act(() => (container.querySelector(".ck-dialog") as HTMLElement).click());
    expect(changes).toEqual([]);
    act(() => (container.querySelector(".ck-dialog-backdrop") as HTMLElement).click());
    expect(changes).toEqual([false]);
    key(win, "Escape");
    expect(changes).toEqual([false, false]);
    act(() => root.unmount());
  });

  it("leaves Escape and backdrop inert when disabled, and hides the close button", () => {
    const changes: boolean[] = [];
    const { root, container } = render(
      <Dialog open onOpenChange={(next: boolean) => changes.push(next)} title="Locked" closeOnEscape={false} closeOnBackdrop={false} hideClose>
        <p>Body</p>
      </Dialog>,
    );
    key(win, "Escape");
    act(() => (container.querySelector(".ck-dialog-backdrop") as HTMLElement).click());
    expect(changes).toEqual([]);
    expect(container.querySelector('[aria-label="Close"]')).toBeNull();
    act(() => root.unmount());
  });
});

describe("access in the DOM", () => {
  const press = (name: string, nth = 0) => {
    const found = [...win.document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === name);
    act(() => (found[nth] as unknown as HTMLButtonElement).click());
  };

  it("sends the answer that was tapped", async () => {
    const sent: unknown[] = [];
    const ask = { id: "req_1", phrase: "amber-cedar-41", access: "write" as const, project: "shop", project_name: "Shop", holder: "Claude" };
    const { root } = render(<AccessRequests app="Notes" requests={[ask]} onAnswer={(id, a) => void sent.push([id, a])} />);
    await act(async () => press("Allow")); // the buttons are off until it is sent
    await act(async () => press("Read access"));
    await act(async () => press("Refuse"));
    expect(sent).toEqual([["req_1", { allow: true }], ["req_1", { allow: true, access: "read" }], ["req_1", { allow: false }]]);
    act(() => root.unmount());
  });

  it("removes a key or a project only after it says what stops", async () => {
    const removed: string[] = [];
    const { root } = render(
      <ProjectKeys
        projects={[{ id: "shop", name: "Shop" }]}
        keys={[{ id: "key_1", access: "write", project: "shop", holder: "Claude" }]}
        holds={() => "1 website"}
        removing={() => "Its history stays."}
        onRemoveKey={(id) => void removed.push(id)}
        onRemoveProject={(id) => void removed.push(id)}
      />,
    );
    press("Remove");
    expect(removed).toEqual([]);
    expect(win.document.body.textContent).toContain("Remove Claude?");
    expect(win.document.body.textContent).toContain("Its key stops working now. It can ask for a new one.");
    await act(async () => press("Remove key"));
    expect(removed).toEqual(["key_1"]);
    press("Remove project");
    expect(win.document.body.textContent).toContain("Its key stops working now. Its history stays.");
    await act(async () => press("Remove project", 1));
    expect(removed).toEqual(["key_1", "shop"]);
    act(() => root.unmount());
  });
});

afterAll(() => {
  // The window goes first so no later module scope sees a DOM without the
  // constructors that belong to it.
  const order = ["window", "document", ...Object.keys(saved).filter((key) => key !== "window" && key !== "document")];
  for (const key of order) {
    if (added.includes(key)) delete g[key];
    else g[key] = saved[key];
  }
});
