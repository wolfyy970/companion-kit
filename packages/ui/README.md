# @companion/ui

Calm dark graphite, one cobalt accent, surgical status indicators. Transport
agnostic React 19 components for Companion Kit apps: zero `electrobun`
imports, zero `fetch(` calls, zero Affect UI Pro components, zero
`lucide-react`. Icons are `@hugeicons/core-free-icons` at 1.5px stroke.

## Exports

- `@companion/ui` - tokens controller, primitives, AppShell, SettingsShell, ConfirmDialog, InlineConfirm, status screens, FirstScreen for opening an app (its state comes from `createConnection` in `@companion/desktop/connection`) and `shellConnection` for the same state in AppShell, `PermissionCard` and `SettingsGuide` for a permission of macOS (from `@companion/desktop/permissions`), `When` for times, CopyBox, and Agents, the page of that name in Settings, for `contract/access.md`.
- `@companion/ui/tokens.css` - `--ck-*` backing vars (dark `:root`, light under `[data-theme="light"]` and `prefers-color-scheme`) mapped to public `--color-*`, `--font-*`, `--radius-*`, `--space-*`, `--rail-width`, `--inspector-width`, `--titlebar-height`, `--shadow-modal`.
- `@companion/ui/tokens-tailwind.css` - Tailwind v4 `@theme inline` adapter mapped straight to `--ck-*` (no self-referential `var(--color-*)`). It declares only `--color-*`, `--font-*`, `--radius-*` and `--shadow-modal`; it deliberately declares no `--spacing-*` key, because Tailwind v4 shares that namespace with `max-w-xs/sm/md/lg/xl` and a `--spacing-md` key would shrink `.max-w-md` from `28rem` to `var(--ck-space-md)` (`12px`). Use Tailwind's numeric scale (`p-4`, `gap-2`) in markup, and `--space-*` / `--ck-space-*` from `tokens.css` in hand-written CSS.
- `@companion/ui/styles.css` - every style in one import.
- `@companion/ui/conversation` and `@companion/ui/conversation.css` - TopicBoard, TopicList, TopicPage, ConversationBoard, ConversationAdapter.
- `@companion/ui/preview` - deterministic PreviewHarness: `?state=` for the situation, from the first launch on, `?app=mail`, `map`, `queue` or `watch` for one of four example apps, `?theme=` and `?viewport=`.

## Peer dependencies

`react` and `react-dom` (>=19) are peers, as are the host-provided
`@ui-sdk/core`, `@ui-sdk/react`, `@hugeicons/core-free-icons` and
`@hugeicons/react`. They are also listed in `devDependencies` so the workspace
builds and tests locally; the published package never bundles its own copy, so
a host app pins one version of each.

## Quick start

```tsx
import "@companion/ui/styles.css";
import { AppShell, SettingsShell, type ShellConnection } from "@companion/ui";
import { MapsIcon, AlertCircleIcon } from "@hugeicons/core-free-icons";

const connection: ShellConnection = { state: "live", serverLabel: "basil.lan", readOnly: true, lastReadAt };

<AppShell
  brand={{ name: "Example", mark: <Mark />, open: "Harbour Books" }}
  places={[
    { id: "map", label: "Map", icon: MapsIcon },
    { id: "loose", label: "Loose ends", icon: AlertCircleIcon, waiting: { count: 8, todo: "look at" } },
  ]}
  activeId={view}
  onSelect={setView}
  connection={connection}
  commands={commands}
  onRefresh={refresh}
  desktopChrome
>
  {view === "settings" ? <SettingsShell connection={connection} account={{ onSignOut }} {...colorScheme} /> : <Page />}
</AppShell>;
```

The shell draws the sidebar, Settings in it, the search (Cmd+K), the number keys and what
is wrong with the connection from these facts. There is no slot for an app's own layout:
if a fact is missing, it is added here, for every app. `view` is one of the places or
`"settings"`. A second Settings among the places does not compile, also where the app's own type
for `view` has it, unless that type is any string.

The details of one picked thing are facts as well: `inspector={{ title, subtitle, actions, content, onClose }}`,
and nothing while none is picked. The shell draws the pane beside the page and closes it on Esc.

When the server doesn't answer (`offline`), go on trying and leave the page and the numbers as
they were last read: the shell says how old they are, from `lastReadAt`. When it refuses the
access key (`unauthorized`), the shell hides them by itself. Settings stays open.

With `desktopChrome` the shell fills the window. Without it, it is as large as its parent:
give that a height where the shell is the whole page.

Tailwind v4 consumers:

```css
@import "tailwindcss";
@import "@companion/ui/tokens.css";
@import "@companion/ui/tokens-tailwind.css";
```

## Scripts

- `bun run build` - compiled ESM `.js` + `.d.ts` + `.css` under `dist/`.
- `bun run typecheck`
- `bun test` - includes a real Tailwind v4 compile test proving zero cycle and that `max-w-md` keeps Tailwind's container width.
