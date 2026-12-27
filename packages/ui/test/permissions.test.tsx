import { afterEach, describe, expect, it } from "bun:test";
import { installDOM } from "./dom.js";
import type { PermissionAction, PermissionView } from "../src/permissions/types.js";

installDOM();

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PermissionCard, SettingsGuide } = await import("../src/permissions/index.js");

const network: PermissionView = { id: "local-network", state: "before", opens: "privacy", pageName: "Local Network", add: "asks", needsRestart: false };
const disk: PermissionView = { id: "full-disk-access", state: "before", opens: "page", pageName: "Full Disk Access", add: "drag", subject: "Notes Collector", needsRestart: false };
const parts = (messages: boolean, safari: boolean) => [
  { id: "messages", label: "Messages", on: messages },
  { id: "safari", label: "Safari", on: safari },
];
const words = {
  title: "Read Messages and Safari",
  why: "Notes saves the links from your messages and your Safari history.",
  opens: "Messages and Safari history. Nothing else.",
  without: "Links from Chrome still arrive.",
};

let clean = () => {};
afterEach(() => clean());

async function show(what: "card" | "guide", first: PermissionView | null, own = true) {
  const actions: PermissionAction[] = [];
  const holder = document.createElement("div");
  document.body.append(holder);
  const root = createRoot(holder);
  const onAction = (action: PermissionAction) => void actions.push(action);
  const draw = (view: PermissionView | null) =>
    act(async () =>
      root.render(
        what === "guide" ? (
          <SettingsGuide app="Notes" subject={{ name: view?.subject ?? "Notes", icon: "N" }} view={view} onAction={onAction} />
        ) : (
          <PermissionCard app="Notes" mark="N" view={view} onAction={onAction} {...(own && view?.id === "full-disk-access" ? { words } : {})} />
        ),
      ),
    );
  clean = () => {
    act(() => root.unmount());
    holder.remove();
  };
  await draw(first);
  const buttons = () => [...holder.querySelectorAll("button")];
  return {
    holder,
    actions,
    draw,
    buttons: () => buttons().map((b) => b.textContent),
    title: () => holder.querySelector("h1, h2")?.textContent,
    text: () => (holder.textContent ?? "").replace(/\s+/g, " ").trim(),
    press: (label: string) => act(async () => buttons().find((b) => b.textContent === label)!.click()),
  };
}

describe("PermissionCard", () => {
  it("draws nothing while nothing is known", async () => {
    const s = await show("card", null);
    expect(s.holder.innerHTML).toBe("");
    await s.draw({ ...disk, state: "checking" });
    expect(s.holder.innerHTML).toBe("");
  });

  it("Local Network: one button before macOS asks, none while it does, and System Settings after a no", async () => {
    const s = await show("card", network);
    expect(s.buttons()).toEqual(["Find my server"]);
    await s.press("Find my server");
    await s.draw({ ...network, state: "waiting", waitsFor: "answer" });
    expect(s.title()).toBe("Choose Allow");
    expect(s.buttons()).toEqual([]);
    await s.draw({ ...network, state: "denied" });
    expect(s.title()).toBe("macOS blocks Notes");
    await s.press("Open System Settings");
    await s.draw({ ...network, state: "waiting", waitsFor: "settings" });
    expect(s.title()).toBe("Turn on Local Network");
    expect(s.buttons()).toEqual(["Open System Settings again"]); // There is no list to add it to before macOS 27.2.
    expect(s.text()).not.toContain("Not in the list?");
    expect(s.text()).toContain("Notes goes on by itself once it's on."); // M7: no server is waiting for it here.
    await s.draw({ ...network, state: "granted" });
    expect(s.title()).toBe("Local Network is on");
    expect(s.actions).toEqual([{ do: "ask" }, { do: "open-settings" }]);
  });

  it("the focus stays on the button for System Settings when its words change", async () => {
    const s = await show("card", { ...network, state: "denied" });
    const button = s.holder.querySelector("button")!;
    button.focus();
    await s.draw({ ...network, state: "waiting", waitsFor: "settings" });
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Open System Settings again");
  });

  it("Full Disk Access: says what for, what it opens, what macOS allows and what works without it", async () => {
    const s = await show("card", { ...disk, parts: parts(false, false) });
    expect(s.text()).toBe(
      "NRead Messages and SafariNotes saves the links from your messages and your Safari history. macOS keeps that locked until you turn on Full Disk Access.What it opensMessages and Safari history. Nothing else.What macOS allowsEvery file on this Mac.Without itLinks from Chrome still arrive.Open System SettingsNot now",
    );
    await s.press("Not now");
    expect(s.actions).toEqual([{ do: "later" }]);
  });

  it("Full Disk Access: the steps of this macOS", async () => {
    const s = await show("card", { ...disk, state: "waiting", waitsFor: "settings", parts: parts(false, false) });
    expect(s.text()).toContain("System Settings is open at Full Disk Access.Click Show in Finder here, then drag Notes Collector into the list.Turn it on. macOS asks for your password.");
    expect(s.buttons()).toEqual(["Open System Settings again", "Show in Finder", "Not now"]);
    await s.draw({ ...disk, state: "waiting", waitsFor: "settings", opens: "privacy", add: "plus", parts: parts(false, false) });
    expect(s.text()).toContain("System Settings is open at Privacy & Security.Click Full Disk Access.Click + and choose Notes Collector.Allow Messages and Safari, or everything.");
    expect(s.buttons()).toEqual(["Open System Settings again", "Not now"]); // M7: nothing is dragged there.
  });

  it("M7: is a whole sentence also without the app's words", async () => {
    const s = await show("card", disk, false);
    expect(s.text()).toContain("Turn on Full Disk AccessmacOS keeps some of your files locked until you turn on Full Disk Access.");
  });

  it("Full Disk Access: on, on in part, off, and off until a restart", async () => {
    const s = await show("card", { ...disk, state: "granted", parts: parts(true, true) });
    expect(s.title()).toBe("Messages and Safari are on");
    expect(s.buttons()).toEqual(["Done"]);
    await s.draw({ ...disk, state: "partly", parts: parts(false, true) });
    expect(s.title()).toBe("Safari is on, Messages is off");
    expect(s.text()).toContain("macOS lets Notes read Safari, but not Messages.");
    expect(s.buttons()).toEqual(["Add Messages", "Leave it off"]);
    await s.draw({ ...disk, state: "denied", parts: parts(false, false) });
    expect(s.title()).toBe("Messages and Safari are off");
    expect(s.text()).toContain("Full Disk Access is off for Notes Collector.");
    expect(s.buttons()).toEqual(["Open System Settings", "Leave it off"]);
    await s.draw({ ...disk, state: "denied", needsRestart: true });
    expect(s.title()).toBe("Full Disk Access is off");
    expect(s.buttons()).toEqual(["Restart Notes", "Open System Settings", "Leave it off"]);
    await s.press("Restart Notes");
    expect(s.actions).toEqual([{ do: "restart" }]);
  });
});

describe("SettingsGuide", () => {
  it("has the steps, the sign that it waits, and Finder where the app can be added by hand", async () => {
    const s = await show("guide", { ...network, state: "waiting", waitsFor: "settings" });
    expect(s.text()).toBe("NTurn on Local NetworkScroll down and click Local Network.Turn on Notes.Waiting for Local Network…");
    expect(s.buttons()).toEqual([]);
    await s.draw({ ...disk, state: "waiting", waitsFor: "settings", opens: "privacy", add: "plus" });
    expect(s.title()).toBe("Add Notes Collector");
    expect(s.buttons()).toEqual([]);
    await s.draw({ ...disk, state: "waiting", waitsFor: "settings" });
    await s.press("Show in Finder");
    expect(s.actions).toEqual([{ do: "show-in-finder" }]);
    await s.draw({ ...network, state: "granted" });
    expect(s.text()).toBe("NLocal NetworkLocal Network is on.");
  });
});
