import { useState, type ReactNode } from "react";
import {
  CircleArrowReload01Icon,
  ComputerDesk01Icon,
  Key01Icon,
  Plug01Icon,
  Search01Icon,
  ServerStack01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import type { ColorSchemePreference } from "../tokens/color-scheme.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { SegmentedControl, Tabs } from "../primitives/Controls.js";
import { Badge } from "../primitives/StatusBits.js";
import { Button } from "../primitives/Button.js";

export type SettingsSectionId = "server" | "keys" | "agent" | "appearance" | "desktop";

export interface SettingsSection {
  id: SettingsSectionId;
  label: string;
  /** Short line in the section list and the section header. */
  summary: string;
  icon?: IconSvgElement;
}

/** The five sections, in the family order. */
export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSection> = [
  { id: "server", label: "Server & Connection", summary: "Where this app reads from", icon: ServerStack01Icon },
  { id: "keys", label: "Access & Keys", summary: "Scoped keys and rotation", icon: Key01Icon },
  { id: "agent", label: "Connect an AI Agent", summary: "MCP today, Hooks and ACP next", icon: Plug01Icon },
  { id: "appearance", label: "Appearance", summary: "System, dark or light", icon: Settings01Icon },
  { id: "desktop", label: "Desktop & Alerts", summary: "Tray, login, notifications", icon: ComputerDesk01Icon },
];

export type SettingsPaneProps = Partial<Record<SettingsSectionId, ReactNode>>;

export interface SettingsShellProps {
  /** Which section is open. Controlled, or pass defaultSection for uncontrolled. */
  section?: SettingsSectionId;
  onSectionChange?: (section: SettingsSectionId) => void;
  defaultSection?: SettingsSectionId;
  /** Hide the desktop-only section (default true, since most hosts are desktop). */
  showDesktop?: boolean;
  /** Per-section content, rendered instead of the built-in placeholder summary. */
  panes?: SettingsPaneProps;
  /** The current color scheme preference, used by the built-in Appearance pane. */
  colorScheme?: ColorSchemePreference;
  onColorSchemeChange?: (preference: ColorSchemePreference) => void;
  className?: string;
  /** Optional header slot, e.g. a close button. */
  headerActions?: ReactNode;
  /** Optional quick-action slot rendered above the section list. */
  railActions?: ReactNode;
  /** Optional extra content rendered at the bottom of the section list. */
  footerExtra?: ReactNode;
}

const COLOR_OPTIONS: ReadonlyArray<{ value: ColorSchemePreference; label: string }> = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

/**
 * The five-section Settings information architecture shared by every
 * Companion Kit app. Content for each section is supplied by the host through
 * `panes`; the shell owns the order, the list, and the built-in Appearance
 * control (so every app gets the same System | Dark | Light row).
 */
export function SettingsShell({
  section,
  onSectionChange,
  defaultSection = "server",
  showDesktop = true,
  panes,
  colorScheme = "system",
  onColorSchemeChange,
  className,
  headerActions,
  railActions,
  footerExtra,
}: SettingsShellProps) {
  const [inner, setInner] = useState<SettingsSectionId>(defaultSection);
  const active = section ?? inner;
  const sections = SETTINGS_SECTIONS.filter((s) => showDesktop || s.id !== "desktop");

  const setSection = (next: SettingsSectionId) => {
    if (section === undefined) setInner(next);
    onSectionChange?.(next);
  };

  const activeSection = sections.find((s) => s.id === active) ?? sections[0]!;
  let body = panes?.[activeSection.id];
  if (body === undefined && activeSection.id === "appearance") {
    body = (
      <div className="ck-settings__field">
        <div>
          <h3 className="ck-settings__field-title">Color scheme</h3>
          <p className="ck-settings__field-desc">System follows your operating system. Dark is the default.</p>
        </div>
        <SegmentedControl
          label="Color scheme"
          value={colorScheme}
          options={COLOR_OPTIONS}
          onChange={(next) => onColorSchemeChange?.(next)}
        />
      </div>
    );
  }
  if (body === undefined) {
    body = (
      <div className="ck-settings__empty">
        <Icon icon={activeSection.icon ?? Settings01Icon} size={20} />
        <div>
          <h3 className="ck-settings__field-title">{activeSection.label}</h3>
          <p className="ck-settings__field-desc">{activeSection.summary}. This app has not wired a pane for this section yet.</p>
        </div>
      </div>
    );
  }

  return (
    <div className={["ck-settings", className].filter(Boolean).join(" ")} data-section={activeSection.id}>
      <header className="ck-settings__head">
        <div>
          <h1 className="ck-settings__title">Settings</h1>
          <p className="ck-settings__subtitle">{activeSection.summary}</p>
        </div>
        {headerActions}
      </header>
      <div className="ck-settings__layout">
        {railActions || footerExtra ? (
          <div className="ck-settings__side">
            {railActions ? <div className="ck-settings__rail-actions">{railActions}</div> : null}
            <Tabs
              label="Settings sections"
              className="ck-settings__tabs"
              value={activeSection.id}
              onChange={setSection}
              tabs={sections.map((s) => ({ value: s.id, label: s.label, icon: <Icon icon={s.icon ?? Settings01Icon} size={16} /> }))}
            />
            {footerExtra ? <div className="ck-settings__footer-extra">{footerExtra}</div> : null}
          </div>
        ) : (
          <Tabs
            label="Settings sections"
            className="ck-settings__tabs"
            value={activeSection.id}
            onChange={setSection}
            tabs={sections.map((s) => ({ value: s.id, label: s.label, icon: <Icon icon={s.icon ?? Settings01Icon} size={16} /> }))}
          />
        )}
        <section className="ck-settings__pane" aria-label={activeSection.label} data-section={activeSection.id}>
          <div className="ck-settings__pane-head">
            <h2 className="ck-settings__pane-title">{activeSection.label}</h2>
            {activeSection.id === "desktop" ? <Badge tone="neutral">Desktop shell only</Badge> : null}
          </div>
          {body}
        </section>
      </div>
    </div>
  );
}

/** A small labelled row, for host-owned panes to reuse. */
export function SettingsRow({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <div className="ck-settings__field">
      <div>
        <h3 className="ck-settings__field-title">{title}</h3>
        {description ? <p className="ck-settings__field-desc">{description}</p> : null}
      </div>
      {children ? <div className="ck-settings__field-control">{children}</div> : null}
    </div>
  );
}

/**
 * A clean seam for the Agent section: tabs for Streamable HTTP MCP (today)
 * with Hooks and ACP slots that hosts can fill without a layout change.
 */
export type AgentTransportTab = "mcp" | "hooks" | "acp";

export function AgentTransportTabs({
  agentTabs = ["mcp", "hooks", "acp"] as AgentTransportTab[],
  value,
  onChange,
  panes,
}: {
  agentTabs?: AgentTransportTab[];
  value: AgentTransportTab;
  onChange: (next: AgentTransportTab) => void;
  panes: Partial<Record<AgentTransportTab, ReactNode>>;
}) {
  const LABELS: Record<AgentTransportTab, string> = { mcp: "MCP", hooks: "Hooks", acp: "ACP" };
  const active = agentTabs.includes(value) ? value : agentTabs[0];
  return (
    <div className="ck-agent-tabs">
      <Tabs
        label="Agent transport"
        value={active ?? "mcp"}
        onChange={(next) => onChange(next)}
        tabs={agentTabs.map((t) => ({ value: t, label: LABELS[t] }))}
      />
      <div className="ck-agent-tabs__pane">{active ? panes[active] : null}</div>
    </div>
  );
}

/** The shared server latency / last read row. */
export function ServerLatencyRow({ latencyMs, lastReadAt, onRefresh }: { latencyMs?: number; lastReadAt?: string; onRefresh?: () => void }) {
  const hasLatency = typeof latencyMs === "number" && Number.isFinite(latencyMs);
  return (
    <div className="ck-latency">
      <span className="ck-latency__value ck-num">{hasLatency ? `${Math.round(latencyMs)} ms` : "No reading yet"}</span>
      <span className="ck-latency__label">
        Latency{lastReadAt ? <> &middot; last read <span className="ck-mono">{lastReadAt}</span></> : <> &middot; no read yet</>}
      </span>
      {onRefresh ? (
        <Button size="sm" variant="quiet" icon={CircleArrowReload01Icon} onClick={onRefresh}>
          Measure
        </Button>
      ) : null}
    </div>
  );
}

export function LocalLanNotice() {
  return (
    <p className="ck-lan-notice" role="note">
      <Icon icon={Search01Icon} size={14} />
      Local LAN (unencrypted)
    </p>
  );
}
