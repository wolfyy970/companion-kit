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

One frame for every app. An app hands over facts and the kit decides how they look, so there is no slot in it for an app's own layout. `packages/ui/src/shell/types.ts` has every fact. `MOVING.md` says what each app has to change.

- Sidebar: `220px`, or `56px` collapsed (`Cmd+\`), and `92px` in a Mac window, where the three window buttons lie on it. At the top always the app's name, and under it what is open, if there can be more than one. Then three to five places in one flat list. The foot stays in view, with the connection and Settings, once.
- A number beside a place is something that waits for the owner, and says what to do: "3 to review". Totals stand on the page. If those things have a place of their own, the number is a link of its own after the row's. Collapsed, it belongs to the row, and `Cmd+K` still leads there.
- Number keys (`Cmd+1` to `9`, in the order of the places) are shown in the search and not in the sidebar.
- Connection: a dot and the server's name while it is live. Otherwise the state in words, with a glyph of its own shape. "Read only" stands under it. Collapsed or narrow, where the foot has no room for words, they stand above the page.
- A bar across the top only when something is wrong and there is something to do about it, or another server is offered. While the app tries again by itself, only the foot says so.
- Offline, the page and the numbers stay. The bar and the foot say how old they are, and the app goes on trying. Where nothing has been read yet, the page is one plain sentence that says so, and there are no numbers.
- A refused access key hides what was read. The shell does it by itself: the page, the numbers, what is open, the search beyond the places, requests for access, the inspector, and in Settings all but the server, signing out, light or dark and the desktop. The page says why.
- Times are for people: "just now", "2 min ago", "09:41", with the exact one on hover. `When` in `packages/ui/src/time.tsx` writes all of them.
- Settings: server, the app's own section if it has one, keys, agent, appearance, desktop. The rows for the server, signing out and light or dark are the kit's.
- Mac window: a `40px` lane at the top moves it. The strip with Search and Refresh lies in the same `40px`. The shell fills the window by itself.
- The Mac's three buttons lie over the page from `19` to `73px` across and `19` to `33px` down: AppKit starts at 9, and `trafficLightOffset: { x: 10, y: 10 }` is added to that. Whatever reaches the window's top left corner starts below the lane: the sidebar, the top bar, the drawer, and the inspector in a narrow window. The preview draws the buttons there.
- A Mac window runs without Electrobun's sandbox, or the lane doesn't move it. So no script but the app's own may run in it: `sandbox` in `packages/desktop/src/host/window.ts` says what that means for HTML from elsewhere.
- Under a bar or a request the page starts as far down as it does under the empty strip.
- On a website the shell is as large as its place on the page. At `680px` of its own width, not the window's, the sidebar becomes a top bar with a drawer. While the page scrolls, the sidebar stays in view.
- Inspector: the details of one picked thing, `380px` on the right, or the whole window where that is narrow. `Esc` closes it. The app gives its title and what is in it, and the shell draws the rest.
- Text in badges and key boxes is centered on its capitals (`text-box`), because fonts differ in the room they leave around a line.

## Opening an app

- `FirstScreen` draws it and `createConnection` decides it. An app passes its name, its mark and the state, never layout or words of its own.
- One card of `480px` that hangs from the top, so that what is found later moves nothing above it. Servers keep their place in the list. What would move something under the pointer or the focus waits, and says so.
- A row is one address, with the name that address gave. It shows where a key would go: the host, the port when it isn't the usual one, and `https://` when it is.
- The secret is always called "access key". Each thing that can go wrong has its own words, in `packages/ui/src/open/words.ts`, beside the server or the field it is about.
- What was last known stays, under a strip that says how old it is, while its server is away. It goes when its key is refused, which one failed request does not decide.
