import { afterAll, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * DOM interaction tests for the stateful pieces: AppShell keyboard shortcuts
 * and the mobile drawer, CommandPalette keyboard navigation, ConfirmDialog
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
const { PreviewHarness } = await import("../src/preview/PreviewHarness.js");
const { CommandPalette, rankCommands } = await import("../src/command/CommandPalette.js");
const { ConfirmDialog } = await import("../src/confirm/ConfirmDialog.js");
const { InlineConfirm } = await import("../src/confirm/InlineConfirm.js");
const { ConversationBoard } = await import("../src/conversation/ConversationBoard.js");
const { Icon } = await import("../src/primitives/Icon.js");
const { DashboardSquare01Icon } = await import("@hugeicons/core-free-icons");
const { Dialog } = await import("../src/primitives/Dialog.js");
const { AccessRequests, ConnectAgent, ProjectKeys } = await import("../src/access/index.js");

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
  it("toggles the rail with Cmd+\\ and selects nav items with Cmd+1..9", () => {
    const selected: string[] = [];
    const { root, container } = render(
      <AppShell
        brand={{ name: "Kit", mark: <Icon icon={DashboardSquare01Icon} size={14} /> }}
        groups={[
          { id: "views", heading: "Views", collapsible: true, count: 2, items: [
            { id: "overview", label: "Overview", icon: <Icon icon={DashboardSquare01Icon} />, shortcutIndex: 1 },
            { id: "servers", label: "Servers", icon: <Icon icon={DashboardSquare01Icon} />, shortcutIndex: 2 },
          ] },
        ]}
        activeId="overview"
        onSelect={(id) => selected.push(id)}
        connection={{ state: "live", serverLabel: "srv", onOpenSettings: () => undefined }}
      >
        <p>Body</p>
      </AppShell>,
    );
    const shell = container.querySelector(".ck-shell") as HTMLElement;
    expect(shell.getAttribute("data-collapsed")).toBeNull();
    key(win, "\\", { metaKey: true });
    expect(shell.getAttribute("data-collapsed")).toBe("true");
    key(win, "\\", { metaKey: true });
    expect(shell.getAttribute("data-collapsed")).toBeNull();
    key(win, "2", { metaKey: true, code: "Digit2" });
    expect(selected).toEqual(["servers"]);
    act(() => root.unmount());
  });

  it("forceMobile switches to the top bar + drawer without a matchMedia hit", () => {
    const { root, container } = render(
      <AppShell
        brand={{ name: "Kit", mark: null }}
        groups={[{ id: "views", heading: "Views", items: [{ id: "overview", label: "Overview", icon: null }] }]}
        activeId="overview"
        onSelect={() => undefined}
        connection={{ state: "live", serverLabel: "srv", onOpenSettings: () => undefined }}
        forceMobile
      >
        <p>Body</p>
      </AppShell>,
    );
    expect(container.querySelector(".ck-shell")?.getAttribute("data-mobile")).toBe("true");
    expect(container.querySelector(".ck-topbar")).toBeTruthy();
    expect(container.querySelector(".ck-rail")).toBeNull();
    // The top bar menu button opens the slide-over drawer.
    const menu = container.querySelector(".ck-topbar button") as HTMLButtonElement;
    act(() => menu.click());
    expect(container.querySelector(".ck-drawer")).toBeTruthy();
    expect(container.querySelector(".ck-drawer #ck-rail") ?? container.querySelector(".ck-drawer .ck-rail")).toBeTruthy();
    // Esc closes the drawer.
    key(win, "Escape");
    expect(container.querySelector(".ck-drawer")).toBeNull();
    act(() => root.unmount());
  });

  it("closes the inspector on Esc", () => {
    let closed = 0;
    const { root } = render(
      <AppShell
        brand={{ name: "Kit", mark: null }}
        groups={[]}
        activeId="x"
        onSelect={() => undefined}
        connection={{ state: "live", serverLabel: "srv", onOpenSettings: () => undefined }}
        inspector={<aside className="ck-inspector">Inspector</aside>}
        inspectorOpen
        onCloseInspector={() => closed++}
      >
        <p>Body</p>
      </AppShell>,
    );
    key(win, "Escape");
    expect(closed).toBe(1);
  });
});

describe("PreviewHarness viewport toggle in the DOM", () => {
  it("toggling the 375px viewport flips AppShell into mobile top bar + drawer mode", async () => {
    const { root, container } = render(<PreviewHarness scenario="populated" />);
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    const shell = () => win.document.querySelector(".ck-shell") as HTMLElement | null;
    expect(shell()?.getAttribute("data-mobile")).toBeNull();
    expect(win.document.querySelector(".ck-topbar")).toBeNull();
    const phone = [...win.document.querySelectorAll(".ck-preview__seg button")].find((b) => b.textContent === "375") as HTMLButtonElement;
    expect(phone).toBeTruthy();
    act(() => phone.click());
    expect(win.document.querySelector(".ck-preview")?.getAttribute("data-viewport")).toBe("phone");
    expect(shell()?.getAttribute("data-mobile")).toBe("true");
    expect(win.document.querySelector(".ck-topbar")).toBeTruthy();
    // Back to the desktop viewport restores the rail.
    const desktop = [...win.document.querySelectorAll(".ck-preview__seg button")].find((b) => b.textContent === "1360") as HTMLButtonElement;
    act(() => desktop.click());
    expect(shell()?.getAttribute("data-mobile")).toBeNull();
    expect(win.document.querySelector(".ck-topbar")).toBeNull();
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

describe("AppShell href navigation in the DOM", () => {
  it("calls onSelect for a plain left click on a real href and ignores modified clicks", () => {
    const selected: string[] = [];
    const { root, container } = render(
      <AppShell
        brand={{ name: "Kit", mark: null }}
        groups={[{ id: "views", heading: "Views", items: [{ id: "overview", label: "Overview", icon: null, href: "/overview", testId: "nav-overview" }] }]}
        activeId="overview"
        onSelect={(id: string) => selected.push(id)}
        connection={{ state: "live", serverLabel: "srv", onOpenSettings: () => undefined }}
      >
        <p>Body</p>
      </AppShell>,
    );
    const link = container.querySelector('[data-testid="nav-overview"]') as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/overview");
    act(() => link.click());
    expect(selected).toEqual(["overview"]);
    act(() => {
      link.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }) as unknown as Event);
    });
    expect(selected).toEqual(["overview"]);
    act(() => root.unmount());
  });
});

describe("PreviewHarness overlayOnly in the DOM", () => {
  it("renders no shell chrome when overlayOnly is set", () => {
    const { root, container } = render(<PreviewHarness scenario="populated" overlayOnly />);
    expect(container.querySelector(".ck-preview__overlay")).toBeTruthy();
    expect(container.querySelector(".ck-shell")).toBeNull();
    expect(container.querySelector(".ck-rail")).toBeNull();
    expect(container.querySelector(".ck-preview__bar")).toBeTruthy();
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

  it("copies the prompt for the access that was tapped, and shows it when it can't", async () => {
    const copied: string[] = [];
    const say = (onCopy: (text: string) => void) => render(<ConnectAgent app="Notes" base="http://192.0.2.10:8090" onCopy={onCopy} />);
    const { root } = say((text) => void copied.push(text));
    await act(async () => press("Copy prompt for read"));
    await act(async () => press("Copy prompt for write"));
    expect(copied.map((text) => text.split(" ").slice(0, 3).join(" "))).toEqual(["Get READ access", "Get WRITE access"]);
    expect(win.document.querySelectorAll("details[open]").length).toBe(0);
    act(() => root.unmount());

    const { root: broken } = say(() => {
      throw new Error("no clipboard");
    });
    await act(async () => press("Copy prompt for write"));
    expect(win.document.querySelector("details[open]")?.textContent).toContain("Get WRITE access");
    expect(win.document.querySelector('[role="status"]')?.textContent).toBe("It couldn't be copied. Select the text to copy it.");
    act(() => broken.unmount());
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
