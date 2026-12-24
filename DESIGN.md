---
version: alpha
name: Companion Kit
description: Calm Dark Graphite Monochrome design system with one Signal Cobalt accent and surgical operational indicators.
colors:
  canvas: "#0F1115"
  rail: "#13161B"
  surface: "#171B21"
  well: "#1C2128"
  hairline: "#252A32"
  ink: "#E6E8EB"
  muted: "#8E95A2"
  faint: "#858C99"
  on-ink: "#0F1115"
  accent: "#3B82F6"
  accent-fill: "#2563EB"
  accent-press: "#1D4ED8"
  accent-wash: "#111C2E"
  on-accent: "#FFFFFF"
  status-danger: "#F87171"
  status-warn: "#FBBF24"
  status-ok: "#4ADE80"
typography:
  title:
    fontFamily: -apple-system, BlinkMacSystemFont, "Inter", sans-serif
    fontSize: 0.9375rem
    fontWeight: 600
    lineHeight: 1.35
  nav:
    fontFamily: -apple-system, BlinkMacSystemFont, "Inter", sans-serif
    fontSize: 0.875rem
    fontWeight: 500
    lineHeight: 1.4
  label:
    fontFamily: -apple-system, BlinkMacSystemFont, "Inter", sans-serif
    fontSize: 0.6875rem
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: 0.06em
  mono:
    fontFamily: ui-monospace, "SF Mono", Menlo, monospace
    fontSize: 0.8125rem
    fontWeight: 400
    lineHeight: 1.45
  metric:
    fontFamily: ui-monospace, "SF Mono", Menlo, monospace
    fontSize: 1.375rem
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: -0.02em
rounded:
  none: 0px
  sm: 4px
  md: 6px
  lg: 8px
  xl: 12px
  full: 9999px
spacing:
  none: 0px
  xxs: 2px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  xxl: 32px
---

## Overview

Companion Kit defines a Calm Dark Graphite Monochrome system with a single Signal Cobalt accent and a derived Light theme under `[data-theme="light"]`. Hierarchy is carried by tonal layers, typography weight, and 1.5px stroke monochrome icons (`@hugeicons/core-free-icons`), never by loud background fills or decorative drop shadows.

## Token Contract

- Internal theme-switched variables use `--ck-*` under `:root` (dark default) and `:root[data-theme="light"]`.
- Public semantic tokens map `--color-*` to `--ck-*` (e.g. `--color-canvas: var(--ck-canvas)`).
- Tailwind v4 consumers import `@companion/ui/tokens-tailwind.css`, which maps `@theme inline` directly to `--ck-*` so no circular CSS variable reference occurs. The adapter declares only `--color-*`, `--font-*`, `--radius-*` and `--shadow-modal`: no `--spacing-<tshirt>` keys, because Tailwind v4 shares the `--spacing-*` namespace with `max-w-xs/sm/md/lg/xl` and a `--spacing-md` key turns `.max-w-md` into `max-width: var(--ck-space-md)` (12px) instead of the 28rem container width. Use Tailwind's numeric spacing (`p-4`, `gap-2`) in markup and `--space-*` / `--ck-space-*` from `tokens.css` in hand-written CSS.
- Operational status tokens (`--color-status-danger`, `--color-status-warn`, `--color-status-ok`) are strictly surgical: allowed only on 6-8px status dots, status glyphs, and inline error text, never as card, button, or pill background fills.
- Only modal surfaces (dialogs, command palette, popovers) cast `--shadow-modal`.

## Layout & Chrome

- Left rail: `220px` fixed collapsible rail (`Cmd+\`), scrollable vertically so the bottom `Settings` row never clips.
- Desktop titlebar: `40px` hidden-inset drag strip (`trafficLightOffset: { x: 10, y: 10 }`).
- Mobile breakpoint (`<= 680px`): top bar with slide-over navigation drawer.
- Right inspector drawer: `380px` collapsible detail pane (`Esc` to close).

## Opening an app

- `FirstScreen` draws it and `createConnection` decides it. An app passes its name, its mark and the state, never layout or words of its own.
- One card of `480px` that hangs from the top, so that what is found later moves nothing above it. Servers keep their place in the list. What would move something under the pointer or the focus waits, and says so.
- A row is one address, with the name that address gave. It shows where a key would go: the host, the port when it isn't the usual one, and `https://` when it is.
- The secret is always called "access key". Each thing that can go wrong has its own words, in `packages/ui/src/open/words.ts`, beside the server or the field it is about.
- What was last known stays, under a strip that says how old it is, while its server is away. It goes when its key is refused, which one failed request does not decide.
