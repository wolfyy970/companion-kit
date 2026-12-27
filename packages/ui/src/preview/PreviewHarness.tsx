import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Activity01Icon,
  AlertCircleIcon,
  Book02Icon,
  BubbleChatIcon,
  Clock01Icon,
  Layers01Icon,
  Mail01Icon,
  MapsIcon,
  Notification03Icon,
  SentIcon,
  ServerStack01Icon,
  UserAdd01Icon,
  UserMultiple02Icon,
  WifiOff01Icon,
} from "@hugeicons/core-free-icons";
import { FirstScreen } from "../open/FirstScreen.js";
import { shellConnection } from "../open/shell-connection.js";
import type { OpenAction, OpenView, ServerView } from "../open/types.js";
import type { PermissionView } from "../permissions/types.js";
import { projectSwitcher, type ShellProject } from "../shell/AppSwitcher.js";
import { AppShell } from "../shell/AppShell.js";
import type { ConnectionState, ShellBrand, ShellConnection, ShellPlace } from "../shell/types.js";
import { SettingsShell, SettingsRow, type SettingsShellProps } from "../shell/SettingsShell.js";
import type { CommandItem } from "../command/CommandPalette.js";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { InlineConfirm } from "../confirm/InlineConfirm.js";
import { EmptyState, ErrorState } from "../status/States.js";
import { ConversationBoard } from "../conversation/ConversationBoard.js";
import type { ConversationAdapter } from "../conversation/adapter.js";
import type { Topic } from "../conversation/types.js";
import { Badge, Card, Spinner } from "../primitives/StatusBits.js";
import { Button } from "../primitives/Button.js";
import { Icon } from "../primitives/Icon.js";
import { ExampleAgents } from "./ExampleAgents.js";
import type { ColorSchemePreference } from "../tokens/color-scheme.js";

/** From the first launch on: "before" the first search, "choosing" a server, "blocked" when macOS keeps the app from the network, the "key" for it, "kept-away" when macOS keeps it from the server it had, and then the app. */
export const PREVIEW_SCENARIOS = ["before", "choosing", "blocked", "key", "kept-away", "populated", "readonly", "empty", "loading", "offline", "unread", "auth", "error", "conversation", "settings"] as const;
export type PreviewScenario = (typeof PREVIEW_SCENARIOS)[number];
/** Three widths of a Mac window, and a phone's browser. */
export type PreviewViewport = "desktop" | "compact" | "narrow" | "phone";

export const PREVIEW_VIEWPORTS: ReadonlyArray<{ id: PreviewViewport; label: string; width: number }> = [
  { id: "desktop", label: "1360", width: 1360 },
  { id: "compact", label: "900", width: 900 },
  { id: "narrow", label: "600", width: 600 },
  { id: "phone", label: "375", width: 375 },
];

/** What an app hands to the shell, as far as a preview needs it. */
export interface PreviewApp {
  brand: ShellBrand;
  places: ReadonlyArray<ShellPlace>;
  /** Where its server is, "basil.lan". */
  server?: string;
  ownSection?: SettingsShellProps["ownSection"];
}

/**
 * The family, as four examples named after what they are for: one look shows whether a
 * change to the shell suits them all.
 */
export const PREVIEW_APPS: Readonly<Record<"mail" | "map" | "queue" | "watch", PreviewApp>> = {
  mail: {
    brand: { name: "Mail", mark: <Icon icon={Mail01Icon} size={14} />, open: "Harbour Books" },
    places: [
      { id: "invitations", label: "Invitations", icon: UserAdd01Icon, waiting: { count: 3, todo: "review", leadsTo: { onSelect: () => undefined } } },
      { id: "product", label: "Product updates", icon: Notification03Icon },
      { id: "news", label: "News", icon: Book02Icon },
      { id: "people", label: "People", icon: UserMultiple02Icon },
      { id: "activity", label: "Activity", icon: Clock01Icon },
    ],
    ownSection: { label: "Sending", icon: SentIcon, pane: <SettingsRow title="Sender" description="Harbour Books, hello@harbour.example" /> },
  },
  map: {
    brand: { name: "Map", mark: <Icon icon={MapsIcon} size={14} />, open: "Harbour Books" },
    server: "harbour.local",
    places: [
      { id: "map", label: "Map", icon: MapsIcon },
      { id: "schedules", label: "Schedules", icon: Clock01Icon },
      { id: "loose", label: "Loose ends", icon: AlertCircleIcon, waiting: { count: 8, todo: "look at" } },
    ],
  },
  queue: {
    brand: { name: "Queue", mark: <Icon icon={Layers01Icon} size={14} /> },
    server: "SynologyNAS2.local",
    places: [
      { id: "queue", label: "Queue", icon: Layers01Icon },
      { id: "fleet", label: "Fleet", icon: Activity01Icon },
      { id: "discussion", label: "Discussion", icon: BubbleChatIcon, waiting: { count: 1, todo: "answer" } },
    ],
  },
  watch: {
    brand: { name: "Watch", mark: <Icon icon={Activity01Icon} size={14} /> },
    server: "basil.lan",
    places: [
      { id: "now", label: "Now", icon: Activity01Icon, waiting: { count: 1, todo: "look at", urgent: true } },
      { id: "machines", label: "Machines", icon: ServerStack01Icon },
      { id: "history", label: "History", icon: Clock01Icon },
    ],
  },
};
type ExampleId = keyof typeof PREVIEW_APPS;
const EXAMPLES = Object.keys(PREVIEW_APPS) as ExampleId[];

export interface PreviewHarnessProps {
  /** Which scenario renders. Defaults to the ?state= URL param, then "populated". */
  scenario?: PreviewScenario;
  /** The host's own app. Without it, one of the examples: ?app=mail, map, queue or watch. */
  app?: PreviewApp;
  /** Content for the main view instead of the harness's own. */
  renderScenario?: (scenario: PreviewScenario) => ReactNode;
  theme?: ColorSchemePreference;
  onThemeChange?: (theme: ColorSchemePreference) => void;
  /** Hide the floating dev toolbar. */
  hideToolbar?: boolean;
  /** How wide, and whether it is a Mac window. Defaults to the ?viewport= URL param, then "desktop". */
  viewport?: PreviewViewport;
  /** Read ?state=, ?app=, ?theme= and ?viewport= on mount. Default true in a browser. */
  readUrl?: boolean;
  /**
   * App already renders AppShell in its own root tree. Skip the shell chrome
   * and render the scenario content (plus the toolbar and overlays) directly.
   */
  overlayOnly?: boolean;
}

const NOW = new Date("2026-12-22T17:05:00Z");

const viewOfServer = (host: string): ServerView => ({ id: `http://${host}:4400`, name: host.split(".")[0]!, address: host });
/** Another one on the network, to choose from. */
const OTHER = viewOfServer("office.lan");

const LOCAL_NETWORK: PermissionView = { id: "local-network", state: "denied", opens: "privacy", pageName: "Local Network", add: "plus", needsRestart: false };

/** What `createConnection` would say in a Mac app. `behind` is there while another server is chosen from inside the app. */
function viewOf(scenario: PreviewScenario, server: ServerView, own: ServerView, readAt: string, behind: boolean): OpenView {
  const view: OpenView = { at: "in", server, trying: false, problem: null, answeredAt: readAt, open: { server, turn: 1 }, back: false, found: [own, OTHER], search: "done", ways: [] };
  switch (scenario) {
    case "choosing":
      return { ...view, at: "choosing", server: null, back: behind, open: behind ? view.open : null };
    case "before":
      return { ...view, at: "choosing", server: null, open: null, found: [], search: "before", permission: { ...LOCAL_NETWORK, state: "before" } };
    case "blocked":
      return { ...view, at: "choosing", server: null, open: null, found: [], search: "blocked", permission: LOCAL_NETWORK };
    case "kept-away":
      return { ...view, at: "away", problem: "blocked", open: null, permission: LOCAL_NETWORK };
    case "key":
      return { ...view, at: "key", back: true, open: null };
    case "auth":
      return { ...view, at: "key", back: true, open: null, problem: "taken-back" };
    case "offline":
      return { ...view, at: "away", problem: "no-answer" };
    case "unread":
      return { ...view, at: "away", problem: "no-answer", open: null };
    default:
      return view;
  }
}

/** Where a scenario isn't "live" in a browser. "unread" is offline as well, with nothing read before. */
const CONNECTION: Partial<Record<PreviewScenario, ConnectionState>> = { offline: "offline", unread: "offline", auth: "unauthorized", loading: "unknown", error: "reconnecting" };

function sampleTopics(): Topic[] {
  return [
    {
      id: "net",
      title: "Alpha's network is slow",
      gist: "Two checks in a row failed.",
      group: "first",
      owner: { name: "team-alpha lead", kind: "agent" },
      ask: "Swap the cable.",
      people: [
        { name: "The app", kind: "system", action: "opened it", at: "2026-12-22T09:00:00Z" },
        { name: "team-alpha lead", kind: "agent", action: "asked you", at: "2026-12-22T16:36:00Z" },
      ],
      lastAt: "2026-12-22T16:36:00Z",
    },
    {
      id: "queue",
      title: "Queue depth is climbing",
      gist: "One worker is idle.",
      group: "working",
      owner: { name: "team-alpha builder", kind: "agent" },
      people: [{ name: "team-alpha builder", kind: "agent", action: "picked it up", at: "2026-12-22T16:20:00Z" }],
      lastAt: "2026-12-22T16:20:00Z",
    },
    {
      id: "blip",
      title: "Beta failed once",
      gist: "It cleared by itself.",
      group: "resolved",
      settledBy: { name: "The app", kind: "system", prefix: "Settled by" },
      people: [{ name: "The app", kind: "system", action: "settled it", at: "2026-12-22T14:00:00Z" }],
      lastAt: "2026-12-22T14:00:00Z",
    },
  ];
}

function sampleAdapter(): ConversationAdapter {
  const topics = sampleTopics();
  return {
    groupLabels: { first: "Needs you", working: "Agents on it", resolved: "Recently resolved" },
    listTopics: async () => topics,
    getTopic: async (id) => {
      const t = topics.find((x) => x.id === id) ?? topics[0]!;
      return {
        ...t,
        meta: "Opened 3 h ago",
        items: [
          { type: "event", ev: "opened", at: "2026-12-22T09:00:00Z", by: "The app", text: "opened this" },
          { type: "message", by: { name: "team-alpha lead", kind: "agent" }, at: "2026-12-22T16:34:00Z", text: "It came up slow." },
          { type: "message", by: { name: "team-alpha lead", kind: "agent" }, at: "2026-12-22T16:35:00Z", text: "Swap the cable.", ask: true },
        ],
        status: { tone: "waiting", who: { name: "team-alpha lead", kind: "agent" }, text: "is waiting on you" },
      };
    },
    reply: async () => undefined,
    resolve: async () => undefined,
    claim: async () => undefined,
    reopen: async () => undefined,
    handover: async () => undefined,
  };
}

/** A value from the address, if it is one of those there are. */
function fromUrl<T extends string>(key: string, known: readonly T[]): T | null {
  const value = new URLSearchParams(window.location.search).get(key);
  return known.find((k) => k === value) ?? null;
}

/**
 * Deterministic preview harness. Renders the whole shell against a `?state=`
 * scenario and a quiet floating dev toolbar, so every app gets instant visual QA
 * without a live server.
 */
export function PreviewHarness({ scenario, app, renderScenario, theme = "dark", onThemeChange, hideToolbar = false, viewport: givenViewport, readUrl = true, overlayOnly = false }: PreviewHarnessProps) {
  // The first render reads nothing from the window, so that the server and the browser agree.
  const [innerScenario, setInnerScenario] = useState<PreviewScenario>("populated");
  const [example, setExample] = useState<ExampleId>("mail");
  const [innerViewport, setViewport] = useState<PreviewViewport>("desktop");
  const [innerTheme, setInnerTheme] = useState<ColorSchemePreference>(theme);
  const [now, setNow] = useState(NOW);
  const [projects, setProjects] = useState<ShellProject[]>([
    { id: "store", name: "Storefront", badge: "3" },
    { id: "billing", name: "Billing" },
    { id: "warehouse", name: "Warehouse" },
  ]);
  const [projectId, setProjectId] = useState("store");
  const [place, setPlace] = useState<string | null>(null);
  /** The server that was pressed, if it wasn't the app's own. */
  const [picked, setPicked] = useState<string | null>(null);
  /** What was shown when somebody went to choose another server. */
  const [behind, setBehind] = useState<PreviewScenario | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  useEffect(() => {
    setNow(new Date());
    if (!readUrl) return;
    setInnerScenario((was) => fromUrl("state", PREVIEW_SCENARIOS) ?? was);
    setExample((was) => fromUrl("app", EXAMPLES) ?? was);
    setInnerTheme((was) => fromUrl("theme", ["dark", "light"]) ?? was);
    setViewport((was) => fromUrl("viewport", PREVIEW_VIEWPORTS.map((v) => v.id)) ?? was);
  }, [readUrl]);

  const shown = app ?? PREVIEW_APPS[example];
  const own = viewOfServer(shown.server ?? "basil.lan");
  const server = [own, OTHER].find((s) => s.id === picked) ?? own;
  const viewport = givenViewport ?? innerViewport;
  const macWindow = viewport !== "phone";
  const active = scenario ?? innerScenario;
  // Before the first read an app knows neither what is open nor what waits.
  const nothingRead = active === "loading" || active === "unread";
  const brand = nothingRead ? { ...shown.brand, open: undefined } : shown.brand;
  const places = nothingRead ? shown.places.map((p) => ({ ...p, waiting: undefined })) : shown.places;
  // While all is well it was read just now, and otherwise always 8 minutes ago, so that it looks the same whenever it is opened.
  const readAt = new Date(now.getTime() - (CONNECTION[active] ? 8 * 60_000 : 0)).toISOString();
  const activeTheme = onThemeChange ? theme : innerTheme;
  const setTheme = onThemeChange ?? setInnerTheme;
  const activePlace = places.find((p) => p.id === place) ?? places[0];

  const setScenario = useCallback((next: PreviewScenario) => {
    setInnerScenario(next);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("state", next);
      window.history.replaceState({}, "", url.toString());
    } catch {
      // A sandboxed frame may refuse history writes; the in-memory state still holds.
    }
  }, []);
  const openSettings = () => setScenario("settings");

  // Apply the theme to the preview root so tokens flip without a host color-scheme controller.
  useEffect(() => {
    const root = document.documentElement;
    if (activeTheme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", activeTheme);
  }, [activeTheme]);

  const adapter = useMemo(sampleAdapter, []);

  const onAction = (action: OpenAction) => {
    switch (action.do) {
      case "find":
      case "open-settings":
        return setScenario("choosing");
      case "choose":
        setBehind(active);
        return setScenario("choosing");
      case "connect":
        setPicked(action.server);
        return setScenario("key");
      case "address":
        return setScenario("key");
      case "back":
        return setScenario((active === "choosing" && behind) || "choosing");
      case "key":
      case "again":
        setBehind(null);
        return setScenario("populated");
      case "sign-out":
        setBehind(null);
        return setScenario("choosing");
    }
  };
  // The same three facts go to the first screen and to the shell, as in an app.
  const opening = { app: brand.name, view: viewOf(active, server, own, readAt, behind !== null), onAction };
  const state = CONNECTION[active] ?? "live";
  const connection: ShellConnection = macWindow
    ? { ...shellConnection(opening), readOnly: active === "readonly", latencyMs: active === "offline" ? undefined : 12 }
    : { state, serverLabel: server.name, readOnly: active === "readonly", lastReadAt: nothingRead ? undefined : readAt, onReconnect: () => setScenario("populated") };

  const switcher = app || nothingRead ? undefined : projectSwitcher({
    projects,
    activeId: projectId,
    onSelect: setProjectId,
    connection,
    onAddProject: () => {
      const number = projects.length + 1;
      const project = { id: `project-${number}`, name: `Project ${number}` };
      setProjects([...projects, project]);
      setProjectId(project.id);
    },
  });

  const commands: CommandItem[] = [
    { id: "theme", group: "Appearance", label: activeTheme === "dark" ? "Light" : "Dark", onSelect: () => setTheme(activeTheme === "dark" ? "light" : "dark") },
  ];

  const page = (): ReactNode => {
    switch (active) {
      case "empty":
        return <EmptyState title="Nothing here yet" description="Once this app has read from a server, its items show up here." action={{ label: "Open Settings", onClick: openSettings }} />;
      case "loading":
        return (
          <div className="ck-state">
            <Spinner />
          </div>
        );
      case "unread":
        return <EmptyState icon={WifiOff01Icon} title={`There is nothing to show until ${server.name} answers for the first time.`} />;
      case "error":
        return (
          <ErrorState
            title="The server sent something this app could not read"
            description="Try again, or open Settings to check the server address."
            detail="Unexpected token in response body (400)"
            onRetry={() => setScenario("populated")}
          />
        );
      case "conversation":
        return <ConversationBoard adapter={adapter} viewer={{ name: "You", kind: "person" }} now={NOW} title="Conversations" subtitle="Needs you, agents on it, recently resolved" />;
      case "settings":
        return (
          <SettingsShell
            connection={connection}
            account={{ name: "you@harbour.example", onSignOut: () => onAction({ do: "sign-out" }) }}
            colorScheme={activeTheme}
            onColorSchemeChange={setTheme}
            ownSection={shown.ownSection}
            panes={{
              agents: <ExampleAgents app={shown.brand.name} connection={connection} now={now} />,
              desktop: (
                <SettingsRow title="Menu bar" description="Keep the app running in the menu bar.">
                  <InlineConfirm actionId="preview-tray" label="Enable" confirmLabel="Confirm enable" onConfirm={() => undefined} />
                </SettingsRow>
              ),
            }}
          />
        );
      // Offline the page stays as it was. With "auth" it is hidden for the app, so it is handed over all the same.
      default:
        return (
          <div style={{ padding: "8px 26px 24px", display: "grid", gap: 16, justifyItems: "start" }}>
            <h1 style={{ margin: 0, fontSize: 21, fontWeight: 600, letterSpacing: "-0.01em" }}>{activePlace?.label}</h1>
            <Card>
              <Badge dot tone="ok">
                Healthy
              </Badge>
              <p style={{ margin: "8px 0", color: "var(--color-muted)", fontSize: 13 }}>What there is to see here, and how many there are.</p>
              <InlineConfirm actionId="preview-ack" label="Acknowledge" confirmLabel="Confirm acknowledge" onConfirm={() => undefined} />
            </Card>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <Button variant="primary" onClick={() => setInspectorOpen(true)}>
                Show details
              </Button>
              <Button onClick={() => setConfirmOpen(true)}>Remove</Button>
            </div>
          </div>
        );
    }
  };
  const main = renderScenario?.(active) ?? page();
  const shell = overlayOnly ? null : (
    <AppShell
      brand={brand}
      places={places}
      activeId={active === "settings" ? "settings" : (activePlace?.id ?? null)}
      onSelect={(id) => {
        if (id === "settings") return openSettings();
        setPlace(id);
        if (active === "settings") setScenario("populated");
      }}
      connection={connection}
      switcher={switcher}
      commands={commands}
      desktopChrome={macWindow}
      onRefresh={() => setNow(new Date())}
      inspector={
        inspectorOpen
          ? {
              title: "Details",
              subtitle: "What was picked",
              content: <p style={{ margin: 0, color: "var(--color-muted)", fontSize: 13 }}>Everything there is to know about it.</p>,
              onClose: () => setInspectorOpen(false),
            }
          : null
      }
    >
      {main}
    </AppShell>
  );

  return (
    <div className="ck-preview" data-scenario={active} data-viewport={viewport}>
      <div className="ck-preview__frame" style={{ maxWidth: PREVIEW_VIEWPORTS.find((v) => v.id === viewport)!.width }}>
        {overlayOnly ? (
          main
        ) : macWindow || active === "choosing" || active === "key" ? (
          <FirstScreen {...opening} mark={brand.mark}>
            {shell}
          </FirstScreen>
        ) : (
          shell
        )}
        {macWindow && !overlayOnly ? <MacButtons /> : null}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        actionId="preview-remove"
        title="Remove this?"
        description="It is removed from this machine."
        confirmLabel="Remove"
        confirmText="remove"
        tone="danger"
        onConfirm={() => setConfirmOpen(false)}
      />

      {hideToolbar ? null : (
        <div className="ck-preview__bar" role="toolbar" aria-label="Preview controls">
          {app || overlayOnly ? null : <Choice label="App" value={example} options={EXAMPLES} onChange={setExample} />}
          <Choice label="Scenario" value={active} options={PREVIEW_SCENARIOS} onChange={setScenario} />
          <div className="ck-preview__seg" role="group" aria-label="Theme">
            {(["dark", "light"] as const).map((t) => (
              <button key={t} type="button" aria-pressed={activeTheme === t} onClick={() => setTheme(t)}>
                {t === "dark" ? "Dark" : "Light"}
              </button>
            ))}
          </div>
          <div className="ck-preview__seg" role="group" aria-label="Viewport">
            {PREVIEW_VIEWPORTS.map((v) => (
              <button key={v.id} type="button" aria-pressed={viewport === v.id} onClick={() => setViewport(v.id)}>
                {v.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The window's three buttons, which macOS draws and no app does: whatever lies under them
 * can't be read or pressed. They stand where a real window of the kit has them. AppKit puts
 * the first at 9, 9 with 14px across, Electrobun 2.0.8 adds the kit's `trafficLightOffset`
 * of 10, 4 and puts one every 20px: from 19 to 73px across, and from 13 to 27px down.
 */
function MacButtons() {
  return (
    <div className="ck-preview__buttons" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly T[]; onChange: (value: T) => void }) {
  return (
    <label className="ck-preview__field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}
