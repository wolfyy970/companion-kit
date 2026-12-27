import { describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installDOM } from "./dom.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/** AppShell with a switcher of its own: a list the shell draws, and nothing of the connection's saved servers. */

const win = installDOM();

// React needs these before it is imported by the components under test.
const React = await import("react");
const { createRoot: mount } = await import("react-dom/client");
const { AppShell } = await import("../src/shell/AppShell.js");
const { projectSwitcher } = await import("../src/index.js");
const { switcherIcon } = await import("../src/shell/AppSwitcher.js");
const { Icon } = await import("../src/primitives/Icon.js");
const { Add01Icon, ServerStack01Icon, CheckmarkCircle02Icon, DashboardSquare01Icon, Layers01Icon, Settings01Icon, Tick01Icon } = await import("@hugeicons/core-free-icons");

function iconMarkup(icon: Parameters<typeof Icon>[0]["icon"]): string {
  const div = win.document.createElement("div");
  const root = mount(div);
  act(() => root.render(<Icon icon={icon} size={16} />));
  const markup = div.querySelector("svg")?.innerHTML ?? "";
  act(() => root.unmount());
  return markup;
}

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

describe("projectSwitcher", () => {
  const store = { id: "store", name: "Storefront", detail: "Orders", icon: Settings01Icon, badge: "3" };
  const billing = { id: "billing", name: "Billing" };
  const onSelect = () => undefined;

  it("keeps empty and single-project menus useful, with or without All", () => {
    const empty = { projects: [], onSelect };
    expect(projectSwitcher(empty)).toBeUndefined();
    const onAddProject = () => undefined;
    const menu = projectSwitcher({ ...empty, onAddProject })!;
    expect(menu.items[0]).toMatchObject({ id: "all", name: "All projects", kind: "all", canRename: false, canForget: false });
    expect(menu.onAdd).toBe(onAddProject);
    expect(menu.addLabel).toBe("Add a project…");
    const { all, close } = open({ switcher: projectSwitcher({ ...empty, allLabel: null, onAddProject }) });
    const trigger = all(".ck-rail__switcher .ck-switcher__button")[0]!;
    expect(trigger.textContent).toBe("Switch project");
    act(() => trigger.click());
    expect(all('[role="menuitemradio"]')).toHaveLength(0);
    expect(all('[role="menuitem"]')[0]!.textContent).toBe("Add a project…");
    close();

    const single = projectSwitcher({ projects: [store], onSelect, allLabel: null })!;
    expect(single.activeId).toBe("store");
    expect(single.items).toEqual([{ ...store, kind: "item", canRename: false, canForget: false }]);
    const change = projectSwitcher({ ...empty, connection: { state: "live", onChangeServer: onSelect } })!;
    expect(change.onAdd).toBe(onSelect);
    expect(change.addLabel).toBe("Open another server…");
    expect(change.extraActions).toBeUndefined();
  });

  it("separates projects from other saved servers and only edits known servers", () => {
    const did: string[] = [];
    const menu = projectSwitcher({
      projects: [store, billing], activeId: store.id, allId: "any", allLabel: "Everything", allBadge: "2",
      onSelect: (id) => did.push(id),
      connection: {
        state: "live", serverId: "a", saved: [{ id: "a", name: "Current" }, { id: "b", name: "Warehouse" }],
        onSwitch: (id) => did.push(`switch:${id}`),
        onRename: (id, name) => did.push(`rename:${id}:${name}`),
        onForget: (id) => did.push(`forget:${id}`),
      },
    })!;
    expect(menu.items.map((row) => row.id)).toEqual(["any", "store", "billing", "server:b"]);
    expect(menu.items[0]).toMatchObject({ name: "Everything", badge: "2" });
    expect(menu.items[2]!.dividerAfter).toBe(true);
    const { all, close } = open({ switcher: menu });
    const trigger = all(".ck-rail__brand + .ck-rail__switcher .ck-switcher__button")[0]!;
    expect(trigger.querySelector(".ck-switcher__current")!.textContent).toBe("Storefront");
    expect(trigger.querySelector("svg")!.innerHTML).toBe(iconMarkup(Settings01Icon));
    act(() => trigger.click());
    expect(all(".ck-switcher__acts")).toHaveLength(1);
    expect(all('[aria-label="Rename Warehouse"]')).toHaveLength(1);
    for (const id of ["any", "billing", "server:a", "server:b"]) {
      menu.onRename!(id, "New");
      menu.onForget!(id);
    }
    menu.onSelect("any");
    menu.onSelect("billing");
    key(all('[data-id="server:b"]')[0]!, " ");
    expect(did).toEqual(["rename:b:New", "forget:b", "any", "billing", "switch:b"]);
    expect(all('[role="menu"]')).toHaveLength(0);
    close();
  });

  it("offers the same ordered footer actions by keyboard and in Cmd+K", async () => {
    const did: string[] = [];
    const switcher = projectSwitcher({
      projects: [store], activeId: store.id, onSelect,
      onAddProject: () => did.push("project"), addProjectDetail: "Start empty",
      connection: {
        state: "live", serverId: "a", saved: [{ id: "a", name: "Current" }, { id: "b", name: "Warehouse" }],
        onSwitch: (id) => did.push(id), onChangeServer: () => did.push("server"),
      },
    })!;
    expect(switcher.extraActions?.[0]?.id).toBe("open-server");
    const { all, close } = open({ switcher });
    const trigger = all(".ck-switcher__button")[0]!;
    act(() => trigger.click());
    const actions = all('[role="menuitem"]');
    expect(actions.map((a) => a.textContent)).toEqual(["Add a project…Start empty", "Open another server…"]);
    expect(actions[0]!.querySelector("svg")!.innerHTML).toBe(iconMarkup(Add01Icon));
    expect(actions[1]!.querySelector("svg")!.innerHTML).toBe(iconMarkup(ServerStack01Icon));
    key(trigger, "End");
    expect(win.document.activeElement as unknown as HTMLElement).toBe(actions[1]!);
    key(actions[1]!, "ArrowUp");
    expect(win.document.activeElement as unknown as HTMLElement).toBe(actions[0]!);
    act(() => actions[0]!.click());
    expect(all('[role="menu"]')).toHaveLength(0);
    for (const label of ["Add a project…", "Open another server…"]) {
      press(win, "k", { metaKey: true });
      const option = all('[role="group"][aria-label="Switch"] [role="option"]').find((o) => o.textContent?.startsWith(label))!;
      await act(async () => option.click());
    }
    expect(did).toEqual(["project", "project", "server"]);
    close();
  });
});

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
    const trigger = named("Switch project, Nightly backups is open");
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
    act(() => named("Kit: Notes. Switch connection").click());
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

  it("uses a neutral icon for unselected kind='item' rows, puts Tick01Icon only on the active row, and supports custom item.icon", () => {
    expect(switcherIcon("item")).toBe(Layers01Icon);
    expect(switcherIcon("item")).not.toBe(CheckmarkCircle02Icon);
    expect(switcherIcon("item")).not.toBe(Tick01Icon);

    const tickSvg = iconMarkup(Tick01Icon);
    const checkCircleSvg = iconMarkup(CheckmarkCircle02Icon);
    const layersSvg = iconMarkup(Layers01Icon);
    const customSvg = iconMarkup(Settings01Icon);
    expect(tickSvg).toBeTruthy();
    expect(layersSvg).not.toBe(tickSvg);
    expect(layersSvg).not.toBe(checkCircleSvg);
    expect(customSvg).not.toBe(layersSvg);

    const did: string[] = [];
    const items = [
      { id: "all", name: "All projects", kind: "all" as const },
      { id: "p-active", name: "Nightly backups", kind: "item" as const },
      { id: "p-other", name: "Release", kind: "item" as const },
      { id: "p-custom", name: "Custom workspace", kind: "item" as const, icon: Settings01Icon },
    ];
    const { all, named, close } = withSwitcher(did, { activeId: "p-active", items });
    act(() => named("Kit: Nightly backups. Switch connection").click());

    const rows = all('[role="menuitemradio"]');
    expect(rows).toHaveLength(4);
    const rowSvg = (idx: number) => rows[idx]!.querySelector(".ck-switcher__icon svg")?.innerHTML ?? "";

    // Only the active row renders the selected checkmark (Tick01Icon).
    expect(rowSvg(1)).toBe(tickSvg);
    expect(rowSvg(0)).not.toBe(tickSvg);
    expect(rowSvg(0)).not.toBe(checkCircleSvg);

    // Unselected kind="item" row uses the neutral Layers01Icon, never a check icon.
    expect(rowSvg(2)).toBe(layersSvg);
    expect(rowSvg(2)).not.toBe(tickSvg);
    expect(rowSvg(2)).not.toBe(checkCircleSvg);

    // Custom item.icon overrides the default icon for that row.
    expect(rowSvg(3)).toBe(customSvg);
    expect(rowSvg(3)).not.toBe(layersSvg);
    expect(rowSvg(3)).not.toBe(tickSvg);

    // Cmd+K switch entries also honor the custom item.icon.
    press(win, "k", { metaKey: true });
    const customOption = all('[role="option"]').find((o) => o.textContent?.startsWith("Switch to Custom workspace"))!;
    expect(customOption.querySelector("svg")?.innerHTML).toBe(customSvg);
    close();
  });

  it("honors per-row canRename and canForget flags while keeping default actions backwards compatible", () => {
    const did: string[] = [];
    const items = [
      { id: "all", name: "All projects", kind: "all" as const, canRename: false, canForget: false, dividerAfter: true },
      { id: "no-rename", name: "Staging", kind: "server" as const, canRename: false },
      { id: "no-forget", name: "Production", kind: "server" as const, canForget: false },
      { id: "default-row", name: "Attic", kind: "server" as const },
      { id: "explicit-row", name: "Basil", kind: "server" as const, canRename: true, canForget: true },
    ];
    const { all, named, close } = withSwitcher(did, {
      activeId: "default-row",
      items,
      onRename: (id: string, name: string) => did.push(`rename:${id}:${name}`),
      onForget: (id: string) => did.push(`forget:${id}`),
    });

    act(() => named("Kit: Attic. Switch connection").click());

    // Row with both false hides both actions and renders no action container.
    const allRow = all(".ck-switcher__row")[0]!;
    expect(allRow.querySelector(".ck-switcher__acts")).toBeNull();
    expect(named("Rename All projects")).toBeUndefined();
    expect(named("Remove All projects from saved connections")).toBeUndefined();

    // Row with canRename: false hides only rename.
    expect(named("Rename Staging")).toBeUndefined();
    expect(named("Remove Staging from saved connections")).toBeTruthy();

    // Row with canForget: false hides only remove.
    expect(named("Rename Production")).toBeTruthy();
    expect(named("Remove Production from saved connections")).toBeUndefined();

    // Rows with undefined (default) or true show both buttons.
    expect(named("Rename Attic")).toBeTruthy();
    expect(named("Remove Attic from saved connections")).toBeTruthy();
    expect(named("Rename Basil")).toBeTruthy();
    expect(named("Remove Basil from saved connections")).toBeTruthy();

    // Sibling server row rename and remove still work end-to-end.
    act(() => named("Rename Basil").click());
    const field = all(".ck-switcher__field")[0] as unknown as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(field, "Basil Two");
      field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
    act(() => field.form!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event));
    expect(did).toEqual(["rename:explicit-row:Basil Two"]);

    act(() => named("Remove Basil from saved connections").click());
    expect(all(".ck-switcher__confirm-text")[0]!.textContent).toBe("Remove Basil and its key?");
    act(() => named("Remove").click());
    expect(did).toEqual(["rename:explicit-row:Basil Two", "forget:explicit-row"]);
    close();
  });

  it("drops active rename and confirm state if a row's canRename or canForget turns false", () => {
    Object.defineProperty(win.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1200 });
    const did: string[] = [];
    const build = (canRename: boolean, canForget: boolean) => (
      <AppShell
        brand={{ name: "Kit", mark: null }}
        places={[{ id: "queue", label: "Queue", icon: DashboardSquare01Icon }]}
        activeId="queue"
        onSelect={() => undefined}
        connection={{ state: "live", serverLabel: "basil" }}
        switcher={{
          activeId: "a",
          items: [
            { id: "a", name: "Attic", kind: "server" },
            { id: "b", name: "Basil", kind: "server", canRename, canForget },
          ],
          onSelect: (id) => did.push(`go:${id}`),
          onRename: (id, name) => did.push(`rename:${id}:${name}`),
          onForget: (id) => did.push(`forget:${id}`),
        }}
      >
        <p>Body</p>
      </AppShell>
    );
    const { root } = render(build(true, true));
    const all = (selector: string) => [...win.document.querySelectorAll(selector)] as unknown as HTMLElement[];
    const named = (name: string) => all("a,button").find((e) => (e.getAttribute("aria-label") ?? e.textContent) === name)!;

    act(() => named("Kit: Attic. Switch connection").click());
    act(() => named("Rename Basil").click());
    expect(all(".ck-switcher__field")).toHaveLength(1);
    act(() => root.render(build(false, true)));
    expect(all(".ck-switcher__field")).toHaveLength(0);

    act(() => named("Remove Basil from saved connections").click());
    expect(all(".ck-switcher__confirm")).toHaveLength(1);
    act(() => root.render(build(false, false)));
    expect(all(".ck-switcher__confirm")).toHaveLength(0);
    expect(did).toEqual([]);
    act(() => root.unmount());
  });

  it("shows what is open in the narrow top bar and announces it on the switcher button", () => {
    Object.defineProperty(win.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 390 });
    const items = [
      { id: "all", name: "Everything", kind: "all" as const, dividerAfter: true },
      { id: "p-1", name: "Postcards", kind: "item" as const },
      { id: "p-long", name: "An exceptionally long project name that must truncate cleanly on phones", kind: "item" as const },
    ];
    const renderNarrow = (activeId: string, openName?: string) => (
      <AppShell
        brand={{ name: "Kit", mark: null, open: openName }}
        places={[{ id: "queue", label: "Queue", icon: DashboardSquare01Icon }]}
        activeId="queue"
        onSelect={() => undefined}
        connection={{ state: "live", serverLabel: "basil" }}
        switcher={{ label: "Switch project", activeId, items, onSelect: () => undefined }}
      >
        <p>Body</p>
      </AppShell>
    );

    const { root } = render(renderNarrow("p-1", "Postcards"));
    const all = (selector: string) => [...win.document.querySelectorAll(selector)] as unknown as HTMLElement[];
    const named = (name: string) => all("a,button").find((e) => (e.getAttribute("aria-label") ?? e.textContent) === name)!;

    // The current project belongs in the button, not a duplicate line under the brand.
    expect(all(".ck-topbar")).toHaveLength(1);
    expect(all(".ck-topbar .ck-topbar__brand-text .ck-rail__brand-name")[0]?.textContent).toBe("Kit");
    expect(all(".ck-topbar .ck-switcher__current")[0]?.textContent).toBe("Postcards");
    expect(all(".ck-topbar .ck-rail__brand-open")).toHaveLength(0);
    act(() => named("Switch project, Postcards is open").click());
    const menu = all(".ck-topbar .ck-switcher__menu")[0]!;
    key(menu, "Escape");
    expect(all(".ck-switcher__menu")).toHaveLength(0);
    act(() => named("Open navigation").click());
    const drawerTrigger = all(".ck-drawer .ck-rail__switcher .ck-switcher__button")[0]!;
    expect(drawerTrigger.textContent).toBe("Postcards");
    act(() => drawerTrigger.click());
    expect(all(".ck-drawer .ck-switcher__menu")).toHaveLength(1);
    act(() => named("Close navigation").click());

    // 2. Also shows "Everything" when Everything is open (both via brand.open and via active switcher item fallback).
    act(() => root.render(renderNarrow("all", "Everything")));
    expect(all(".ck-topbar .ck-switcher__current")[0]?.textContent).toBe("Everything");
    expect(named("Switch project, Everything is open")).toBeTruthy();

    // 3. Falls back to the active switcher item's name when brand.open is omitted.
    act(() => root.render(renderNarrow("p-long", undefined)));
    expect(all(".ck-topbar .ck-switcher__current")[0]?.textContent).toBe(
      "An exceptionally long project name that must truncate cleanly on phones",
    );
    expect(named("Switch project, An exceptionally long project name that must truncate cleanly on phones is open")).toBeTruthy();

    act(() => root.unmount());
  });
});

function findChromiumBinary(): string | null {
  const candidates: string[] = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (existsSync("/ms-playwright")) {
    for (const entry of readdirSync("/ms-playwright")) {
      if (entry.startsWith("chromium-")) {
        candidates.push(join("/ms-playwright", entry, "chrome-linux64", "chrome"));
        candidates.push(join("/ms-playwright", entry, "chrome-linux", "chrome"));
      }
      if (entry.startsWith("chromium_headless_shell-")) {
        candidates.push(join("/ms-playwright", entry, "chrome-linux64", "chrome-headless-shell"));
        candidates.push(join("/ms-playwright", entry, "chrome-linux", "headless_shell"));
      }
    }
  }
  candidates.push(
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  );
  return candidates.find((p) => existsSync(p)) ?? null;
}

const CHROMIUM_BIN = findChromiumBinary();

describe("AppSwitcher real Chromium hit-test (desktop and narrow phones)", () => {
  it.skipIf(!CHROMIUM_BIN)(
    "paints and receives real pointer clicks above z-index page overlays, keeps Dialog above menu, and renders narrow topbar open label without overflow",
    async () => {
      const uiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
      const tmpDir = join(uiRoot, `.switcher-hit-test-${process.pid}`);
      mkdirSync(tmpDir, { recursive: true });
      const harnessPath = join(tmpDir, "harness.tsx");
      const bundlePath = join(tmpDir, "bundle.js");

      const css = [
        readFileSync(join(uiRoot, "src/tokens/tokens.css"), "utf8"),
        readFileSync(join(uiRoot, "src/shell/shell.css"), "utf8"),
        readFileSync(join(uiRoot, "src/conversation/conversation.css"), "utf8"),
      ].join("\n");

      writeFileSync(
        harnessPath,
        `import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "../src/shell/AppShell.js";
import { Dialog } from "../src/primitives/Dialog.js";
import { DashboardSquare01Icon, Settings01Icon } from "@hugeicons/core-free-icons";

function Harness() {
  const [activeId, setActiveId] = useState("p-1");
  const [selected, setSelected] = useState<string[]>([]);
  const [pageHits, setPageHits] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);

  const items = [
    { id: "all", name: "Everything", kind: "all" as const, dividerAfter: true, canRename: false, canForget: false },
    { id: "p-1", name: "Postcards", kind: "item" as const },
    { id: "p-2", name: "Release", kind: "item" as const },
    { id: "p-3", name: "An exceptionally long project name that must truncate cleanly on phones", kind: "item" as const, icon: Settings01Icon },
  ];
  const openName = items.find((i) => i.id === activeId)?.name;

  return (
    <div className="ck-root" style={{ width: "100vw", height: "100vh" }}>
      <AppShell
        brand={{ name: "Kit", mark: null, open: openName }}
        places={[{ id: "queue", label: "Queue", icon: DashboardSquare01Icon }]}
        activeId="queue"
        onSelect={() => undefined}
        connection={{ state: "live", serverLabel: "basil" }}
        onRefresh={() => undefined}
        switcher={{
          label: "Switch project",
          activeId,
          items,
          onSelect: (id) => {
            setActiveId(id);
            setSelected((prev) => [...prev, id]);
          },
          onRename: () => undefined,
          onForget: () => undefined,
        }}
      >
        <div style={{ position: "relative", minHeight: "100vh", padding: 0 }}>
          <div
            id="sticky-z20"
            onClick={() => setPageHits((n) => n + 1)}
            style={{ position: "sticky", top: 0, zIndex: 20, height: "160px", background: "var(--color-well)", padding: "16px" }}
          >
            Sticky header (z-index: 20)
          </div>
          <div
            id="rel-z25"
            onClick={() => setPageHits((n) => n + 1)}
            style={{ position: "relative", zIndex: 25, marginTop: "-140px", height: "420px", background: "var(--color-surface)", padding: "16px" }}
          >
            <div id="status-readout" data-active={activeId} data-selected={selected.join(",")} data-page-hits={String(pageHits)} />
            <button id="toggle-dialog" type="button" onClick={(e) => { e.stopPropagation(); setDialogOpen((v) => !v); }}>
              Toggle Dialog
            </button>
          </div>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="Modal Layer Check">
            <p>Dialog sits above switcher menu</p>
          </Dialog>
        </div>
      </AppShell>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
`,
      );

      let server: http.Server | undefined;
      let proc: ReturnType<typeof spawn> | undefined;
      try {
        const built = await Bun.build({ entrypoints: [harnessPath], target: "browser" });
        if (!built.success) {
          throw new Error(`Harness build failed: ${built.logs.map((l) => l.message).join("\n")}`);
        }
        const js = await built.outputs[0]!.text();
        writeFileSync(bundlePath, js);
        const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;padding:0;width:100%;height:100%;}\n${css}</style></head><body><div id="root"></div><script type="module">${js.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;

        server = http.createServer((_req, res) => {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(html);
        });
        await new Promise<void>((resolveListen) => server!.listen(0, "127.0.0.1", () => resolveListen()));
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const pageUrl = `http://127.0.0.1:${port}/`;

        proc = spawn(
          CHROMIUM_BIN!,
          [
            "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
            // Chrome requires an isolated profile for debugging. Never attach to an existing browser.
            `--user-data-dir=${join(tmpDir, "profile")}`, "--no-first-run", "--remote-debugging-port=0", "about:blank",
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        );

        let stderr = "";
        const wsUrl = await new Promise<string>((resolveWs, rejectWs) => {
          const timer = setTimeout(() => rejectWs(new Error(`Timed out starting Chromium: ${stderr}`)), 15000);
          proc!.stderr!.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
            const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) {
              clearTimeout(timer);
              resolveWs(m[1]!);
            }
          });
          proc!.on("exit", (code) => {
            clearTimeout(timer);
            rejectWs(new Error(`Chromium exited ${code}: ${stderr}`));
          });
        });

        const cdp = async (url: string) => {
          const ws = new WebSocket(url);
          await new Promise<void>((res, rej) => {
            ws.onopen = () => res();
            ws.onerror = (e) => rej(e);
          });
          let seq = 1;
          const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
          ws.onmessage = (ev) => {
            const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: unknown };
            if (msg.id && pending.has(msg.id)) {
              const p = pending.get(msg.id)!;
              pending.delete(msg.id);
              if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
              else p.resolve(msg.result);
            }
          };
          const send = (method: string, params: Record<string, unknown> = {}) =>
            new Promise<Record<string, unknown>>((resolveSend, rejectSend) => {
              const id = seq++;
              pending.set(id, { resolve: (v) => resolveSend((v ?? {}) as Record<string, unknown>), reject: rejectSend });
              ws.send(JSON.stringify({ id, method, params }));
            });
          return { send, close: () => ws.close() };
        };

        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const verifyViewport = async (width: number, height: number) => {
          const browser = await cdp(wsUrl);
          const { targetId } = (await browser.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
          const list = (await (await fetch(`http://${new URL(wsUrl).host}/json/list`)).json()) as Array<{ id: string; webSocketDebuggerUrl: string }>;
          const target = list.find((t) => t.id === targetId)!;
          const page = await cdp(target.webSocketDebuggerUrl);

          const evalJs = async <T,>(expression: string): Promise<T> => {
            const res = (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })) as {
              exceptionDetails?: unknown;
              result: { value: T };
            };
            if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
            return res.result.value;
          };
          // Wait for the actual render, not a fixed delay that can expire during a cold load.
          const waitFor = async (selector: string) => {
            const until = Date.now() + 5000;
            while (Date.now() < until) {
              if (await evalJs<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)) return;
              await wait(25);
            }
            throw new Error(`Timed out waiting for ${selector} at ${width}x${height}`);
          };
          const clickAt = async (x: number, y: number) => {
            await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
            await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
          };

          await page.send("Page.enable");
          await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
          await page.send("Page.navigate", { url: pageUrl });
          await waitFor(width < 500 ? ".ck-topbar .ck-switcher__button" : ".ck-rail__switcher .ck-switcher__button");

          const init = await evalJs<{
            ariaLabel: string | null;
            narrow: boolean;
            brandName: string | null;
            triggerName: string | null;
            scrollWidth: number;
            maxBtnRight: number;
            brandTextFitsVertically: boolean;
            triggerX: number;
            triggerY: number;
          }>(`(() => {
            const trigger = document.querySelector(".ck-switcher__button");
            const topbar = document.querySelector(".ck-topbar");
            const topbarRect = topbar?.getBoundingClientRect();
            const brandTextRect = document.querySelector(".ck-topbar__brand-text")?.getBoundingClientRect();
            const btns = [...document.querySelectorAll(".ck-topbar button")].map((b) => Math.round(b.getBoundingClientRect().right));
            const tr = trigger.getBoundingClientRect();
            return {
              ariaLabel: trigger.getAttribute("aria-label"),
              narrow: Boolean(topbar),
              brandName: document.querySelector(".ck-topbar .ck-rail__brand-name")?.textContent ?? null,
              triggerName: trigger.querySelector(".ck-switcher__current")?.textContent ?? null,
              scrollWidth: document.documentElement.scrollWidth,
              maxBtnRight: btns.length ? Math.max(...btns) : 0,
              brandTextFitsVertically: Boolean(topbarRect && brandTextRect && brandTextRect.top >= topbarRect.top && brandTextRect.bottom <= topbarRect.bottom),
              triggerX: tr.left + tr.width / 2,
              triggerY: tr.top + tr.height / 2,
            };
          })()`);

          expect(init.ariaLabel).toBe("Switch project, Postcards is open");
          if (width < 500) {
            expect(init.narrow).toBe(true);
            expect(init.brandName).toBe("Kit");
            expect(init.triggerName).toBe("Postcards");
            expect(init.scrollWidth).toBeLessThanOrEqual(width);
            expect(init.maxBtnRight).toBeLessThanOrEqual(width);
            expect(init.brandTextFitsVertically).toBe(true);
          }

          await clickAt(init.triggerX, init.triggerY);
          await waitFor('.ck-switcher__menu [data-id="p-2"]');

          const hit = await evalJs<{
            hasOverlap: boolean;
            cx: number;
            cy: number;
            hitInsideRow: boolean;
            hitInsideBlocker: boolean;
            menuLeft: number;
            menuRight: number;
          }>(`(() => {
            const menu = document.querySelector(".ck-switcher__menu");
            const row = document.querySelector('[data-id="p-2"]');
            const blocker = document.getElementById("rel-z25");
            const mr = menu.getBoundingClientRect();
            const rr = row.getBoundingClientRect();
            const br = blocker.getBoundingClientRect();
            const left = Math.max(rr.left, br.left);
            const right = Math.min(rr.right, br.right);
            const top = Math.max(rr.top, br.top);
            const bottom = Math.min(rr.bottom, br.bottom);
            const cx = (left + right) / 2;
            const cy = (top + bottom) / 2;
            const el = document.elementFromPoint(cx, cy);
            return {
              hasOverlap: right > left + 2 && bottom > top + 2,
              cx,
              cy,
              hitInsideRow: Boolean(el && row.contains(el)),
              hitInsideBlocker: Boolean(el && blocker.contains(el)),
              menuLeft: mr.left,
              menuRight: mr.right,
            };
          })()`);

          expect(hit.hasOverlap).toBe(true);
          expect(hit.hitInsideRow).toBe(true);
          expect(hit.hitInsideBlocker).toBe(false);
          expect(hit.menuLeft).toBeGreaterThanOrEqual(0);
          expect(hit.menuRight).toBeLessThanOrEqual(width);

          // Real pointer click at the overlapping coordinates invokes onSelect and never hits the page blocker.
          await clickAt(hit.cx, hit.cy);
          await waitFor('#status-readout[data-active="p-2"]');

          const after = await evalJs<{ active: string | null; selected: string | null; pageHits: number; menuOpen: boolean; ariaLabel: string | null }>(`(() => {
            const readout = document.getElementById("status-readout");
            return {
              active: readout.getAttribute("data-active"),
              selected: readout.getAttribute("data-selected"),
              pageHits: Number(readout.getAttribute("data-page-hits")),
              menuOpen: Boolean(document.querySelector(".ck-switcher__menu")),
              ariaLabel: document.querySelector(".ck-switcher__button").getAttribute("aria-label"),
            };
          })()`);
          expect(after).toEqual({
            active: "p-2",
            selected: "p-2",
            pageHits: 0,
            menuOpen: false,
            ariaLabel: "Switch project, Release is open",
          });

          // Verify Dialog stays strictly above the switcher layer.
          await evalJs(`document.getElementById("toggle-dialog").click()`);
          await waitFor(".ck-dialog");
          const dialog = await evalJs<{ hitDialog: boolean; zLayer: number; zDialog: number }>(`(() => {
            const d = document.querySelector(".ck-dialog");
            const r = d.getBoundingClientRect();
            const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
              hitDialog: Boolean(el && d.contains(el)),
              zLayer: Number(getComputedStyle(document.querySelector(".ck-dialog-layer")).zIndex),
              zDialog: Number(getComputedStyle(d).zIndex),
            };
          })()`);
          expect(dialog.hitDialog).toBe(true);
          expect(dialog.zLayer).toBeGreaterThan(35);
          expect(dialog.zDialog).toBeGreaterThan(35);

          page.close();
          await browser.send("Target.closeTarget", { targetId });
          browser.close();
        };

        await verifyViewport(1280, 800);
        await verifyViewport(390, 844);
        await verifyViewport(320, 568);
      } finally {
        if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
          const exited = new Promise<void>((resolveExit) => proc!.once("exit", () => resolveExit()));
          proc.kill();
          await exited;
        }
        server?.close();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );
});
