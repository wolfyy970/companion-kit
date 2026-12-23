# @companion/ui

Calm dark graphite, one cobalt accent, surgical status indicators. Transport
agnostic React 19 components for Companion Kit apps: zero `electrobun`
imports, zero `fetch(` calls, zero Affect UI Pro components, zero
`lucide-react`. Icons are `@hugeicons/core-free-icons` at 1.5px stroke.

## Exports

- `@companion/ui` - tokens controller, primitives, AppShell, SettingsShell, CommandPalette, ConfirmDialog, InlineConfirm, status screens.
- `@companion/ui/tokens.css` - `--ck-*` backing vars (dark `:root`, light under `[data-theme="light"]` and `prefers-color-scheme`) mapped to public `--color-*`, `--font-*`, `--radius-*`, `--space-*`, `--rail-width`, `--inspector-width`, `--titlebar-height`, `--shadow-modal`.
- `@companion/ui/tokens-tailwind.css` - Tailwind v4 `@theme inline` adapter mapped straight to `--ck-*` (no self-referential `var(--color-*)`).
- `@companion/ui/styles.css` - tokens + shell + conversation styles in one import.
- `@companion/ui/conversation` and `@companion/ui/conversation.css` - TopicBoard, TopicList, TopicPage, ConversationBoard, ConversationAdapter.
- `@companion/ui/preview` - deterministic `?state=` PreviewHarness.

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
- `bun test` - includes a real Tailwind v4 compile test proving zero cycle.
