import { useContext, useState, type ReactNode } from "react";
import { ComputerDesk01Icon, Key01Icon, Plug01Icon, ServerStack01Icon, Sun03Icon } from "@hugeicons/core-free-icons";
import { NarrowContext } from "./narrow.js";
import { STATE_WORDS, type ShellConnection } from "./types.js";
import type { ColorSchemePreference } from "../tokens/color-scheme.js";
import { ConfirmDialog } from "../confirm/ConfirmDialog.js";
import { Icon, type IconSvgElement } from "../primitives/Icon.js";
import { SegmentedControl, Tabs } from "../primitives/Controls.js";
import { Button } from "../primitives/Button.js";
import { When } from "../time.js";

/** "own" is the one section an app may add. */
export type SettingsSectionId = "server" | "own" | "keys" | "agent" | "appearance" | "desktop";

export interface SettingsShellProps {
  /** Which section is open. Controlled, or pass defaultSection for uncontrolled. */
  section?: SettingsSectionId;
  onSectionChange?: (section: SettingsSectionId) => void;
  defaultSection?: SettingsSectionId;
  /** The same object `AppShell` gets. */
  connection: ShellConnection;
  /** Go and choose another server. Without it the app has only this one. */
  onChangeServer?: () => void;
  /** Who is signed in, if there is a name for them, and how to stop. Null where there is nothing to sign out of. */
  account: { name?: string; onSignOut: () => void } | null;
  colorScheme: ColorSchemePreference;
  onColorSchemeChange: (preference: ColorSchemePreference) => void;
  /** What the app adds to each section. One without anything in it is not listed. */
  panes?: Partial<Record<Exclude<SettingsSectionId, "own" | "appearance">, ReactNode>>;
  /** A section of the app's own, such as how it sends email. It stands second, and looks like the rest. */
  ownSection?: { label: string; icon: IconSvgElement; pane: ReactNode };
}

const COLOR_OPTIONS: ReadonlyArray<{ value: ColorSchemePreference; label: string }> = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

/** Where it is connected, and signing out: the same rows in every app. */
function ServerRows({ connection, onChangeServer, account }: Pick<SettingsShellProps, "connection" | "onChangeServer" | "account">) {
  const { state, serverLabel, address, lastReadAt, latencyMs, readOnly, unencrypted } = connection;
  const [leaving, setLeaving] = useState(false);
  return (
    <>
      <SettingsRow
        title={serverLabel ?? "Connection"}
        description={
          <>
            {STATE_WORDS[state]}.{" "}
            {lastReadAt ? (
              <>
                Last read <When iso={lastReadAt} />.{" "}
              </>
            ) : null}
            {latencyMs !== undefined ? `Answers in ${Math.round(latencyMs)} ms. ` : null}
            {readOnly ? "Read only: nothing can be changed from here. " : null}
            {unencrypted ? "Not encrypted: others on this network could read along." : null}
            {address ? <span className="ck-mono ck-settings__address">{address}</span> : null}
          </>
        }
      >
        {onChangeServer ? (
          <Button size="sm" onClick={onChangeServer}>
            Change server
          </Button>
        ) : null}
      </SettingsRow>
      {account ? (
        <SettingsRow title={account.name ?? "Signed in"} description="Signed in on this device.">
          <Button size="sm" onClick={() => setLeaving(true)}>
            Sign out
          </Button>
          <ConfirmDialog
            open={leaving}
            onOpenChange={setLeaving}
            actionId="settings-sign-out"
            title="Sign out?"
            description="You have to sign in again to use it on this device."
            confirmLabel="Sign out"
            onConfirm={() => {
              setLeaving(false);
              account.onSignOut();
            }}
          />
        </SettingsRow>
      ) : null}
    </>
  );
}

/**
 * Settings, the same in every app: the sections, their order, and the rows for the server,
 * signing out and light or dark. An app adds what belongs to a section, and at most one
 * section of its own. When the access key is refused, only what is about this computer
 * stays of that.
 */
export function SettingsShell({ section, onSectionChange, defaultSection = "server", connection, onChangeServer, account, colorScheme, onColorSchemeChange, panes: given = {}, ownSection: givenSection }: SettingsShellProps) {
  const [inner, setInner] = useState<SettingsSectionId>(defaultSection);
  const narrow = useContext(NarrowContext);
  const refused = connection.state === "unauthorized";
  const panes: typeof given = refused ? { desktop: given.desktop } : given;
  const ownSection = refused ? undefined : givenSection;

  const all: Array<{ id: SettingsSectionId; label: string; icon: IconSvgElement; pane: ReactNode }> = [
    {
      id: "server",
      label: "Server & Connection",
      icon: ServerStack01Icon,
      pane: (
        <>
          <ServerRows connection={connection} onChangeServer={onChangeServer} account={account} />
          {panes.server}
        </>
      ),
    },
    ...(ownSection ? [{ id: "own" as const, ...ownSection }] : []),
    { id: "keys", label: "Access & Keys", icon: Key01Icon, pane: panes.keys },
    { id: "agent", label: "Connect an AI Agent", icon: Plug01Icon, pane: panes.agent },
    {
      id: "appearance",
      label: "Appearance",
      icon: Sun03Icon,
      pane: (
        <SettingsRow title="Color scheme" description="System follows your computer.">
          <SegmentedControl label="Color scheme" value={colorScheme} options={COLOR_OPTIONS} onChange={onColorSchemeChange} />
        </SettingsRow>
      ),
    },
    { id: "desktop", label: "Desktop & Alerts", icon: ComputerDesk01Icon, pane: panes.desktop },
  ];
  const sections = all.filter((s) => s.pane);
  const open = sections.find((s) => s.id === (section ?? inner)) ?? sections[0]!;

  return (
    <div className="ck-settings" data-section={open.id}>
      <h1 className="ck-settings__title">Settings</h1>
      <div className="ck-settings__layout">
        <Tabs
          label="Settings sections"
          className="ck-settings__tabs"
          orientation={narrow ? "horizontal" : "vertical"}
          value={open.id}
          onChange={(next) => {
            setInner(next);
            onSectionChange?.(next);
          }}
          tabs={sections.map((s) => ({ value: s.id, label: s.label, icon: <Icon icon={s.icon} /> }))}
        />
        <section className="ck-settings__pane" aria-label={open.label}>
          <h2 className="ck-settings__pane-title">{open.label}</h2>
          {open.pane}
        </section>
      </div>
    </div>
  );
}

/** One row of a section, for what an app adds. */
export function SettingsRow({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ck-settings__field">
      <div className="ck-settings__field-text">
        <h3 className="ck-settings__field-title">{title}</h3>
        {description ? <p className="ck-settings__field-desc">{description}</p> : null}
      </div>
      {children ? <div className="ck-settings__field-control">{children}</div> : null}
    </div>
  );
}
