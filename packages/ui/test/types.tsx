/**
 * What must not compile. It isn't run: `bun run typecheck` reads it, and fails where a line
 * under `@ts-expect-error` would be allowed.
 */
import { AppShell, type ShellPlace } from "../src/index.js";
import type { IconSvgElement } from "../src/primitives/Icon.js";

declare const icon: IconSvgElement;
const rest = { brand: { name: "Kit", mark: null }, connection: { state: "live" }, children: null } as const;

/** As in three of the four apps: Settings is one of the app's own views. */
type ViewWithSettings = "queue" | "fleet" | "settings";
declare const view: ViewWithSettings;
declare const show: (view: ViewWithSettings) => void;

/** And as in an app where it isn't. */
type View = "queue" | "fleet";
declare const place: View | "settings" | null;
declare const go: (view: View | "settings") => void;

export const places = [
  <AppShell {...rest} activeId={view} onSelect={show} places={[{ id: "queue", label: "Queue", icon }]} />,
  // @ts-expect-error The shell adds Settings, also where the app's own type has it.
  <AppShell {...rest} activeId={view} onSelect={show} places={[{ id: "settings", label: "Settings", icon }]} />,
  // @ts-expect-error The same with the type written out.
  <AppShell<ViewWithSettings> {...rest} activeId={view} onSelect={show} places={[{ id: "settings", label: "Settings", icon }]} />,

  <AppShell {...rest} activeId={place} onSelect={go} places={[{ id: "queue", label: "Queue", icon }]} />,
  // @ts-expect-error The same where it doesn't.
  <AppShell {...rest} activeId={place} onSelect={go} places={[{ id: "settings", label: "Settings", icon }]} />,
  // @ts-expect-error A place that is none of the app's.
  <AppShell {...rest} activeId={place} onSelect={go} places={[{ id: "quue", label: "Queue", icon }]} />,
];

// @ts-expect-error A list of them made apart from the shell.
export const apart: ShellPlace<ViewWithSettings>[] = [{ id: "settings", label: "Settings", icon }];
