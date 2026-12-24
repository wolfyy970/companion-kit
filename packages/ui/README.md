# @companion/ui

Calm dark graphite, one cobalt accent, surgical status indicators. Transport
agnostic React 19 components for Companion Kit apps: zero `electrobun`
imports, zero `fetch(` calls, zero Affect UI Pro components, zero
`lucide-react`. Icons are `@hugeicons/core-free-icons` at 1.5px stroke.

## Exports

- `@companion/ui` - tokens controller, primitives, AppShell, SettingsShell, CommandPalette, ConfirmDialog, InlineConfirm, status screens, FirstScreen for opening an app (its state comes from `createConnection` in `@companion/desktop/connection`), and AccessRequests, ProjectKeys and ConnectAgent for `contract/access.md`.
- `@companion/ui/tokens.css` - `--ck-*` backing vars (dark `:root`, light under `[data-theme="light"]` and `prefers-color-scheme`) mapped to public `--color-*`, `--font-*`, `--radius-*`, `--space-*`, `--rail-width`, `--inspector-width`, `--titlebar-height`, `--shadow-modal`.
- `@companion/ui/tokens-tailwind.css` - Tailwind v4 `@theme inline` adapter mapped straight to `--ck-*` (no self-referential `var(--color-*)`). It declares only `--color-*`, `--font-*`, `--radius-*` and `--shadow-modal`; it deliberately declares no `--spacing-*` key, because Tailwind v4 shares that namespace with `max-w-xs/sm/md/lg/xl` and a `--spacing-md` key would shrink `.max-w-md` from `28rem` to `var(--ck-space-md)` (`12px`). Use Tailwind's numeric scale (`p-4`, `gap-2`) in markup, and `--space-*` / `--ck-space-*` from `tokens.css` in hand-written CSS.
- `@companion/ui/styles.css` - every style in one import.
- `@companion/ui/conversation` and `@companion/ui/conversation.css` - TopicBoard, TopicList, TopicPage, ConversationBoard, ConversationAdapter.
- `@companion/ui/preview` - deterministic `?state=` PreviewHarness.

## Peer dependencies

`react` and `react-dom` (>=19) are peers, as are the host-provided
`@ui-sdk/core`, `@ui-sdk/react`, `@hugeicons/core-free-icons` and
`@hugeicons/react`. They are also listed in `devDependencies` so the workspace
builds and tests locally; the published package never bundles its own copy, so
a host app pins one version of each.

## Quick start

```tsx
import "@companion/ui/styles.css";
import { AppShell, CommandPalette, createCompanionColorScheme } from "@companion/ui";

const scheme = createCompanionColorScheme({ syncDarkClass: false });
scheme.setPreference("system");
```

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
