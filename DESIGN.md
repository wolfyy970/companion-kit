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

One shell for every app, from the first launch on. An app hands over facts and the kit decides how they look, so there is no slot in it for an app's own layout. `packages/ui/src/shell/types.ts` has every fact, and in a Mac app `shellConnection` makes the ones about the server. `MOVING.md` says what each app has to change.

- Sidebar: `220px`, or `56px` collapsed (`Cmd+\`), and `92px` in a Mac window, where the three window buttons lie on it. At the top always the app's name, and under it what is open, if there can be more than one. Directly under that the state of the server (`ServerState`) with Refresh at its end, then Search (`SearchButton`, in the clothes of `Input`), with its shortcut in it: `⌘K` on a Mac, `Ctrl+K` elsewhere. Then three to five places in one flat list. Settings stands at the bottom, once, and stays in view.
- The App Switcher stands below the brand, before the connection status. Its bordered button shows the current icon, name, optional badge and a pair of arrows. A collapsed sidebar keeps the icon; the narrow top bar keeps the name and arrows. The drawer uses the full button. `projectSwitcher` lists projects before other saved servers. The active row has an accent tick; only saved connections offer rename and remove. A plus marks the primary add action, with any extra actions below it. The same choices (except the open row) are in `Cmd+K` under Switch. Arrow keys move focus without switching; Escape or a press outside closes the menu. A refused access key takes the switcher away with the rest of what was read.
- A number beside a place is something that waits for the owner, and says what to do: "3 to review". Totals stand on the page. If those things have a place of their own, the number is a link of its own after the row's. Collapsed, it belongs to the row, and `Cmd+K` still leads there.
- Number keys (`Cmd+1` to `9`, in the order of the places) are shown in the search and not in the sidebar.
- The state in one line: a dot and "Live, read just now". Otherwise the state in words, with a glyph of its own shape: "Offline, read 8 min ago", "Live, read only". Which server it is stands on the bar when something is wrong, on hover, and in Settings. Collapsed, and in the top bar of a narrow window, the dot, Refresh and Search are icons, and the words are on hover.
- A bar across the top only when something is wrong and there is something to do about it: "Try again", and "Choose another" where there can be another. It is the only place that says so. While all is well there is none, and while the app tries again by itself only the line in the sidebar says so.
- Another server is never shown in place of the one that is open, and never offered. It is chosen on the first screen.
- Offline, the page and the numbers stay. The bar and the line in the sidebar say how old they are, and the app goes on trying. Where nothing has been read yet, the page is one plain sentence that says so, and there are no numbers.
- A refused access key hides what was read. In a Mac app the first screen is there in place of the whole app. In a browser the shell does it by itself: the page, the numbers, what is open, the search beyond the places, the inspector, and in Settings all but the server, signing out, light or dark and the desktop. The page says why.
- Times are for people: "just now", "2 min ago", "9:41 AM", with the exact one on hover. `When` in `packages/ui/src/time.tsx` writes all of them.
- Settings: server, the app's own section if it has one, agents (their keys and how to connect one), appearance, desktop. The rows for the server, signing out and light or dark are the kit's.
- Mac window: a `40px` lane at the top moves it. The strip with the button that collapses the sidebar lies in the same `40px`. The shell fills the window by itself.
- The Mac's three buttons lie over the page from `19` to `73px` across and `13` to `27px` down, level with that button: AppKit starts at 9, and `trafficLightOffset: { x: 10, y: 4 }` is added to that. An app doesn't set its own. Whatever reaches the window's top left corner starts below the lane: the sidebar, the top bar, the drawer, and the inspector in a narrow window. The preview draws the buttons there.
- A Mac window runs without Electrobun's sandbox, or the lane doesn't move it. So no script but the app's own may run in it: `sandbox` in `packages/desktop/src/host/window.ts` says what that means for HTML from elsewhere.
- Under a bar the page starts as far down as it does under the empty strip.
- On a website the shell is as large as its place on the page. At `680px` of its own width, not the window's, the sidebar becomes a top bar with a drawer. While the page scrolls, the sidebar stays in view.
- Inspector: the details of one picked thing, `380px` on the right, or the whole window where that is narrow. `Esc` closes it. The app gives its title and what is in it, and the shell draws the rest.
- Text in badges and key boxes is centered on its capitals (`text-box`), because fonts differ in the room they leave around a line.

## Opening an app

- `FirstScreen` draws it and `createConnection` decides it. An app passes its name, its mark and the state, never layout of its own.
- One card of `480px` that hangs from the top, so that what is found later moves nothing above it. Servers keep their place in the list. What would move something under the pointer or the focus waits, and says so.
- While macOS may still be asking for Local Network access, the first screen keeps looking, or opening. Only a lasting refusal is said, never while the window is without the focus, and in place of "Can't reach": a server that may be fine isn't blamed. It goes away on Allow, even when the list is held still.
- A row is one address, with the name that address gave. It shows where a key would go: the host, the port when it isn't the usual one, and `https://` when it is.
- The field says "Access key" by default. Set `secretLabel` to a short name such as "Password" or "Board password". The field uses it as written and messages use lowercase in a sentence. Each thing that can go wrong has its own words, in `packages/ui/src/open/words.ts`, beside the server or the field it is about.
- While its server is away the app stays, and its shell says so and how old it is. It goes when its key is refused, which one failed request does not decide.
- While another server is chosen the app is out of sight and goes on, and "Back" leads to it as it was.

## Permissions of macOS

- `PermissionCard` draws one permission in every state, `createPermission` decides it. It says what the app needs it for and what works without it, before anything is asked.
- One main button. macOS is made to ask, and System Settings is opened, only by a press. macOS's names for pages and buttons are written as macOS writes them.
- While the person is in System Settings the card has the steps, and `SettingsGuide` has them in a small window that stays on top and never takes the focus. There is no "I did it" button: the app notices, and goes on.
- A no is an answer. The card says what is off, with a quiet way to leave it so.
- Where a version of macOS opens a page too early, the first step names the row to click. What is known of each version is in `packages/desktop/src/permissions/mac.ts`.

## The page Agents

- `Agents` draws all of it, under `panes.agents` in Settings. An app hands over what its server says, and has no words of its own on it but what read and write let an agent do.
- A short caption beside the switch describes the chosen access. With project creation enabled, Read shows a project choice and a quiet “New project” button. The name and editable ID appear inline, above the prompt, and errors stay with the fields. On creation the new project is selected.
- What is copied stands in a `CopyBox`: the whole box copies, its button says so with a tick for two seconds, and nothing moves. A key is only ever dots. It is shown when the clipboard doesn't take it, and at no other time.
- A row says what an agent works on, then who it is, then its access and when it was last there. Read stands before write. How far a change of keys has come is a sentence with a dot before it, green or amber, and never colored words or a colored row.
- Under Who has access, the owner's current key says "Your sign-in" under its name, even when the app kept it from before. Older read and write keys still say they are older.
- What can be done to a row is a quiet button at its end, and only there when it is of use: an agent that has the key has none, because it would be back.
- Nothing can be changed while the server is away. The page stays to be read and says so, and the prompt can still be copied.
