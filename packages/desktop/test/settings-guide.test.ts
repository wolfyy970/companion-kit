import { expect, test } from "bun:test";
import { createSettingsGuide, type GuideScreen, type GuideWindowOptions, type PermissionView } from "../src/permissions/index.js";
import { guideFrame } from "../src/permissions/guide.js";

const view = (state: PermissionView["state"], waitsFor?: PermissionView["waitsFor"], sent = 1): PermissionView => ({
  id: "local-network", state, ...(waitsFor ? { waitsFor } : {}), ...(waitsFor === "settings" ? { sent } : {}), opens: "privacy", pageName: "Local Network", add: "asks", needsRestart: false,
});

const area = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const screen: GuideScreen = {
  getPrimaryDisplay: () => ({ workArea: area(0, 25, 1440, 800) }),
  getAllDisplays: () => [
    { bounds: area(0, 0, 1440, 900), workArea: area(0, 25, 1440, 800) },
    { bounds: area(1440, 0, 1920, 1080), workArea: area(1440, 25, 1920, 1055) },
  ],
  getCursorScreenPoint: () => ({ x: 700, y: 400 }),
};

function setUp() {
  const windows: Array<{ options: GuideWindowOptions; did: string[]; shut: () => void }> = [];
  const guide = createSettingsGuide({
    app: "Notes",
    url: () => "views://ui/guide.html",
    screen,
    open: (options) => {
      const did: string[] = [];
      let heard = () => {};
      windows.push({ options, did, shut: () => heard() });
      return {
        setAlwaysOnTop: (on) => void did.push(`top ${on}`),
        setVisibleOnAllWorkspaces: () => {},
        showInactive: () => void did.push("shown"),
        close: () => (did.push("closed"), heard()),
        on: (_, call) => void (heard = call),
      };
    },
  });
  return { guide, windows };
}

test("it is there only while the app waits for System Settings, on top and without the focus", () => {
  const { guide, windows } = setUp();
  for (const other of [undefined, view("before"), view("denied"), view("waiting", "answer"), view("granted")]) guide.show(other);
  expect(windows).toHaveLength(0);
  guide.show(view("waiting", "settings"));
  guide.show(view("waiting", "settings"));
  expect(windows).toHaveLength(1);
  expect(windows[0]!.options).toMatchObject({ hidden: true, activate: false, allowedProtocols: { views: true, appData: false }, navigationRules: '["^*","views://*"]' });
  expect(windows[0]!.did).toEqual(["top true", "shown"]);
  guide.show(view("granted"));
  expect(windows[0]!.did.at(-1)).toBe("closed");
});

test("closed by the person it stays away until they are sent to System Settings anew", () => {
  const { guide, windows } = setUp();
  guide.show(view("waiting", "settings"));
  windows[0]!.shut();
  guide.show(view("waiting", "settings"));
  expect(windows).toHaveLength(1);
  for (const between of [view("denied"), undefined]) {
    guide.show(between);
    guide.show(view("waiting", "settings"));
  }
  expect(windows).toHaveLength(1);
  guide.show(view("waiting", "settings", 2)); // L2: "Open System Settings again".
  expect(windows).toHaveLength(2);
});

test("H1: closed by the app it stays away too, and nothing that is heard later opens it", () => {
  const { guide, windows } = setUp();
  guide.show(view("waiting", "settings"));
  guide.close();
  for (const later of [view("waiting", "settings"), undefined, view("waiting", "settings")]) guide.show(later);
  expect(windows).toHaveLength(1);
  guide.show(view("waiting", "settings", 2));
  expect(windows).toHaveLength(2);
});

test("it stands at the right edge of the screen the pointer is on", () => {
  expect(guideFrame(screen)).toEqual({ x: 1084, y: 257, width: 340, height: 336 });
  expect(guideFrame({ ...screen, getCursorScreenPoint: () => ({ x: 2000, y: 400 }) }).x).toBe(3004);
  expect(guideFrame({ ...screen, getAllDisplays: () => [] }).x).toBe(1084);
});
