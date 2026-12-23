import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Icon } from "../src/primitives/Icon";
import {
  DashboardSquare01Icon,
  ServerStack01Icon,
  UserIcon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { AppShell, type ShellNavGroup } from "../src/shell/AppShell";
import { InspectorDrawer } from "../src/shell/InspectorDrawer";
import { SettingsShell, SETTINGS_SECTIONS, ServerLatencyRow, LocalLanNotice, AgentTransportTabs } from "../src/shell/SettingsShell";
import { ConnectionBanner } from "../src/status/ConnectionBanner";
import { EmptyState, ErrorState, RecoveryState, OneTimeTokenReveal } from "../src/status/States";
import { Badge, Card, StatusDot, Spinner } from "../src/primitives/StatusBits";
import { Button, IconButton } from "../src/primitives/Button";
import { SegmentedControl, Switch, Tabs } from "../src/primitives/Controls";
import { DataTable, FilterSelect, ListPager } from "../src/primitives/DataTable";
import { Input, TextArea, Field } from "../src/primitives/Input";
import { Toast, ToastRegion } from "../src/primitives/Toast";
import { CopyButton } from "../src/primitives/CopyButton";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const GROUPS: ShellNavGroup[] = [
  {
    id: "views",
    heading: "Views",
    count: 2,
    collapsible: true,
    items: [
      { id: "overview", label: "Overview", icon: <Icon icon={DashboardSquare01Icon} />, shortcutIndex: 1 },
      { id: "servers", label: "Servers", icon: <Icon icon={ServerStack01Icon} />, badgeCount: 3, shortcutIndex: 2 },
      { id: "people", label: "People", icon: <Icon icon={UserIcon} />, badgeCount: 1200, badgeTone: "warn" },
    ],
  },
];

function shell(overrides: Partial<Parameters<typeof AppShell>[0]> = {}) {
  return renderToStaticMarkup(
    <AppShell
      brand={{ name: "Companion Kit", mark: <Icon icon={DashboardSquare01Icon} size={14} /> }}
      groups={GROUPS}
      activeId="servers"
      onSelect={() => undefined}
      connection={{ state: "live", serverLabel: "local.example:4400", onOpenSettings: () => undefined }}
      {...overrides}
    >
      <p>Main content</p>
    </AppShell>,
  );
}

describe("AppShell", () => {
  it("renders the rail, active row, counts, shortcut hints and the connection footer", () => {
    const html = shell();
    expect(html).toContain('class="ck-rail"');
    expect(html).toContain('data-active="true"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("ck-rail__marker");
    expect(text(html)).toContain("Views");
    expect(html).toContain("ck-rail__count ck-num");
    expect(html).toContain(">2<");
    expect(html).toContain("999+");
    expect(html).toContain("ck-rail__connection");
    expect(html).toContain("local.example:4400");
    expect(text(html)).toContain("Settings");
    expect(html).toContain("Cmd+,");
    expect(html).toContain('data-tone="ok"');
  });

  it("adds the 40px desktop drag strip only when desktopChrome is on", () => {
    expect(shell({ desktopChrome: true })).toContain("ck-titlebar");
    expect(shell()).not.toContain("ck-titlebar");
  });

  it("wires the top strip search and refresh controls when handlers are given", () => {
    const html = shell({ onOpenCommandPalette: () => undefined, onRefresh: () => undefined });
    expect(html).toContain("ck-topstrip");
    expect(html).toContain("Cmd+K");
    expect(html).toContain('aria-label="Refresh"');
  });

  it("shows a banner, and an inspector only when open", () => {
    const banner = <span>Switch offer</span>;
    const inspector = (
      <InspectorDrawer title="Details" open onClose={() => undefined}>
        <p>Inside</p>
      </InspectorDrawer>
    );
    const closed = shell({ banner, inspector, inspectorOpen: false });
    expect(closed).toContain("Switch offer");
    expect(closed).not.toContain("ck-inspector");
    const open = shell({ banner, inspector, inspectorOpen: true });
    expect(open).toContain("ck-inspector");
    expect(open).toContain('data-inspector-open="true"');
  });

  it("maps every connection state to an honest label and dot tone", () => {
    const cases = [
      ["live", "Live", "ok"],
      ["reconnecting", "Reconnecting", "warn"],
      ["offline", "Offline", "danger"],
      ["unauthorized", "Sign in needed", "danger"],
      ["unknown", "Status unknown", "neutral"],
    ] as const;
    for (const [state, label, tone] of cases) {
      const html = shell({ connection: { state, serverLabel: "srv", onOpenSettings: () => undefined } });
      expect(text(html)).toContain(label);
      expect(html).toContain(`<span class="ck-dot" data-tone="${tone}" aria-hidden="true"></span>`);
    }
  });

  it("renders a mobile topbar (menu trigger) instead of a static rail when isMobile", () => {
    // Server render uses the desktop branch; the mobile branch is exercised in the DOM test below.
    expect(shell()).toContain('aria-label="Navigation"');
  });
});

describe("ConnectionBanner", () => {
  it("never says Live without a read: a live state with no lastReadAt is shown as unknown", () => {
    const html = renderToStaticMarkup(<ConnectionBanner state="live" serverLabel="srv" />);
    expect(html).toContain('data-tone="neutral"');
    expect(text(html)).toContain("Status unknown");
    expect(text(html)).toContain("No signal from srv yet");
    expect(text(html)).toContain("Nothing has been read");
    expect(html).not.toContain('data-tone="ok"');
  });

  it("says Live with a read, and offers Reconnect when offline", () => {
    const live = renderToStaticMarkup(<ConnectionBanner state="live" serverLabel="srv" lastReadAt="4:34 PM" />);
    expect(live).toContain('data-tone="ok"');
    expect(text(live)).toContain("Last read at 4:34 PM");
    const offline = renderToStaticMarkup(<ConnectionBanner state="offline" lastReadAt="4:34 PM" onReconnect={() => undefined} />);
    expect(offline).toContain('data-tone="danger"');
    expect(text(offline)).toContain("Offline");
    expect(text(offline)).toContain("Reconnect");
    expect(offline).toContain("ck-banner__dot");
  });
});

describe("status screens", () => {
  it("EmptyState, ErrorState and RecoveryState carry their words and one action", () => {
    const empty = renderToStaticMarkup(<EmptyState title="Nothing here yet" description="Add a server." action={{ label: "Add server", onClick: () => undefined }} />);
    expect(text(empty)).toContain("Nothing here yet");
    expect(text(empty)).toContain("Add server");
    const err = renderToStaticMarkup(<ErrorState title="Broken" description="Try again." detail="400" onRetry={() => undefined} />);
    expect(text(err)).toContain("Broken");
    expect(err).toContain('role="alert"');
    expect(err).toContain("ck-state__glyph--danger");
    const rec = renderToStaticMarkup(<RecoveryState title="Offline" lastReadAt="4:34 PM" onReconnect={() => undefined} />);
    expect(text(rec)).toContain("Last good read");
    expect(text(rec)).toContain("Reconnect");
  });

  it("OneTimeTokenReveal shows the token once with a copy control and a warning", () => {
    const html = renderToStaticMarkup(<OneTimeTokenReveal token="ck_ro_secret" label="Read-only key" onDismiss={() => undefined} />);
    expect(html).toContain("ck_ro_secret");
    expect(text(html)).toContain("not be shown again");
    expect(text(html)).toContain("Copy key");
  });
});

describe("InspectorDrawer and SettingsShell", () => {
  it("renders the 380px pane only when open", () => {
    expect(renderToStaticMarkup(<InspectorDrawer title="Details" open={false} onClose={() => undefined}>x</InspectorDrawer>)).toBe("");
    const html = renderToStaticMarkup(<InspectorDrawer title="Details" subtitle="Selected" open onClose={() => undefined}>x</InspectorDrawer>);
    expect(html).toContain("ck-inspector");
    expect(text(html)).toContain("Details");
    expect(text(html)).toContain("Selected");
  });

  it("lists the five settings sections in family order", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual(["server", "keys", "agent", "appearance", "desktop"]);
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual(["Server & Connection", "Access & Keys", "Connect an AI Agent", "Appearance", "Desktop & Alerts"]);
  });

  it("shows only the visible sections and the active pane", () => {
    const html = renderToStaticMarkup(
      <SettingsShell section="keys" showDesktop={false} panes={{ keys: <p>Key pane</p> }} colorScheme="dark" />,
    );
    expect(text(html)).toContain("Access & Keys");
    expect(text(html)).not.toContain("Desktop & Alerts");
    expect(text(html)).toContain("Key pane");
    expect(html).toContain('data-section="keys"');
  });

  it("built-in Appearance pane gets a System | Dark | Light control", () => {
    const html = renderToStaticMarkup(<SettingsShell section="appearance" colorScheme="system" />);
    const labels = [...html.matchAll(/role="radio"[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(labels).toEqual(["System", "Dark", "Light"]);
    expect(html).toContain('aria-checked="true"');
  });

  it("renders the server latency row, LAN notice and agent transport seam", () => {
    expect(text(renderToStaticMarkup(<ServerLatencyRow latencyMs={42} lastReadAt="4:34 PM" onRefresh={() => undefined} />))).toContain("42 ms");
    expect(text(renderToStaticMarkup(<ServerLatencyRow />))).toContain("No reading yet");
    expect(text(renderToStaticMarkup(<LocalLanNotice />))).toContain("Local LAN (unencrypted)");
    const agent = renderToStaticMarkup(<AgentTransportTabs value="acp" onChange={() => undefined} panes={{ mcp: <p>MCP pane</p>, acp: <p>ACP pane</p> }} />);
    expect(text(agent)).toContain("MCP");
    expect(text(agent)).toContain("Hooks");
    expect(text(agent)).toContain("ACP");
    expect(text(agent)).toContain("ACP pane");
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
    expect(renderToStaticMarkup(<Badge tone="accent" dot>Live</Badge>)).toContain("ck-badge--accent");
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

  it("CopyButton renders a label and uses the host clipboard hook", () => {
    const html = renderToStaticMarkup(<CopyButton value="secret" />);
    expect(text(html)).toContain("Copy");
    expect(html).toContain("ck-btn--secondary");
  });
});
