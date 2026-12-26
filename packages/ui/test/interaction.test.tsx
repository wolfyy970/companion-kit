import { afterAll, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentsData } from "../src/access/index.js";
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
  "ShadowRoot", "DocumentFragment", "Text", "Comment", "HTMLSlotElement",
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
const { Agents } = await import("../src/access/index.js");
const { SegmentedControl, Tabs } = await import("../src/primitives/Controls.js");
const { CopyBox } = await import("../src/primitives/CopyBox.js");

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
    expect(said.find((t) => t.startsWith("Fleet"))).toMatch(/(⌘|Ctrl\+)2/);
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

  describe("with saved connections", () => {
    const saved = [
      { id: "http://attic.local:4400", name: "attic", address: "attic.local", kind: "server" as const },
      { id: "http://basil.lan:4400", name: "basil", address: "basil.lan", kind: "server" as const },
      { id: "mac", name: "This Mac", kind: "way" as const },
    ];
    const withSaved = (did: string[], more: Record<string, unknown> = {}) =>
      open({
        connection: {
          state: "live",
          serverLabel: "attic",
          saved,
          onSwitch: (id: string) => did.push(`switch:${id}`),
          onRename: (id: string, name: string) => did.push(`rename:${id}:${name}`),
          onForget: (id: string) => did.push(`forget:${id}`),
          onChangeServer: () => did.push("change"),
        },
        ...more,
      });

    it("is a button beside the app's name that opens the list; the one that is open is checked and nothing switches by itself", () => {
      const did: string[] = [];
      const { all, named, close } = withSaved(did);
      const trigger = named("Kit: attic. Switch connection");
      expect(trigger).toBeTruthy();
      expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(all('[role="menu"]')).toHaveLength(0);
      expect(did).toEqual([]);
      act(() => trigger.click());
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const rows = all('[role="menuitemradio"]');
      expect(rows.map((r) => r.querySelector(".ck-switcher__name")!.textContent)).toEqual(["attic", "basil", "This Mac"]);
      expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
      expect(rows.find((r) => r.getAttribute("aria-checked") === "true")!.textContent).toContain("attic");
      expect(rows[1]!.textContent).toContain("basil.lan");
      expect(all(".ck-switcher__other").map((r) => r.textContent).some((t) => t?.includes("Open another…"))).toBe(true);
      // A press on the open one only closes the menu.
      act(() => rows[0]!.click());
      expect(did).toEqual([]);
      expect(all('[role="menu"]')).toHaveLength(0);
      close();
    });

    it("switches with one press on a row, with the menu's own Enter, and with Open another… at the bottom", () => {
      const did: string[] = [];
      const { all, named, close } = withSaved(did);
      act(() => named("Kit: attic. Switch connection").click());
      act(() => all('[role="menuitemradio"]')[1]!.click());
      expect(did).toEqual(["switch:http://basil.lan:4400"]);
      expect(all('[role="menu"]')).toHaveLength(0);
      act(() => named("Kit: attic. Switch connection").click());
      key(all('[role="menuitemradio"]')[2]!, "Enter");
      expect(did).toEqual(["switch:http://basil.lan:4400", "switch:mac"]);
      act(() => named("Kit: attic. Switch connection").click());
      act(() => all(".ck-switcher__other")[0]!.click());
      expect(did.at(-1)).toBe("change");
      expect(all('[role="menu"]')).toHaveLength(0);
      close();
    });

    it("is a menu for the keyboard: arrows move through the rows and Escape closes it and gives the focus back", () => {
      const did: string[] = [];
      const { all, named, close } = withSaved(did);
      const trigger = named("Kit: attic. Switch connection");
      act(() => trigger.click());
      const menu = all('[role="menu"]')[0]!;
      const rows = () => all('[role="menuitemradio"], .ck-switcher__other');
      // The first row that can be used (not the one already open) has the focus.
      expect(win.document.activeElement as unknown as HTMLElement).toBe(rows()[1]);
      key(menu, "ArrowDown");
      expect(win.document.activeElement as unknown as HTMLElement).toBe(rows()[2]);
      key(menu, "ArrowDown");
      expect(win.document.activeElement as unknown as HTMLElement).toBe(rows()[3]);
      key(menu, "ArrowUp");
      expect(win.document.activeElement as unknown as HTMLElement).toBe(rows()[2]);
      key(menu, "Escape");
      expect(all('[role="menu"]')).toHaveLength(0);
      expect(win.document.activeElement as unknown as HTMLElement).toBe(trigger);
      expect(did).toEqual([]);
      // Enter on the row that has the focus opens it.
      act(() => trigger.click());
      key(rows()[1]!, "Enter");
      expect(did).toEqual(["switch:http://basil.lan:4400"]);
      close();
    });

    it("closes on a press outside it, and not on a press inside it", () => {
      const did: string[] = [];
      const { all, named, close } = withSaved(did);
      act(() => named("Kit: attic. Switch connection").click());
      expect(all('[role="menu"]')).toHaveLength(1);
      act(() => {
        all(".ck-switcher__head")[0]!.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true }) as unknown as Event);
      });
      expect(all('[role="menu"]')).toHaveLength(1);
      act(() => {
        win.document.body.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true }) as unknown as Event);
      });
      expect(all('[role="menu"]')).toHaveLength(0);
      expect(did).toEqual([]);
      close();
    });

    it("renames and forgets a saved connection from its row, and each says what it is about", () => {
      const did: string[] = [];
      const { all, named, close } = withSaved(did);
      act(() => named("Kit: attic. Switch connection").click());
      expect(named("Rename basil")).toBeTruthy();
      expect(named("Remove This Mac from saved connections")).toBeTruthy();
      act(() => named("Rename basil").click());
      const field = all(".ck-switcher__field")[0] as unknown as HTMLInputElement;
      expect(field.value).toBe("basil");
      const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(field, "  Basil's notes  ");
        field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
      });
      act(() => field.form!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event));
      expect(did).toEqual(["rename:http://basil.lan:4400:Basil's notes"]);
      expect(all(".ck-switcher__field")).toHaveLength(0);
      act(() => named("Remove This Mac from saved connections").click());
      expect(did).toEqual(["rename:http://basil.lan:4400:Basil's notes", "forget:mac"]);
      // The menu goes with a switch; the rename or forget are only asked, the list is the app's to change.
      expect(all('[role="menu"]')).toHaveLength(1);
      close();
    });

    it("has Switch to … in Cmd+K for every saved connection but the one that is open", async () => {
      const did: string[] = [];
      const { all, close } = withSaved(did);
      key(win, "k", { metaKey: true });
      const labels = all('[role="option"] .ck-palette__label').map((o) => o.textContent);
      expect(labels).toContain("Switch to basil");
      expect(labels).toContain("Switch to This Mac");
      expect(labels).not.toContain("Switch to attic");
      const option = all('[role="option"]').find((o) => o.textContent?.startsWith("Switch to basil"))!;
      expect(option.textContent).toContain("basil.lan");
      await act(async () => option.click());
      expect(did).toContain("switch:http://basil.lan:4400");
      close();
    });

    it("is gone when the access key is refused: what was read goes, and the saved list with it", () => {
      const did: string[] = [];
      const { all, close } = open({
        connection: { state: "unauthorized", serverLabel: "attic", saved, onSwitch: (id: string) => did.push(`switch:${id}`) },
      });
      expect(all(".ck-switcher")).toHaveLength(0);
      key(win, "k", { metaKey: true });
      expect(all('[role="option"]').map((o) => o.textContent).join("\n")).not.toContain("Switch to");
      close();
    });

    it("is still there, and still says Switch to, when the connection names the open one by id", async () => {
      // Two saved connections with the same name: the id says which one is open, not the name.
      const twins = [
        { id: "http://one.lan:4400", name: "notes", address: "one.lan", kind: "server" as const },
        { id: "http://two.lan:4400", name: "notes", address: "two.lan", kind: "server" as const },
      ];
      const did: string[] = [];
      const { all, named, close } = open({
        connection: { state: "live", serverLabel: "notes", serverId: "http://two.lan:4400", saved: twins, onSwitch: (id: string) => did.push(`switch:${id}`) },
      });
      act(() => named("Kit: notes. Switch connection").click());
      const rows = all('[role="menuitemradio"]');
      expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
      // A press on the other one with the same name switches: it is not "the one that is open".
      act(() => rows[0]!.click());
      expect(did).toEqual(["switch:http://one.lan:4400"]);
      key(win, "k", { metaKey: true });
      const labels = all('[role="option"] .ck-palette__label').map((o) => o.textContent);
      // Only the one that is open is left out; the one with its name stays.
      expect(labels.filter((l) => l === "Switch to notes")).toHaveLength(1);
      await act(async () => all('[role="option"]').find((o) => o.textContent?.startsWith("Switch to notes"))!.click());
      expect(did).toEqual(["switch:http://one.lan:4400", "switch:http://one.lan:4400"]);
      close();
    });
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

describe("AppShell with a switcher of its own", () => {
    // Watchtower: one server, many projects. Nothing to add, rename or forget: the shell only draws the list.
    const projects = [
      { id: "all", name: "All projects", kind: "all" as const, dividerAfter: true },
      { id: "p-7", name: "Nightly backups", detail: "/srv/backups", kind: "item" as const, badge: "3" },
      { id: "p-9", name: "Release", kind: "item" as const, badge: "12" },
    ];
    const withSwitcher = (did: string[], switcher: Record<string, unknown> = {}) =>
      open({
        connection: { state: "live", serverLabel: "basil" },
        switcher: { activeId: "p-7", items: projects, onSelect: (id: string) => did.push(`go:${id}`), ...switcher },
      });

    it("is a menu of its own items: no way to add, rename or forget, and a clean word where the app's is", () => {
      const did: string[] = [];
      const { all, named, close } = withSwitcher(did, { label: "Switch project" });
      const trigger = named("Kit: basil. Switch connection");
      act(() => trigger.click());
      expect(all(".ck-switcher__head")[0]!.textContent).toBe("Switch project");
      const rows = all('[role="menuitemradio"]');
      expect(rows.map((r) => r.querySelector(".ck-switcher__name")!.textContent)).toEqual(["All projects", "Nightly backups", "Release"]);
      expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
      // The count stands at the right of the row, as it was given.
      expect(rows.map((r) => r.querySelector(".ck-switcher__badge")?.textContent)).toEqual([undefined, "3", "12"]);
      // A hairline after the first row only.
      expect(all(".ck-switcher__divider")).toHaveLength(1);
      expect(all(".ck-switcher__row")[0]!.querySelector(".ck-switcher__divider")).toBeTruthy();
      // Nothing of another app: no Open another…, no rename, no forget, and not the words of a saved connection.
      expect(all(".ck-switcher__other")).toHaveLength(0);
      expect(all(".ck-switcher__acts")).toHaveLength(0);
      expect(win.document.body.textContent ?? "").not.toContain("saved connection");
      expect(all(".ck-switcher__foot")).toHaveLength(0);
      // One press switches, and closes.
      act(() => rows[2]!.click());
      expect(did).toEqual(["go:p-9"]);
      expect(all('[role="menu"]')).toHaveLength(0);
      // The one that is open only closes the menu.
      act(() => trigger.click());
      act(() => all('[role="menuitemradio"]')[1]!.click());
      expect(did).toEqual(["go:p-9"]);
      close();
    });

    it("has Switch to … in Cmd+K for every item but the one that is open, and the badge is found too", async () => {
      const did: string[] = [];
      const { all, close } = withSwitcher(did);
      key(win, "k", { metaKey: true });
      const labels = all('[role="option"] .ck-palette__label').map((o) => o.textContent);
      expect(labels).toContain("Switch to All projects");
      expect(labels).toContain("Switch to Release");
      expect(labels).not.toContain("Switch to Nightly backups");
      const all_projects = all('[role="option"]').find((o) => o.textContent?.startsWith("Switch to All projects"))!;
      await act(async () => all_projects.click());
      expect(did).toContain("go:all");
      close();
    });

    it("tells two items of the same name apart by their id", () => {
      const did: string[] = [];
      const same = [
        { id: "a", name: "Notes", kind: "item" as const },
        { id: "b", name: "Notes", kind: "item" as const },
      ];
      const { all, named, close } = withSwitcher(did, { items: same, activeId: "b" });
      act(() => named("Kit: basil. Switch connection").click());
      const rows = all('[role="menuitemradio"]');
      expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
      act(() => rows[0]!.click());
      expect(did).toEqual(["go:a"]);
      key(win, "k", { metaKey: true });
      const options = all('[role="option"]').filter((o) => o.textContent?.startsWith("Switch to Notes"));
      expect(options).toHaveLength(1);
      close();
    });

    it("goes with the connection's saved list when the access key is refused, and takes its commands with it", () => {
      const did: string[] = [];
      const { all, close } = open({
        connection: { state: "unauthorized" },
        switcher: { activeId: "p-7", items: projects, onSelect: (id: string) => did.push(`go:${id}`) },
      });
      expect(all(".ck-switcher")).toHaveLength(0);
      key(win, "k", { metaKey: true });
      expect(all('[role="option"]').map((o) => o.textContent).join("\n")).not.toContain("Switch to");
      close();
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

describe("Dialogs of an app that is out of sight", () => {
  const server = { id: "http://attic.local:4400", name: "attic", address: "attic.local" };
  const view = (at: OpenView["at"]): OpenView => ({ at, server: at === "in" ? server : null, trying: false, problem: null, open: { server, turn: 1 }, back: at === "choosing", found: [], search: "done", ways: [] });
  const kinds: Record<string, (close: (open: boolean) => void) => React.ReactNode> = {
    Dialog: (close) => <Dialog open onOpenChange={close} title="Half written" />,
    ConfirmDialog: (close) => <ConfirmDialog open onOpenChange={close} actionId="x" title="Half written" confirmLabel="Go" onConfirm={() => undefined} />,
    CommandPalette: (close) => <CommandPalette open onOpenChange={close} placeholder="Half written" items={[]} />,
  };
  for (const [name, dialog] of Object.entries(kinds)) {
    it(`${name} isn't shown, leaves Escape alone, and is there again with the app`, async () => {
      const closed: unknown[] = [];
      const app = (at: OpenView["at"]) => (
        <FirstScreen app="Notes" mark="N" view={view(at)} onAction={() => undefined}>
          {dialog((open) => void closed.push(open))}
        </FirstScreen>
      );
      const there = () => win.document.body.innerHTML.includes("Half written");
      const show = (at: OpenView["at"]) =>
        act(async () => {
          root.render(app(at));
          await new Promise((r) => setTimeout(r, 20)); // What is closed goes a moment later.
        });
      const { root } = render(app("in"));
      expect(there()).toBe(true);
      await show("choosing");
      expect(there()).toBe(false);
      expect(win.document.body.style.overflow).not.toBe("hidden");
      const field = win.document.querySelector("input") ?? win.document.body;
      key(field as unknown as EventTarget, "Escape");
      expect(closed).toEqual([]);
      await show("in");
      expect(there()).toBe(true);
      act(() => root.unmount());
    });
  }
});

describe("Escape with more than one thing open", () => {
  const kinds: Record<string, (close: () => void) => React.ReactNode> = {
    Dialog: (close) => <Dialog open onOpenChange={close} title="On top" />,
    ConfirmDialog: (close) => <ConfirmDialog open onOpenChange={close} actionId="x" title="On top" confirmLabel="Go" onConfirm={() => undefined} />,
    CommandPalette: (close) => <CommandPalette open onOpenChange={close} placeholder="On top" items={[]} />,
  };
  /** An app with something picked, a dialog and what is over that. */
  async function press(under: { closeOnEscape?: boolean }, top?: (close: () => void) => React.ReactNode) {
    const closed: string[] = [];
    const note = (what: string) => () => void closed.push(what);
    const { root } = render(
      <AppShell brand={{ name: "Kit", mark: null }} places={[]} activeId={null} onSelect={() => undefined} connection={{ state: "live" }} inspector={{ title: "Picked", content: null, onClose: note("inspector") }}>
        <Dialog open onOpenChange={note("under")} title="Under" {...under} />
        {top?.(note("top"))}
      </AppShell>,
    );
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    key(win.document.body as unknown as EventTarget, "Escape"); // The focus is in none of them.
    act(() => root.unmount());
    return [...new Set(closed)];
  }

  for (const [name, top] of Object.entries(kinds)) {
    it(`goes to a ${name} on top, and not to what it hides`, async () => {
      expect(await press({}, top)).toEqual(["top"]);
    });
  }

  it("closes a dialog and not what was picked under it, and neither when the dialog doesn't go by Escape", async () => {
    expect(await press({})).toEqual(["under"]);
    expect(await press({ closeOnEscape: false })).toEqual([]);
  });

  it("doesn't reach a dialog in the moment after it went, and nor does Enter", () => {
    const server = { id: "http://attic.local:4400", name: "attic", address: "attic.local" };
    const base: OpenView = { at: "in", server, trying: false, problem: null, open: { server, turn: 1 }, back: false, found: [], search: "done", ways: [] };
    const did: string[] = [];
    for (const dialog of [
      <ConfirmDialog open onOpenChange={() => void did.push("closed")} actionId="x" title="Sure?" confirmText="yes" confirmLabel="Go" onConfirm={() => undefined} />,
      <CommandPalette open onOpenChange={() => void did.push("closed")} placeholder="Jump to" items={[{ id: "a", group: "Do", label: "Remove", onSelect: () => void did.push("ran") }]} />,
    ]) {
      const app = (view: OpenView) => (
        <FirstScreen app="Notes" mark="N" view={view} onAction={() => undefined}>
          {dialog}
        </FirstScreen>
      );
      const { root } = render(app(base));
      const field = win.document.querySelector("input")! as unknown as EventTarget;
      act(() => root.render(app({ ...base, at: "choosing", server: null, back: true })));
      for (const k of ["Enter", "Escape"]) key(field, k);
      act(() => root.unmount());
    }
    expect(did).toEqual([]);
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

describe("CopyBox and SegmentedControl in the DOM", () => {
  const box = () => win.document.querySelector(".ck-copybox__box") as unknown as HTMLElement;
  const status = () => win.document.querySelector('.ck-copybox [role="status"]')?.textContent;

  it("copies by its button and by a click anywhere, but not when somebody marks a part", async () => {
    const copied: string[] = [];
    const { root, container } = render(<CopyBox label="Copy the prompt" value="Connect." onCopy={(t) => void copied.push(t)} />);
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Copy the prompt");
    await act(async () => button.click());
    expect(copied).toEqual(["Connect."]);
    expect(status()).toBe("Copied");
    await act(async () => (container.querySelector(".ck-copybox__text") as unknown as HTMLElement).click());
    expect(copied.length).toBe(2);
    const real = win.getSelection.bind(win);
    (win as unknown as { getSelection: () => unknown }).getSelection = () => ({ toString: () => "nect" });
    await act(async () => box().click());
    expect(copied.length).toBe(2);
    await act(async () => button.click()); // A press on the button is for all of it, whatever is marked.
    (win as unknown as { getSelection: unknown }).getSelection = real;
    expect(copied.length).toBe(3);
    act(() => root.unmount());
  });

  it("hands the browser a promise for text that is still being fetched", async () => {
    // Safari only lets a page write while it handles the press.
    const g2 = globalThis as unknown as Record<string, unknown>;
    const nav = win.navigator as unknown as Record<string, unknown>;
    const had = { item: g2.ClipboardItem, blob: g2.Blob, clipboard: nav.clipboard };
    const written: Record<string, Promise<Blob>>[] = [];
    g2.ClipboardItem = class {
      constructor(readonly data: Record<string, Promise<Blob>>) {}
    };
    Object.defineProperty(nav, "clipboard", {
      configurable: true,
      value: { write: async ([item]: { data: Record<string, Promise<Blob>> }[]) => (written.push(item!.data), void (await item!.data["text/plain"])) },
    });
    try {
      let give!: (text: string) => void;
      const { root } = render(<CopyBox label="Copy" value={() => new Promise<string>((r) => (give = r))} />);
      act(() => box().click());
      expect(written.length).toBe(1);
      expect(status()).toBe("Fetching…");
      await act(async () => give("late"));
      expect(await (await written[0]!["text/plain"]!).text()).toBe("late");
      expect(status()).toBe("Copied");
      act(() => root.unmount());
    } finally {
      g2.ClipboardItem = had.item;
      if (had.item === undefined) delete g2.ClipboardItem;
      Object.defineProperty(nav, "clipboard", { configurable: true, value: had.clipboard });
    }
  });

  it("chooses with the arrow keys, and is one stop for Tab", () => {
    const chosen: string[] = [];
    const options = [{ value: "read", label: "Read" }, { value: "write", label: "Write" }];
    const { root, container } = render(<SegmentedControl label="Access" value="read" options={options} onChange={(v) => chosen.push(v)} />);
    const [read, write] = [...container.querySelectorAll('[role="radio"]')] as HTMLButtonElement[];
    expect([read!.tabIndex, write!.tabIndex]).toEqual([0, -1]);
    key(read!, "ArrowRight");
    key(read!, "ArrowLeft"); // around the end
    expect(chosen).toEqual(["write", "write"]);
    expect(win.document.activeElement).toBe(write as never);
    act(() => root.unmount());
  });
});

describe("the page Agents in the DOM", () => {
  const KEY = "nt_ro_0123456789abcdef";
  type Props = Omit<Parameters<typeof Agents>[0], "data"> & AgentsData;
  const now = new Date("2026-03-04T14:45:00");
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const agent = (o: Partial<Props["agents"][number]>): Props["agents"][number] => ({
    id: "agent_1", name: "shop-builder", runs_in: "Flow, the shop", apps: ["shop"], access: "read", key: "key_ro", key_since: at(5000), registered_at: at(5000), last_used_at: at(3), ...o,
  });
  const shared: Props["keys"][number][] = [
    { id: "key_ro", access: "read", shared: true, holder: "All agents", made_at: at(90_000) },
    { id: "key_rw", access: "write", shared: true, holder: "All agents", made_at: at(90_000) },
  ];
  const text = () => (win.document.body.textContent ?? "").replace(/\s+/g, " ");
  const button = (name: string) =>
    [...win.document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name).at(-1) as unknown as HTMLButtonElement;
  const press = (name: string) => act(async () => button(name).click());
  const alert = () => win.document.querySelector('[role="alert"]')?.textContent;

  /** The page with an app around it that writes down what it was asked. */
  function page(o: Partial<Props> = {}) {
    const calls: unknown[][] = [];
    const copied: string[] = [];
    const note = (what: string) => (...args: unknown[]) => void calls.push([what, ...args]);
    const node = (more: Partial<Props> = {}) => {
      const { connect = { address: "http://192.0.2.10:8090/" }, projects = [{ id: "shop", name: "Shop" }, { id: "mail", name: "Mail" }], agents = [], keys = shared, ...rest } = { ...o, ...more };
      return <Agents
        app="Notes"
        connection={{ state: "live", serverLabel: "basil" }}
        data={{ connect, projects, agents, keys }}
        now={now}
        onFetchKey={async (access) => (calls.push(["fetch", access]), KEY)}
        onNewKey={note("new")}
        onStopKey={note("stop")}
        onSeen={note("seen")}
        onForget={note("forget")}
        onCopy={(t) => void copied.push(t)}
        {...rest}
      />;
    };
    const { root } = render(node());
    return { root, calls, copied, now: (more: Partial<Props>) => act(async () => root.render(node(more))) };
  }

  it("copies the prompt and the key for the access that is chosen, read at first", async () => {
    const { root, calls, copied } = page({ connect: { address: "http://192.0.2.10:8090/", can: { read: "read every note", write: "read every note, and write your own" } } });
    expect(win.document.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe("Read");
    expect(text()).toContain("Sees everything, changes nothing");
    expect(calls).toEqual([]); // no key is fetched before he copies it
    await press("Copy the prompt");
    await press("Copy the read key");
    expect(copied).toEqual([
      "You get READ access to Notes. With it you can read every note.\n\n" +
        "Open http://192.0.2.10:8090/llms.txt first. Then ask me for the key through your form for secrets, never in the chat. Register with it: which app or apps you work on, and who you are. Then tell me which access you have.",
      KEY,
    ]);
    await press("Write");
    await press("Copy the prompt");
    await press("Copy the write key");
    expect(copied[2]).toContain("You get WRITE access to Notes. With it you can read every note, and write your own.");
    expect(calls).toEqual([["fetch", "read"], ["fetch", "write"]]);
    act(() => root.unmount());
  });

  it("keeps the key out of the page, the log, the address and every storage", async () => {
    const said: unknown[] = [];
    const real = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const how of Object.keys(real) as (keyof typeof real)[]) console[how] = (...args: unknown[]) => void said.push(...args);
    try {
      const address = win.location.href;
      const { root, copied } = page();
      await press("Copy the read key");
      expect(copied).toEqual([KEY]);
      expect(text()).toContain("••••");
      expect(win.document.documentElement.outerHTML).not.toContain(KEY);
      expect([win.localStorage.length, win.sessionStorage.length, win.document.cookie, win.location.href]).toEqual([0, 0, "", address]);
      expect(said).toEqual([]);
      act(() => root.unmount());
    } finally {
      Object.assign(console, real);
    }
  });

  it("shows the key only when it can't be copied, and not after he has left", async () => {
    let broken = true;
    const { root } = page({
      onCopy: () => {
        if (broken) throw new Error("no clipboard");
      },
    });
    await press("Copy the read key");
    expect(alert()).toBe("It couldn't be copied. Select the text to copy it.");
    expect(text()).toContain(KEY);
    await press("Write");
    expect(text()).not.toContain(KEY);
    await press("Copy the write key");
    expect(text()).toContain(KEY);
    broken = false;
    await press("Copy the write key");
    expect(text()).not.toContain(KEY);
    expect(alert()).toBeUndefined();
    act(() => root.unmount());
  });

  it("fetches one key for a double press, however slow the server, and says when it can't", async () => {
    let settle!: { done: (key: string) => void; fail: (err: Error) => void };
    let fetched = 0;
    const { root, copied } = page({ onFetchKey: () => (fetched++, new Promise<string>((done, fail) => (settle = { done, fail }))) });
    await act(async () => {
      button("Copy the read key").click();
      button("Copy the read key").click();
    });
    await press("Copy the read key");
    expect(fetched).toBe(1);
    expect(text()).toContain("Fetching the key…");
    expect(button("Write").disabled).toBe(true); // or the key for read would come as the one for write
    await act(async () => settle.done(KEY));
    expect(copied).toEqual([KEY]);
    expect(button("Write").disabled).toBe(false);

    await press("Copy the read key");
    await act(async () => settle.fail(new Error("the server can't be reached")));
    expect(alert()).toBe("the server can't be reached");
    expect(copied.length).toBe(1);
    act(() => root.unmount());

    // He may leave while it is on its way.
    const gone = page({ onFetchKey: () => new Promise<string>((done, fail) => (settle = { done, fail })) });
    await press("Copy the read key");
    act(() => gone.root.unmount());
    await act(async () => settle.done(KEY));
    expect(win.document.documentElement.outerHTML).not.toContain(KEY);
  });

  it("marks who is new until he has seen it, and says so to the server once", async () => {
    const { root, calls, now: then } = page({ agents: [agent({ new: true })] });
    await act(async () => undefined);
    expect(text()).toContain("Shop New");
    await then({ agents: [agent({})] }); // the server knows now
    expect(text()).toContain("Shop New");
    expect(calls).toEqual([["seen", "agent_1"]]);
    act(() => root.unmount());
    const next = page({ agents: [agent({})] });
    expect(text()).not.toContain("Shop New");
    act(() => next.root.unmount());
  });

  it("has no way to remove an agent that would be back, and takes off one that is gone", async () => {
    const { root, calls } = page({
      agents: [agent({}), agent({ id: "agent_2", name: "old-one", last_used_at: at(31 * 24 * 60) }), agent({ id: "agent_3", name: "left-behind", key: "key_gone", tried: 3, tried_at: at(1) })],
    });
    expect(button("Take shop-builder off the list")).toBeUndefined();
    await press("Take old-one off the list");
    await press("Take left-behind off the list");
    expect(calls).toEqual([["forget", "agent_2"], ["forget", "agent_3"]]);
    act(() => root.unmount());
  });

  it("stops an older key only after he has confirmed it, and shows why it couldn't", async () => {
    const { root, calls } = page({
      keys: [...shared, { id: "key_old", access: "write", project: "mail", holder: "Codex", older: true }],
      onStopKey: async (id) => {
        calls.push(["stop", id]);
        throw new Error("the server can't be reached");
      },
    });
    expect(text()).toContain("Mail Codex, older keyWrite");
    await press("Stop the key of Codex");
    expect(calls).toEqual([]);
    expect(text()).toContain("Stop the key of Codex?");
    await press("Stop key");
    expect(calls).toEqual([["stop", "key_old"]]);
    expect(alert()).toBe("the server can't be reached");
    act(() => root.unmount());
  });

  it("shows whom a new key hits before it is made", async () => {
    const { root, calls } = page({
      agents: [agent({}), agent({ id: "agent_2", name: "away", last_used_at: at(40 * 24 * 60) }), agent({ id: "agent_3", name: "writer", access: "write", key: "key_rw" })],
      standsStill: (id) => (id === "agent_1" ? "2 runs waiting" : undefined),
    });
    await press("New read key");
    expect(text()).toContain("New read key for NotesThis agent uses the read key now. It hears from Notes that there is a new one, and asks you for it. The write key stays as it is.");
    expect(text()).toContain("shop-builder3 min agoShop2 runs waiting");
    expect(win.document.querySelector(".ck-agents__hits")!.textContent).not.toContain("writer");
    expect(text()).toContain("Change over without a breakThe old key works for 24 more hours");
    expect(text()).toContain("Stop the old key nowIf somebody else may have it. This agent stands still until it has the new one");
    await press("Make the new key");
    expect(calls).toEqual([["new", "key_ro", true]]);
    expect(button("Make the new key")).toBeUndefined();
    await press("Write");
    await press("New write key");
    await act(async () => (win.document.querySelectorAll('input[type="radio"]')[1] as unknown as HTMLInputElement).click());
    await press("Make the new key");
    expect(calls[1]).toEqual(["new", "key_rw", false]);
    act(() => root.unmount());

    const nobody = page();
    await press("New read key");
    expect(text()).toContain("No agent has used the read key in the last 30 days.");
    act(() => nobody.root.unmount());

    // Whoever has something waiting stands first, and when it can't be made that is said where it was asked for.
    const many = page({
      agents: [agent({ last_used_at: at(0) }), agent({ id: "agent_2", name: "waiter", last_used_at: at(5) }), agent({ id: "agent_3", name: "third" })],
      standsStill: (id) => (id === "agent_2" ? "2 runs waiting" : undefined),
      onNewKey: async () => {
        throw new Error("the server can't be reached");
      },
    });
    await press("New read key");
    expect([...win.document.querySelectorAll(".ck-agents__hits strong")].map((n) => n.textContent)).toEqual(["waiter", "shop-builder", "third"]);
    expect(text()).toContain("These 3 agents use the read key now. Each hears from Notes that there is a new one, and asks you for it.");
    expect(text()).toContain("All 3 stand still until they have the new one");
    await press("Make the new key");
    expect(win.document.querySelector('.ck-confirm [role="alert"]')?.textContent).toBe("the server can't be reached");
    await press("Cancel");
    expect(alert()).toBeUndefined();
    act(() => many.root.unmount());
  });

  it("shows who has come along to the new key", () => {
    const { root } = page({
      keys: [{ ...shared[0]!, id: "key_ro2", made_at: at(60) }, { ...shared[0]!, replaced_at: at(60), stops_at: at(-1380) }, shared[1]!],
      agents: [
        agent({ key: "key_ro2", key_since: at(4) }),
        agent({ id: "agent_2", name: "slow" }),
        agent({ id: "agent_3", name: "stuck", tried: 3, tried_at: at(1) }),
        agent({ id: "agent_4", name: "came-later", key: "key_ro2", registered_at: at(10), key_since: at(10) }),
      ],
    });
    const rows = [...win.document.querySelectorAll(".ck-agents__row")].map((r) => r.textContent);
    // On the day of the change it stands in place of the agent's name, as in the drawing.
    expect(rows[0]).toBe("Shop Has the new key since 2:41 PMRead3 min ago");
    expect(rows[1]).toBe("Shop Still on the old key, which works until 1:45 PM tomorrowRead3 min ago");
    expect(rows[2]).toContain("stuck, in Flow, the shopTried the old key 3 times, last at 2:44 PM");
    expect(rows[3]).toBe("Shop came-later, in Flow, the shopRead3 min ago");
    act(() => root.unmount());

    // Later the names are back, and only whoever was left behind is said to be.
    const later = page({
      keys: [{ ...shared[0]!, id: "key_ro2", made_at: at(1500) }, shared[1]!],
      agents: [agent({ key: "key_ro2", key_since: at(1400) }), agent({ id: "agent_2", name: "slow", last_used_at: at(1450) })],
    });
    const after = [...win.document.querySelectorAll(".ck-agents__row")].map((r) => r.textContent);
    expect(after[0]).toBe("Shop shop-builder, in Flow, the shopRead3 min ago");
    expect(after[1]).toContain("slow, in Flow, the shopHas only the old key, which has stopped");
    expect(button("Take slow off the list")).toBeDefined();
    act(() => later.root.unmount());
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
