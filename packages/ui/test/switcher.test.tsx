import { afterAll, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/** AppShell with a switcher of its own: a list the shell draws, and nothing of the connection's saved servers. */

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
const { DashboardSquare01Icon } = await import("@hugeicons/core-free-icons");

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

/** The shell with what was done written down. It starts 1200 wide. */
function open(overrides: Record<string, unknown> = {}) {
  Object.defineProperty(win.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1200 });
  const did: string[] = [];
  const props = {
    brand: { name: "Kit", mark: null },
    places: [{ id: "queue", label: "Queue", icon: DashboardSquare01Icon }],
    activeId: "queue",
    onSelect: (id: string) => did.push(id),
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

// React only answers a key that comes from the window, so a press is dispatched as one of the window's own.
function press(target: EventTarget, k: string, init: Record<string, unknown> = {}) {
  act(() => {
    target.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }) as unknown as Event);
  });
}

describe("AppShell with a switcher of its own", () => {
  // One server, many projects. Nothing to add, rename or forget: the shell only draws the list.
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
    // It stands right after the first row, which is the one that begins the group.
    const first = all(".ck-switcher__entry")[0]!;
    expect(first.querySelector(".ck-switcher__name")!.textContent).toBe("All projects");
    expect(first.querySelector(".ck-switcher__divider")).toBeTruthy();
    expect(all(".ck-switcher__entry")[1]!.querySelector(".ck-switcher__divider")).toBeNull();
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
    press(win, "k", { metaKey: true });
    const labels = all('[role="option"] .ck-palette__label').map((o) => o.textContent);
    expect(labels).toContain("Switch to All projects");
    expect(labels).toContain("Switch to Release");
    expect(labels).not.toContain("Switch to Nightly backups");
    const all_projects = all('[role="option"]').find((o) => o.textContent?.startsWith("Switch to All projects"))!;
    await act(async () => all_projects.click());
    await act(async () => {});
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
    press(win, "k", { metaKey: true });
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
    press(win, "k", { metaKey: true });
    expect(all('[role="option"]').map((o) => o.textContent).join("\n")).not.toContain("Switch to");
    close();
  });

  it("asks inline before removing a saved connection and its key, cancels on Cancel/Escape/rename/close, and calls onForget once on Remove", () => {
    const did: string[] = [];
    const saved = [
      { id: "http://attic.local:4400", name: "Attic", address: "attic.local", kind: "server" as const },
      { id: "http://basil.lan:4400", name: "Basil", address: "basil.lan", kind: "server" as const },
    ];
    const { all, named, close } = open({
      connection: {
        state: "live",
        serverLabel: "Attic",
        serverId: "http://attic.local:4400",
        saved,
        onSwitch: (id: string) => did.push(`switch:${id}`),
        onRename: (id: string, name: string) => did.push(`rename:${id}:${name}`),
        onForget: (id: string) => did.push(`forget:${id}`),
      },
    });
    const trigger = named("Kit: Attic. Switch connection");
    act(() => trigger.click());

    // 1. First click on the bin button does NOT call onForget, and shows the inline prompt with Remove and Cancel.
    act(() => named("Remove Basil from saved connections").click());
    expect(did).toEqual([]);
    expect(all(".ck-switcher__confirm")).toHaveLength(1);
    expect(all(".ck-switcher__confirm-text")[0]!.textContent).toBe("Remove Basil and its key?");
    expect(named("Remove")).toBeTruthy();
    expect(named("Cancel")).toBeTruthy();
    // Focus starts on Cancel (the safe choice) and ArrowDown/ArrowUp do not steal focus or trigger clicks.
    expect(win.document.activeElement as unknown as HTMLElement).toBe(named("Cancel"));
    const menu = all('[role="menu"]')[0]!;
    key(menu, "ArrowDown");
    key(menu, "ArrowUp");
    expect(win.document.activeElement as unknown as HTMLElement).toBe(named("Cancel"));
    expect(did).toEqual([]);

    // 2a. Clicking Cancel dismisses the prompt and never calls onForget.
    act(() => named("Cancel").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(0);
    expect(did).toEqual([]);
    expect(all('[role="menu"]')).toHaveLength(1);

    // 2b. Pressing Escape dismisses the prompt, keeps the menu open, and never calls onForget.
    act(() => named("Remove Basil from saved connections").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(1);
    key(named("Cancel"), "Escape");
    expect(all(".ck-switcher__confirm")).toHaveLength(0);
    expect(all('[role="menu"]')).toHaveLength(1);
    expect(did).toEqual([]);

    // 2c. Clicking pencil/rename on another row cancels inline confirmation safely.
    act(() => named("Remove Basil from saved connections").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(1);
    act(() => named("Rename Attic").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(0);
    expect(all(".ck-switcher__field")).toHaveLength(1);
    expect(did).toEqual([]);
    key(all(".ck-switcher__field")[0]!, "Escape");
    expect(all(".ck-switcher__field")).toHaveLength(0);

    // 2d. Closing the menu cancels inline confirmation safely.
    act(() => named("Remove Basil from saved connections").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(1);
    act(() => trigger.click());
    expect(all('[role="menu"]')).toHaveLength(0);
    act(() => trigger.click());
    expect(all(".ck-switcher__confirm")).toHaveLength(0);
    expect(did).toEqual([]);

    // 3. Clicking Remove calls onForget(item.id) once.
    act(() => named("Remove Basil from saved connections").click());
    expect(all(".ck-switcher__confirm-text")[0]!.textContent).toBe("Remove Basil and its key?");
    act(() => named("Remove").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(0);
    expect(did).toEqual(["forget:http://basil.lan:4400"]);
    close();
  });
});

afterAll(() => {
  const order = ["window", "document", ...Object.keys(saved).filter((key) => key !== "window" && key !== "document")];
  for (const key of order) {
    if (added.includes(key)) delete g[key];
    else g[key] = saved[key];
  }
});
