import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppShell, type ShellNavGroup } from "../shell/AppShell.js";
import { InspectorDrawer } from "../shell/InspectorDrawer.js";
import { SettingsShell, SettingsRow, type SettingsPaneProps } from "../shell/SettingsShell.js";
import { CommandPalette, type CommandItem } from "../command/CommandPalette.js";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { InlineConfirm } from "../confirm/InlineConfirm.js";
import { ConnectionBanner } from "../status/ConnectionBanner.js";
import { EmptyState, ErrorState, OneTimeTokenReveal, RecoveryState } from "../status/States.js";
import { ConversationBoard } from "../conversation/ConversationBoard.js";
import type { ConversationAdapter } from "../conversation/adapter.js";
import type { Topic } from "../conversation/types.js";
import { Badge, Card, Spinner } from "../primitives/StatusBits.js";
import { Button } from "../primitives/Button.js";
import type { ColorSchemePreference } from "../tokens/color-scheme.js";
import {
  ComputerDesk01Icon,
  DashboardSquare01Icon,
  ServerStack01Icon,
  Settings01Icon,
  UserIcon,
} from "@hugeicons/core-free-icons";
import { Icon } from "../primitives/Icon.js";

export type PreviewScenario = "populated" | "empty" | "loading" | "offline" | "auth" | "error" | "conversation" | "settings";
export type PreviewViewport = "desktop" | "compact" | "phone";

export const PREVIEW_SCENARIOS: ReadonlyArray<PreviewScenario> = [
  "populated",
  "empty",
  "loading",
  "offline",
  "auth",
  "error",
  "conversation",
  "settings",
];

/** Matches the shell's own mobile breakpoint (`(max-width: 680px)` in AppShell). */
const MOBILE_BREAKPOINT_PX = 680;

export const PREVIEW_VIEWPORTS: ReadonlyArray<{ id: PreviewViewport; label: string; width: number | null }> = [
  { id: "desktop", label: "1360", width: 1360 },
  { id: "compact", label: "900", width: 900 },
  { id: "phone", label: "375", width: 375 },
];

export interface PreviewHarnessProps {
  /** Which scenario renders. Defaults to the ?state= URL param, then "populated". */
  scenario?: PreviewScenario;
  /** Brand shown in the shell. Neutral by default. */
  brand?: { name: string; mark: ReactNode };
  /** Extra content rendered into the main view for scenarios that accept it (populated / empty / loading / offline / auth / error). */
  renderScenario?: (scenario: PreviewScenario) => ReactNode;
  /** Extra shell props the host wants in preview. */
  navGroups?: ShellNavGroup[];
  /** Current theme, for the toolbar. */
  theme?: ColorSchemePreference;
  onThemeChange?: (theme: ColorSchemePreference) => void;
  /** Hide the floating dev toolbar. */
  hideToolbar?: boolean;
  /** Read the ?state= query param on mount. Default true in a browser. */
  readUrl?: boolean;
  /**
   * App already renders AppShell in its own root tree. Skip the shell chrome
   * and render the scenario content (plus the toolbar and overlays) directly.
   */
  overlayOnly?: boolean;
}

const DEFAULT_GROUPS: ShellNavGroup[] = [
  {
    id: "views",
    heading: "Views",
    count: 3,
    collapsible: true,
    items: [
      { id: "overview", label: "Overview", icon: <Icon icon={DashboardSquare01Icon} />, shortcutIndex: 1 },
      { id: "servers", label: "Servers", icon: <Icon icon={ServerStack01Icon} />, badgeCount: 3, shortcutIndex: 2 },
      { id: "people", label: "People", icon: <Icon icon={UserIcon} />, shortcutIndex: 3 },
    ],
  },
  {
    id: "work",
    heading: "Work",
    count: 1,
    collapsible: true,
    items: [{ id: "conversations", label: "Conversations", icon: <Icon icon={ComputerDesk01Icon} />, badgeCount: 4, badgeTone: "warn", shortcutIndex: 4 }],
  },
];

const NOW = new Date("2026-12-22T17:05:00Z");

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

function readUrlScenario(): PreviewScenario | null {
  if (typeof window === "undefined" || typeof window.location === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("state");
    return state && (PREVIEW_SCENARIOS as readonly string[]).includes(state) ? (state as PreviewScenario) : null;
  } catch {
    return null;
  }
}

/**
 * Deterministic preview harness. Renders the whole shell against a `?state=`
 * scenario and a quiet floating dev toolbar (theme, viewport, scenario) so
 * every app gets instant visual QA without a live server.
 */
export function PreviewHarness({
  scenario,
  brand = { name: "Companion Kit", mark: <Icon icon={DashboardSquare01Icon} size={14} /> },
  renderScenario,
  navGroups = DEFAULT_GROUPS,
  theme = "dark",
  onThemeChange,
  hideToolbar = false,
  readUrl = true,
  overlayOnly = false,
}: PreviewHarnessProps) {
  // Initial render is deterministic (no window access) so SSR markup and the first
  // client pass agree. The ?state= query param is read and applied inside an effect.
  const [fromUrl, setFromUrl] = useState<PreviewScenario | null>(null);
  const [innerScenario, setInnerScenario] = useState<PreviewScenario>(scenario ?? "populated");
  const [viewport, setViewport] = useState<PreviewViewport>("desktop");
  const [innerTheme, setInnerTheme] = useState<ColorSchemePreference>(theme);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [activeNav, setActiveNav] = useState("overview");

  useEffect(() => {
    if (!readUrl) return;
    setFromUrl(readUrlScenario());
  }, [readUrl]);

  const active: PreviewScenario = scenario ?? fromUrl ?? innerScenario;
  const activeTheme = onThemeChange ? theme : innerTheme;

  const setScenario = useCallback((next: PreviewScenario) => {
    setInnerScenario(next);
    if (typeof window !== "undefined" && typeof window.history?.replaceState === "function") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("state", next);
        window.history.replaceState({}, "", url.toString());
      } catch {
        // A sandboxed frame may refuse history writes; the in-memory state still holds.
      }
    }
  }, []);

  const setTheme = (next: ColorSchemePreference) => {
    if (onThemeChange) onThemeChange(next);
    else setInnerTheme(next);
  };

  // Apply the theme to the preview root so tokens flip without a host color-scheme controller.
  useEffect(() => {
    const root = typeof document !== "undefined" ? document.documentElement : null;
    if (!root) return;
    if (activeTheme === "dark" || activeTheme === "light") root.setAttribute("data-theme", activeTheme);
    else root.removeAttribute("data-theme");
  }, [activeTheme]);

  const adapter = useMemo(sampleAdapter, []);

  const connectionState =
    active === "offline" ? "offline" : active === "auth" ? "unauthorized" : active === "loading" ? "unknown" : active === "error" ? "reconnecting" : "live";

  const commands: CommandItem[] = useMemo(
    () => [
      { id: "go-overview", group: "Views", label: "Go to Overview", shortcut: "Cmd+1", icon: <Icon icon={DashboardSquare01Icon} />, onSelect: () => setActiveNav("overview") },
      { id: "go-servers", group: "Views", label: "Go to Servers", shortcut: "Cmd+2", icon: <Icon icon={ServerStack01Icon} />, onSelect: () => setActiveNav("servers") },
      { id: "toggle-theme", group: "Appearance", label: "Toggle theme", detail: activeTheme === "dark" ? "Dark" : "Light", onSelect: () => setTheme(activeTheme === "dark" ? "light" : "dark") },
      { id: "settings", group: "Server", label: "Open Settings", shortcut: "Cmd+,", icon: <Icon icon={Settings01Icon} />, onSelect: () => setScenario("settings") },
      { id: "refresh", group: "Server", label: "Refresh", shortcut: "Cmd+R", onSelect: () => setScenario(active) },
    ],
    [active, activeTheme, setScenario],
  );

  const settingsPanes: SettingsPaneProps = {
    server: (
      <>
        <Card>
          <SettingsRow title="local.example:4400" description="Discovered on this network. IPv4 192.168.1.24.">
            <Badge tone="accent" dot>
              Connected
            </Badge>
          </SettingsRow>
        </Card>
        <Card>
          <SettingsRow title="Keychain status" description="Server key stored in the login keychain, service companion.example.">
            <Badge tone="neutral">Present</Badge>
          </SettingsRow>
        </Card>
      </>
    ),
    keys: (
      <>
        <OneTimeTokenReveal token="ck_ro_1a2b3c4d5e6f7g8h9i0j" label="Read-only key" onDismiss={undefined} />
        <Card>
          <SettingsRow title="Read and write key" description="Used by the agent on this machine.">
            <Button size="sm" variant="secondary">
              Rotate
            </Button>
          </SettingsRow>
        </Card>
      </>
    ),
    agent: (
      <Card>
        <SettingsRow title="Streamable HTTP MCP" description="Point an MCP client at the URL below with a read-only key.">
          <Badge tone="neutral">MCP today</Badge>
        </SettingsRow>
      </Card>
    ),
    appearance: undefined,
    desktop: (
      <Card>
        <SettingsRow title="Tray icon" description="Keep the app running in the menu bar.">
          <InlineConfirm actionId="preview-tray" label="Enable" confirmLabel="Confirm enable" onConfirm={() => undefined} />
        </SettingsRow>
      </Card>
    ),
  };

  let main: ReactNode;
  switch (active) {
    case "empty":
      main = renderScenario?.(active) ?? (
        <EmptyState
          title="Nothing here yet"
          description="Once this app has read from a server, its items show up here."
          action={{ label: "Open Settings", onClick: () => setScenario("settings") }}
        />
      );
      break;
    case "loading":
      main = renderScenario?.(active) ?? (
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: 32, color: "var(--color-muted)" }} role="status">
          <Spinner />
          Loading
        </div>
      );
      break;
    case "offline":
      main = renderScenario?.(active) ?? (
        <RecoveryState
          title="Offline"
          description="This view cannot reach the server. Showing the last good read is not safe, so it is hidden."
          lastReadAt="Dec 22, 2026, 4:34 PM"
          onReconnect={() => setScenario("populated")}
          onOpenSettings={() => setScenario("settings")}
        />
      );
      break;
    case "auth":
      main = renderScenario?.(active) ?? (
        <RecoveryState
          title="Sign in needed"
          description="The key for this server was refused or has been revoked. Open Settings to use a current key."
          onOpenSettings={() => setScenario("settings")}
        />
      );
      break;
    case "error":
      main = renderScenario?.(active) ?? (
        <ErrorState
          title="The server sent something this app could not read"
          description="Try again, or open Settings to check the server address."
          detail="Unexpected token in response body (400)"
          onRetry={() => setScenario("populated")}
          onOpenSettings={() => setScenario("settings")}
        />
      );
      break;
    case "conversation":
      main = renderScenario?.(active) ?? (
        <ConversationBoard adapter={adapter} viewer={{ name: "You", kind: "person" }} now={NOW} title="Conversations" subtitle="Needs you, agents on it, recently resolved" />
      );
      break;
    case "settings":
      main = renderScenario?.(active) ?? (
        <SettingsShell
          panes={settingsPanes}
          colorScheme={activeTheme}
          onColorSchemeChange={setTheme}
        />
      );
      break;
    case "populated":
    default:
      main =
        renderScenario?.(active) ?? (
          <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 12 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>Overview</h1>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <Card>
                <Badge tone="accent" dot>
                  Live
                </Badge>
                <p style={{ margin: "8px 0 0", color: "var(--color-muted)", fontSize: 13 }}>Everything read at 4:34 PM.</p>
              </Card>
              <Card>
                <InlineConfirm actionId="preview-ack" label="Acknowledge" confirmLabel="Confirm acknowledge" onConfirm={() => undefined} />
                <p style={{ margin: "8px 0 0", color: "var(--color-muted)", fontSize: 13 }}>Two-tap reversible toggle.</p>
              </Card>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="primary" onClick={() => setConfirmOpen(true)}>
                Delete server
              </Button>
              <Button variant="secondary" onClick={() => setPaletteOpen(true)}>
                Open command palette
              </Button>
            </div>
          </div>
        );
      break;
  }

  const width = PREVIEW_VIEWPORTS.find((v) => v.id === viewport)?.width ?? null;
  // The phone (375px) viewport is narrower than the shell's 680px breakpoint; the
  // frame is a CSS-sized box, so the shell would still see the host window width.
  // Force the mobile top bar + drawer layout when the preview is emulating a phone.
  const phoneViewport = width !== null && width <= MOBILE_BREAKPOINT_PX;

  return (
    <div className="ck-preview" data-scenario={active} data-viewport={viewport}>
      <div className="ck-preview__frame" style={{ width: width ?? "100%", maxWidth: "100%", height: "100%" }}>
        {overlayOnly ? (
          <div className="ck-preview__overlay" data-mode="overlay">
            {main}
          </div>
        ) : (
        <AppShell
          brand={brand}
          groups={navGroups}
          activeId={activeNav}
          onSelect={setActiveNav}
          connection={{
            state: connectionState,
            serverLabel: active === "offline" || active === "auth" ? "No server" : "local.example:4400",
            lastReadAt: active === "populated" ? "Dec 22, 2026, 4:34 PM" : undefined,
            onOpenSettings: () => setScenario("settings"),
          }}
          desktopChrome
          forceMobile={phoneViewport}
          onRefresh={() => setScenario(active)}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          banner={
            active === "offline" || active === "auth" || active === "error" ? (
              <ConnectionBanner
                state={connectionState}
                lastReadAt={active === "offline" ? "Dec 22, 2026, 4:34 PM" : undefined}
                serverLabel="local.example:4400"
                onReconnect={() => setScenario("populated")}
                onOpenSettings={() => setScenario("settings")}
              />
            ) : undefined
          }
          inspector={
            <InspectorDrawer title="Details" subtitle="Selected item" open={inspectorOpen} onClose={() => setInspectorOpen(false)}>
              <p style={{ margin: 0, color: "var(--color-muted)", fontSize: 13 }}>Nothing selected.</p>
            </InspectorDrawer>
          }
          inspectorOpen={inspectorOpen}
          onCloseInspector={() => setInspectorOpen(false)}
        >
          {main}
        </AppShell>
        )}
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={commands} />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        actionId="preview-delete-server"
        title="Delete this server?"
        description="This removes the server and its stored key from this machine."
        confirmLabel="Delete server"
        confirmText="delete"
        tone="danger"
        onConfirm={() => setConfirmOpen(false)}
      />

      {hideToolbar ? null : (
        <div className="ck-preview__bar" role="toolbar" aria-label="Preview controls">
          <label className="ck-preview__field">
            <span>Scenario</span>
            <select value={active} onChange={(e) => setScenario(e.target.value as PreviewScenario)} aria-label="Scenario">
              {PREVIEW_SCENARIOS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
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

/** Read the current viewport width helper for hosts that want their own bar. */
export function previewWidthFor(viewport: PreviewViewport): number | null {
  return PREVIEW_VIEWPORTS.find((v) => v.id === viewport)?.width ?? null;
}

export type { ShellNavGroup };
