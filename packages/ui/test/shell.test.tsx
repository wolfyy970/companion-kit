import { describe, expect, it } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ServerStack01Icon,
  UserIcon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { AppShell, type AppShellProps } from "../src/shell/AppShell";
import type { ShellConnection, ShellPlace } from "../src/shell/types";
import { When } from "../src/time";
import { SettingsShell } from "../src/shell/SettingsShell";
import { ConnectionBanner } from "../src/status/ConnectionBanner";
import { EmptyState, ErrorState, OneTimeTokenReveal } from "../src/status/States";
import { Badge, Card, CardContent, CardHeader, StatusDot, Spinner } from "../src/primitives/StatusBits";
import { Dialog } from "../src/primitives/Dialog";
import { CodeBlock } from "../src/primitives/CodeBlock";
import { Kbd } from "../src/primitives/Kbd";
import { Separator } from "../src/primitives/Separator";
import { ProgressTracker } from "../src/primitives/ProgressTracker";
import { Button, IconButton } from "../src/primitives/Button";
import { SegmentedControl, Switch, Tabs } from "../src/primitives/Controls";
import { DataTable, FilterSelect, ListPager } from "../src/primitives/DataTable";
import { Input, TextArea, Field } from "../src/primitives/Input";
import { Toast, ToastRegion } from "../src/primitives/Toast";
import { CopyButton } from "../src/primitives/CopyButton";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const words = (node: ReactElement) => text(renderToStaticMarkup(node)).replace(/\s+/g, " ").trim();
const noop = () => undefined;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const PLACES: ShellPlace[] = [
  { id: "queue", label: "Queue", icon: ServerStack01Icon },
  { id: "talk", label: "Discussion", icon: UserIcon, waiting: { count: 1, todo: "answer" } },
];

function shell(overrides: Partial<AppShellProps<string>> = {}) {
  return (
    <AppShell brand={{ name: "Kit", mark: null }} places={PLACES} activeId="queue" onSelect={noop} connection={{ state: "live", serverLabel: "basil.lan" }} {...overrides}>
      <p>Page</p>
    </AppShell>
  );
}

describe("AppShell", () => {
  it("places the active scope below the brand without repeating it", () => {
    const switcher = { activeId: "store", items: [{ id: "store", name: "Storefront", badge: "3" }], onSelect: noop };
    const show = (open: string) => renderToStaticMarkup(shell({ brand: { name: "Kit", mark: null, open }, switcher }));
    const html = show("Storefront");
    expect(html).not.toContain("ck-rail__brand-open");
    expect(html).toMatch(/ck-rail__brand-name.*ck-rail__switcher.*ck-switcher__button.*>Storefront<.*>3<.*ck-rail__status/);
    expect(show("Warehouse")).toContain('ck-rail__brand-open">Warehouse<');
    expect(show("Warehouse")).toContain('ck-switcher__current">Storefront<');
  });

  it("has one Settings, even for an app that hands over its own", () => {
    const html = renderToStaticMarkup(shell({ places: [...PLACES, { id: "settings", label: "Settings", icon: Settings01Icon }] }));
    expect(html.match(/>Settings</g)).toHaveLength(1);
  });

  it("marks where you are, Settings included", () => {
    const current = (activeId: string | null) => /<a[^>]*aria-current="page"[^>]*>.*?<\/a>/.exec(renderToStaticMarkup(shell({ activeId })))?.[0] ?? "";
    expect(text(current("queue"))).toContain("Queue");
    expect(text(current("settings"))).toContain("Settings");
    expect(current(null)).toBe("");
  });

  it("says what waits for the owner in words, and nothing when nothing does", () => {
    expect(words(shell())).toContain("1 to answer");
    const none = words(shell({ places: [{ ...PLACES[1]!, waiting: { count: 0, todo: "answer" } }] }));
    expect(none).not.toContain("to answer");
    expect(words(shell({ settings: { waiting: { count: 2, todo: "approve" } } }))).toContain("2 to approve");
  });

  it("shows no number keys in the sidebar", () => {
    expect(words(shell())).not.toMatch(/(⌘|Ctrl\+)[1-9,]/);
  });

  it("says under its name how it is with the server, and when it was read", () => {
    const line = (connection: ShellConnection) => {
      const html = renderToStaticMarkup(shell({ connection }));
      return text(/class="ck-rail__status">(.*?)<div class="ck-rail__search">/.exec(html)![1]!);
    };
    expect(line({ state: "live", serverLabel: "basil", lastReadAt: ago(0) })).toBe("Live, read just now");
    expect(line({ state: "live" })).toBe("Live");
    expect(line({ state: "live", readOnly: true, lastReadAt: ago(0) })).toBe("Live, read only");
    expect(line({ state: "reconnecting", lastReadAt: ago(2) })).toBe("Reconnecting, read 2 min ago");
    expect(line({ state: "offline", lastReadAt: ago(8), readOnly: true })).toBe("Offline, read 8 min ago");
    expect(line({ state: "offline" })).toBe("Offline");
    expect(line({ state: "unauthorized", lastReadAt: ago(8) })).toBe("Access key refused");
    expect(line({ state: "unknown" })).toBe("Connecting");
  });

  it("has the state, Refresh and Search at the top of the sidebar, in this order, and Settings once at its end", () => {
    const html = renderToStaticMarkup(shell({ onRefresh: noop }));
    const at = ["ck-rail__brand-name", "ck-server", 'aria-label="Refresh"', "ck-input ck-searchbtn", "Queue", ">Settings<", "ck-shell__main"].map((part) => html.indexOf(part));
    expect(at.every((n) => n > 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    for (const part of ['aria-label="Refresh"', 'ck-searchbtn"', ">Settings<"]) expect(html.split(part)).toHaveLength(2);
    expect(html).not.toContain("ck-banner");
  });

  it("keeps the drag lane that Electrobun looks for, only in a Mac window", () => {
    expect(renderToStaticMarkup(shell({ desktopChrome: true }))).toContain("electrobun-webkit-app-region-drag");
    expect(renderToStaticMarkup(shell())).not.toContain("electrobun-webkit-app-region-drag");
  });

  it("draws the inspector from what was picked, and nothing while nothing is", () => {
    const picked = { title: "nightly-backup", subtitle: "Schedule", actions: <button>Copy</button>, content: <p>Runs at 03:00</p>, onClose: noop };
    for (const part of ["nightly-backup", "Schedule", "Copy", "Runs at 03:00"]) expect(words(shell({ inspector: picked }))).toContain(part);
    for (const inspector of [undefined, null]) expect(renderToStaticMarkup(shell({ inspector }))).not.toContain("<aside");
  });

  describe("when the server can't be read", () => {
    const read: Partial<AppShellProps<string>> = {
      brand: { name: "Kit", mark: null, open: "Harbour Books" },
      settings: { waiting: { count: 2, todo: "approve" } },
      inspector: { title: "nightly-backup", content: "Runs at 03:00", onClose: noop },
    };
    const WHAT_WAS_READ = ["Page", "Harbour Books", "1 to answer", "2 to approve", "nightly-backup", "Runs at 03:00"];
    const said = (state: ShellConnection["state"], more: Partial<AppShellProps<string>> = {}) => words(shell({ ...read, connection: { state, serverLabel: "basil.lan", lastReadAt: ago(8) }, ...more }));

    it("offline keeps everything that was read, and says how old it is above the page and under its name", () => {
      const offline = said("offline");
      for (const part of WHAT_WAS_READ) expect(offline).toContain(part);
      expect(offline.match(/read 8 min ago/gi)).toHaveLength(2);
    });

    it("a refused access key hides all of it, says why, and leaves the ways around the app", () => {
      const refused = said("unauthorized");
      for (const part of WHAT_WAS_READ) expect(refused).not.toContain(part);
      expect(refused).toContain("Hidden while the access key is refused");
      expect(refused).toContain("What was read from basil.lan comes back once it accepts a key.");
      for (const part of ["Kit", "Queue", "Discussion", "Settings"]) expect(refused).toContain(part);
    });

    it("names the refused password in the sidebar, banner and hidden page", () => {
      const refused = words(shell({ connection: { state: "unauthorized", secretLabel: "Password" } }));
      expect(refused.match(/Password refused/g)).toHaveLength(2);
      expect(refused).toContain("Hidden while the password is refused");
      expect(refused).toContain("once it accepts the password.");
    });

    it("a refused access key leaves Settings open, where it is put right", () => {
      const settings = said("unauthorized", { activeId: "settings" });
      expect(settings).toContain("Page");
      expect(settings).not.toContain("Hidden while");
      expect(settings).not.toContain("1 to answer");
    });
  });
});

describe("ConnectionBanner", () => {
  it("says nothing while all is well, or while the app tries again by itself", () => {
    for (const state of ["live", "unknown", "reconnecting"] as const) expect(words(<ConnectionBanner state={state} serverLabel="basil.lan" lastReadAt={ago(1)} />)).toBe("");
  });

  it("says what is wrong, how old the page is, and what can be done", () => {
    const offline = words(<ConnectionBanner state="offline" serverLabel="basil.lan" lastReadAt={ago(8)} onReconnect={noop} />);
    expect(offline).toContain("Can't reach basil.lan. Last read 8 min ago.");
    expect(offline).toContain("Try again");
    expect(offline).not.toContain("Choose another");
    expect(words(<ConnectionBanner state="offline" onChangeServer={noop} />)).toBe("Can't reach the server. Nothing has been read yet.Choose another");
    expect(words(<ConnectionBanner state="offline" serverLabel="basil" problem="basil has a problem." lastReadAt={ago(8)} />)).toBe("basil has a problem. Last read 8 min ago.");
    expect(renderToStaticMarkup(<ConnectionBanner state="offline" onReconnect={noop} trying />)).toContain('aria-busy="true"');
    expect(words(<ConnectionBanner state="unauthorized" onOpenSettings={noop} />)).toContain("Access key refused");
  });
});

describe("When", () => {
  it("writes a time for people, with the exact one on hover", () => {
    const now = new Date(2026, 11, 24, 21, 30);
    const at = (d: Date) => renderToStaticMarkup(<When iso={d.toISOString()} now={now} />);
    expect(at(new Date(2026, 11, 24, 21, 28))).toContain(">2 min ago<");
    expect(at(new Date(2026, 11, 24, 9, 1))).toContain(">9:01 AM<");
    expect(at(new Date(2026, 11, 24, 9, 1))).toContain('title="Dec 24, 2026, 9:01 AM"');
    expect(renderToStaticMarkup(<When iso="last Tuesday" />)).toBe("last Tuesday");
  });
});

describe("status screens", () => {
  it("EmptyState and ErrorState carry their words and one action", () => {
    const empty = renderToStaticMarkup(<EmptyState title="Nothing here yet" description="Add a server." action={{ label: "Add server", onClick: () => undefined }} />);
    expect(text(empty)).toContain("Nothing here yet");
    expect(text(empty)).toContain("Add server");
    const err = renderToStaticMarkup(<ErrorState title="Broken" description="Try again." detail="400" onRetry={() => undefined} />);
    expect(text(err)).toContain("Broken");
    expect(err).toContain('role="alert"');
    expect(err).toContain("ck-state__glyph--danger");
  });

  it("OneTimeTokenReveal shows the token once with a copy control and a warning", () => {
    const html = renderToStaticMarkup(<OneTimeTokenReveal token="ck_ro_secret" label="Read-only key" onDismiss={() => undefined} />);
    expect(html).toContain("ck_ro_secret");
    expect(text(html)).toContain("not be shown again");
    expect(text(html)).toContain("Copy key");
  });
});

describe("SettingsShell", () => {
  const base = { connection: { state: "live", serverLabel: "basil.lan", readOnly: true, lastReadAt: ago(3) } as ShellConnection, account: { name: "kim@harbour.example", onSignOut: noop }, colorScheme: "dark" as const, onColorSchemeChange: noop };
  const sections = (node: ReactElement) => [...renderToStaticMarkup(node).matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]!));

  it("always has the server and light or dark, and lists the rest only when there is something in it", () => {
    expect(sections(<SettingsShell {...base} />)).toEqual(["Server & Connection", "Appearance"]);
    expect(sections(<SettingsShell {...base} panes={{ desktop: <p />, agents: <p /> }} />)).toEqual(["Server & Connection", "Agents", "Appearance", "Desktop & Alerts"]);
  });

  it("takes one section of the app's own", () => {
    const own = { label: "Sending", icon: UserIcon, pane: <p>Sender</p> };
    expect(sections(<SettingsShell {...base} ownSection={own} />)).toEqual(["Server & Connection", "Sending", "Appearance"]);
    expect(words(<SettingsShell {...base} ownSection={own} section="own" />)).toContain("Sender");
  });

  it("shows the same rows for the server and signing out, and then what the app adds", () => {
    const html = words(<SettingsShell {...base} connection={{ ...base.connection, onChangeServer: noop }} panes={{ server: <p>Machines</p> }} />);
    for (const part of ["basil.lan", "Live.", "Last read 3 min ago.", "Read only", "Change server", "kim@harbour.example", "Sign out", "Machines"]) expect(html).toContain(part);
    expect(words(<SettingsShell {...base} account={null} />)).not.toContain("Sign out");
  });

  it("keeps the server, signing out, light or dark and this computer when the access key is refused, and nothing that was read", () => {
    const own = { label: "Sending", icon: UserIcon, pane: <p>Sender</p> };
    const panes = { server: <p>Machines</p>, agents: <p>Agents</p>, desktop: <p>Menu bar</p> };
    const all = { ...base, ownSection: own, panes };
    expect(sections(<SettingsShell {...all} connection={{ state: "offline" }} />)).toHaveLength(5);
    const refused = { ...all, connection: { state: "unauthorized", lastReadAt: ago(0), onChangeServer: noop } as ShellConnection };
    expect(sections(<SettingsShell {...refused} />)).toEqual(["Server & Connection", "Appearance", "Desktop & Alerts"]);
    const html = words(<SettingsShell {...refused} />);
    for (const part of ["Access key refused.", "Change server", "Sign out"]) expect(html).toContain(part);
    for (const part of ["Machines", "Last read", "just now"]) expect(html).not.toContain(part);
  });

  it("uses the same refusal in Settings", () => {
    expect(words(<SettingsShell {...base} connection={{ state: "unauthorized", secretLabel: "Password" }} />)).toContain("Password refused.");
  });

  it("opens the server's section where the one asked for isn't there", () => {
    expect(words(<SettingsShell {...base} section="desktop" />)).toContain("Live.");
  });
});

describe("primitives", () => {
  it("Button variants and states", () => {
    expect(renderToStaticMarkup(<Button variant="primary">Save</Button>)).toContain("ck-btn--primary");
    expect(renderToStaticMarkup(<Button variant="inverted" data-agent-confirm="delete-user">Delete</Button>)).toContain('data-agent-confirm="delete-user"');
    const pending = renderToStaticMarkup(<Button pending>Wait</Button>);
    expect(pending).toContain('aria-busy="true"');
    expect(pending).toContain("ck-spinner--sm");
    expect(renderToStaticMarkup(<Button disabled>Off</Button>)).toContain("disabled");
    expect(renderToStaticMarkup(<IconButton label="Close" icon={Settings01Icon} />)).toContain('aria-label="Close"');
  });

  it("Badge, Card, StatusDot, Spinner", () => {
    expect(renderToStaticMarkup(<Badge tone="accent" dot>Live</Badge>)).toContain('data-tone="accent"');
    expect(renderToStaticMarkup(<Card>Body</Card>)).toContain("ck-card--surface");
    expect(renderToStaticMarkup(<StatusDot tone="warn" label="Stale" />)).toContain('data-tone="warn"');
    expect(renderToStaticMarkup(<Spinner />)).toContain('role="status"');
  });

  it("Inputs, selects, switches, tabs and segmented controls", () => {
    expect(renderToStaticMarkup(<Input invalid placeholder="Url" />)).toContain("data-invalid");
    expect(renderToStaticMarkup(<TextArea rows={2} />)).toContain("ck-textarea");
    expect(text(renderToStaticMarkup(<Field label="Name" error="Required"><Input /></Field>))).toContain("Required");
    const seg = renderToStaticMarkup(<SegmentedControl label="Theme" value="dark" options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} onChange={() => undefined} />);
    expect(seg).toContain('role="radiogroup"');
    expect(seg).toContain('aria-checked="true"');
    expect(renderToStaticMarkup(<Switch checked label="Tray" onChange={() => undefined} />)).toContain('role="switch"');
    const tabs = renderToStaticMarkup(<Tabs label="Sections" value="b" onChange={() => undefined} tabs={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />);
    expect(tabs).toContain('aria-selected="true"');
    expect(renderToStaticMarkup(<FilterSelect label="Kind" value="all" options={[{ value: "all", label: "All" }]} onChange={() => undefined} />)).toContain("ck-select");
  });

  it("DataTable, ListPager and toasts", () => {
    const rows = [{ id: "1", name: "Alpha", count: 3 }];
    const table = renderToStaticMarkup(
      <DataTable label="Servers" rows={rows} rowKey={(r) => r.id} columns={[{ id: "name", header: "Name", render: (r) => r.name }, { id: "count", header: "Count", align: "right", render: (r) => r.count }]} />,
    );
    expect(text(table)).toContain("Alpha");
    expect(table).toContain('data-align="right"');
    expect(text(renderToStaticMarkup(<DataTable label="Empty" rows={[]} rowKey={() => ""} columns={[{ id: "a", header: "A", render: () => "" }]} empty="No servers" />))).toContain("No servers");
    expect(text(renderToStaticMarkup(<ListPager page={2} pageSize={10} total={25} onPageChange={() => undefined} noun="servers" />))).toContain("11 to 20 of 25 servers");
    const toast = renderToStaticMarkup(<ToastRegion toasts={[{ id: "t1", message: "Saved", tone: "ok" }]} onDismiss={() => undefined} />);
    expect(text(toast)).toContain("Saved");
    expect(renderToStaticMarkup(<Toast message="Hi" />)).toContain("ck-toast");
  });

  it("Badge info tone, CardHeader and CardContent", () => {
    const info = renderToStaticMarkup(<Badge tone="info">Updated</Badge>);
    expect(info).toContain('data-tone="info"');
    const card = renderToStaticMarkup(
      <Card padded={false}>
        <CardHeader title="Server" description="Where this app reads from" actions={<Badge tone="neutral">Live</Badge>} />
        <CardContent>
          <p>Body line</p>
        </CardContent>
      </Card>,
    );
    expect(card).toContain("ck-card__header");
    expect(card).toContain("ck-card__title");
    expect(card).toContain("ck-card__desc");
    expect(card).toContain("ck-card__header-actions");
    expect(card).toContain("ck-card__content");
    expect(text(card)).toContain("Where this app reads from");
    // Without actions, no trailing actions slot is rendered.
    expect(renderToStaticMarkup(<CardHeader title="Only" />)).not.toContain("ck-card__header-actions");
  });

  it("SegmentedControl size and fullWidth", () => {
    const base = { label: "Theme", value: "dark", options: [{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }], onChange: () => undefined };
    const md = renderToStaticMarkup(<SegmentedControl {...base} />);
    expect(md).toContain('data-size="md"');
    expect(md).not.toContain("data-full-width");
    const sm = renderToStaticMarkup(<SegmentedControl {...base} size="sm" fullWidth />);
    expect(sm).toContain('data-size="sm"');
    expect(sm).toContain('data-full-width="true"');
  });

  it("Dialog renders ARIA dialog semantics, description, children and footer only when open", () => {
    expect(renderToStaticMarkup(<Dialog open={false} onOpenChange={() => undefined} title="Edit" />)).toBe("");
    const html = renderToStaticMarkup(
      <Dialog
        open
        onOpenChange={() => undefined}
        title="Rename server"
        description="Shown everywhere this server appears."
        footer={<Button variant="primary">Save</Button>}
      >
        <p>Inner body</p>
      </Dialog>,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="');
    expect(html).toContain('aria-describedby="');
    expect(html).toContain("ck-dialog__title");
    expect(html).toContain("ck-dialog__desc");
    expect(html).toContain("ck-dialog__footer");
    expect(text(html)).toContain("Rename server");
    expect(text(html)).toContain("Inner body");
    expect(text(html)).toContain("Save");
    expect(html).toContain('aria-label="Close"');
    // Quiet dialog: no agent-confirm hook (that belongs to ConfirmDialog).
    expect(html).not.toContain("data-agent-confirm");
    expect(html).not.toContain("ck-confirm");
  });

  it("CodeBlock renders title, language, code and the copy control", () => {
    const html = renderToStaticMarkup(<CodeBlock title="Connect an agent" language="bash" code={"npx something --url http://localhost:4400\n"} />);
    expect(html).toContain("ck-code");
    expect(html).toContain("ck-code__title");
    expect(html).toContain("ck-code__lang");
    expect(html).toContain("ck-code__copy");
    expect(text(html)).toContain("Connect an agent");
    expect(text(html)).toContain("bash");
    expect(text(html)).toContain("npx something --url http://localhost:4400");
    expect(text(html)).toContain("Copy");
    const bare = renderToStaticMarkup(<CodeBlock code="curl http://localhost" hideCopy />);
    expect(bare).not.toContain("ck-code__head");
    expect(bare).not.toContain("ck-code__copy");
    expect(text(bare)).toContain("curl http://localhost");
  });

  it("Kbd renders a single keycap or a keycap group", () => {
    expect(renderToStaticMarkup(<Kbd>⌘K</Kbd>)).toContain('class="ck-kbd"');
    const group = renderToStaticMarkup(<Kbd keys={["⌘", "K"]} />);
    expect(group).toContain("ck-kbd-group");
    expect(group.match(/<kbd/g)?.length).toBe(2);
    expect(text(group)).toContain("⌘");
    expect(text(group)).toContain("K");
  });

  it("Separator renders horizontal and vertical hairlines", () => {
    const h = renderToStaticMarkup(<Separator />);
    expect(h).toContain("ck-separator--horizontal");
    expect(h).toContain('data-orientation="horizontal"');
    const v = renderToStaticMarkup(<Separator orientation="vertical" />);
    expect(v).toContain("ck-separator--vertical");
    expect(v).toContain('data-orientation="vertical"');
  });

  it("ProgressTracker lists steps with status and optional detail", () => {
    const html = renderToStaticMarkup(
      <ProgressTracker
        title="Rollout"
        steps={[
          { id: "a", label: "Queued", status: "done" },
          { id: "b", label: "Build", status: "active", detail: "2 of 3" },
          { id: "c", label: "Publish", status: "error", detail: "Retry" },
          { id: "d", label: "Verify", status: "pending" },
        ]}
      />,
    );
    expect(html).toContain("ck-progress");
    expect(text(html)).toContain("Rollout");
    expect(text(html)).toContain("1 of 4");
    expect(html).toContain('data-status="done"');
    expect(html).toContain('data-status="active"');
    expect(html).toContain('data-status="error"');
    expect(html).toContain('data-status="pending"');
    expect(html).toContain('aria-current="step"');
    expect(text(html)).toContain("2 of 3");
    expect(text(html)).toContain("Retry");
    // Without a title, only the list renders.
    expect(renderToStaticMarkup(<ProgressTracker steps={[{ id: "a", label: "One", status: "done" }]} />)).not.toContain("ck-progress__head");
  });

  it("CopyButton renders a label and uses the host clipboard hook", () => {
    const html = renderToStaticMarkup(<CopyButton value="secret" />);
    expect(text(html)).toContain("Copy");
    expect(html).toContain("ck-btn--secondary");
  });
});
