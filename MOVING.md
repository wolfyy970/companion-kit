# Moving to the one frame

What changes in each app when it moves to the release with the new `AppShell`. Checked against each app's `main` on December 24, 2026: Atlas `342ae25`, Clearway `01d5d49`, Watchtower `fb45e1f`, MailKit `d700afa`. Delete an app's part once it has moved.

## In every app

| Before | Now |
|---|---|
| `groups`, headings, `count`, `collapsible` | `places`, one flat list. Totals stand on the page |
| `icon: <Icon .../>` | `icon: MapsIcon`, the Hugeicons icon itself. The kit draws it |
| `shortcutIndex` | Gone. Cmd+1 to 9 follow the order of `places` |
| `badgeCount`, `badgeTone` | `waiting: { count, todo, urgent }`, only for what waits for the owner. `todo` is a verb: "3 to review" |
| An item for Settings | Gone. The shell adds it and calls `onSelect("settings")` |
| `connection.onOpenSettings` | Gone. `onSelect("settings")` |
| `brand.subtitle` | `brand.open`: what is open, never a role or a status |
| `banner={<ConnectionBanner/>}` | Gone, and the component is the kit's own now. The shell shows it from `connection`, with `onReconnect` and `offer` in it |
| `onOpenCommandPalette`, `<CommandPalette>` and its open state | Gone in the same way: `commands` and `searchPlaceholder`. Places, Settings, Refresh and the sidebar are in it already, with their keys |
| `lastReadAt` written out | ISO 8601. The kit writes the time, and `<When iso>` does it on a page |
| `inspector={<InspectorDrawer …>}`, `inspectorOpen`, `onCloseInspector`, and the component itself | `inspector={picked ? { title, subtitle, actions, content, onClose } : null}`. The shell draws the pane, and closes it on Esc |
| `sandbox: false` beside `buildMainWindowOptions` | Gone. It is in those options, and why it matters stands beside it in the kit's `window.ts` |
| `railActions`, `footerExtra`, `collapsibleRail`, `forceMobile` | Gone. Where each present use goes is below |
| `SettingsShell`: `showDesktop`, `headerActions`, `className`, `railActions`, `footerExtra` | Gone. A section without a pane isn't listed |
| `SettingsShell` | Also needs `connection` (the same object) and `account` (`null` where nobody signs in). It has the rows for the server, "Change server", signing out and the color scheme |
| `ServerLatencyRow`, `LocalLanNotice`, `AgentTransportTabs` | Gone. `latencyMs`, `address` and `unencrypted` in `connection` |
| `PreviewHarness` `brand`, `navGroups` | `app={{ brand, places, serverLabel }}` |

A real `href` is now only for a new tab: a plain press calls `onSelect` and nothing else.

`connection.state`: `unknown` while the first answer is awaited, `reconnecting` while the app tries again by itself (no banner), `offline` once it did not work, `unauthorized` once the server refused the access key.

- Offline, go on trying, and hand over the page and the numbers as they were last read, with `lastReadAt`. Don't put an error or an empty page in their place. Only while nothing has been read yet is the page an `EmptyState` with one sentence: "There is nothing to show until basil.lan answers for the first time."
- `unauthorized` hides what was read. The shell and `SettingsShell` do that by themselves, so the app has nothing to add. It is not for somebody who hasn't signed in yet: that is the first screen, without the shell.

`onChangeServer` opens the choice of servers on the new first screen (plan, "Choose another"). Until an app has that, leave it out.

All three kit packages have to be the same release. `companion-lint` checks that, and fails on the app's own styles for `.ck-` classes and on setting the kit's `--ck-` tokens. `AppShell` may be imported by its name, so what stands in `allowedProPaths` for it can go.

## Atlas

`app/src/renderer/desktop/App.tsx`

- `places`: Map, Schedules, Loose ends. `waiting` on Loose ends: `{ count: map.loose.length, todo: "look at" }`. The totals beside Map and Schedules go to those pages.
- Projects and places leave the sidebar: filters above the map with a search, which call `choose()`. A place that can't be read (`place.blind`, the amber number today) says so in words there. In `commands` projects are there already; add places.
- `activeId={view}` and `onSelect={show}`. `NAV_ID` and the `project:` and `place:` ids go.
- `brand={{ name: "Atlas", mark, open: map?.name }}`. `Mark` draws only the `svg`; the kit has the box, so `.mark` goes.
- `connection`: `serverLabel` is the host alone (`displayLocation` has the IP and the port too), `lastReadAt: session.readAt`, `unencrypted: server.transport === "LAN"`, `onReconnect`, `offer` from `session.switchOffer` with `switchServer` and `keepServer`. `<Offer>` and `.offer` go.
- `inspector={open && map ? { title: inspectorTitle, subtitle: inspectorSubtitle, content: thing ? <Details/> : …, onClose: () => store.set({ picked: null }) } : null}`. The panels keep their keys.
- **The branch `feat/shared-access`** has the requests of agents in `banner`, above the `ConnectionBanner`. They become `accessRequests={access ? { requests: access.requests, disabled: !session.connected, onAnswer: (id, answer) => answerRequest(store, id, answer) } : undefined}`. The shell says "Atlas" itself and shows nothing without requests, so `<AccessRequests>`, `.asking` and its rules go.
- "Find" on the page goes: it opened the same search as the strip. Its placeholder becomes `searchPlaceholder`. The commands for Views and "Read everything again" go.
- The page's own `<main className="page">` becomes a `div`: the shell has the `main`.
- "read 09:41" under the title: `<When iso={session.readAt} />`.

`SettingsView.tsx`: the rows Server and Status, `LocalLanNotice`, `ServerLatencyRow`, "Look again", "Switch to" and "Connect to another server" become `connection` and `onChangeServer`. The `desktop` pane only repeats the server, so leave it out. `account={{ onSignOut: () => signOut(store) }}`: that is what "Connect to another server" calls today.

`chrome.ts`: the re-exports of `ShellNavGroup`, `ConnectionBanner` and `CommandPalette` go. `app.css`: the rules on `.ck-shell__main:has(...)` and `.ck-settings__field` go, and `.head` gets 8px at the top instead of 46.

## Clearway

`board/desktop/src/renderer/desktop/App.tsx`

- `SHELL_EXPORT` and `ShellComponent` go: `import { AppShell } from "@companion/ui"`, so that the types hold.
- `places`: Queue, Fleet, Discussion. Settings leaves the list, and Cmd+4 with it: it is Cmd+comma, as everywhere. `VIEW_SHORTCUTS` and its test go.
- The number beside Queue is a total: "2 running, 3 waiting" under the page's title. "At a glance" (hosts) is on Fleet already.
- Discussion: `todo: "answer"`, and as `count` the topics in `OPEN_GROUP` without `waitingFor`: those with it wait for somebody else.
- `connection`: `serverLabel` is `railServerName(server)` without "LAN /", `unencrypted` for LAN over http, `latencyMs`, `address: server.url`, `onReconnect: discoverAndReload`, `offer` from `session.switchOffer`.
- `inspector={state.inspect ? { title: state.inspect.kind === "host" ? "Host details" : "Job details", content: <Inspector store={store} />, onClose: closeInspector } : null}`. "Details" for nothing picked goes, and so does `data-inspector-open` that a test looks for: look for `ck-inspector`.
- `boardError` without `session.error` is "reconnecting": no banner then, so a board that can't be read for long has to become "offline".
- `commands`: hosts, jobs and themes stay. Views and refresh go.

`SettingsView.tsx`: from Server & Fleet the rows Server and Discovery, "Rescan", "Switch to" and the offer go; Controller and Hosts stay in `panes.server`. Desktop & Alerts keeps the app's version and loses the rest. `headerActions` goes. `account={{ onSignOut: () => signOut(store) }}`: today nothing in the window calls it.

`Preview.tsx`: `app={{ brand, places }}`. `app.css`: every rule on `.ck-` goes (`.ck-shell`, `.ck-shell__content`, `.ck-rail`, `.ck-rail__brand-name`, `.ck-settings`, `.ck-settings__pane`).

## Watchtower

`web/src/Shell.tsx`

- `places`: Now, Machines, History, with Hugeicons (`Activity01Icon`, `ServerStack01Icon`, `Clock01Icon`) for `NavGlyph`. `waiting` on Now: `{ count: needsYouCount, todo: "look at", urgent: true }`.
- `footerExtra` ("2 to approve") becomes `settings={{ waiting: { count: approvalsCount, todo: "approve" } }}`: that is where they are approved.
- `banner`: the access requests become `accessRequests={{ requests, disabled: isOffline, onAnswer }}` and the switch offer `connection.offer` (`pending: switchOfferBusy`). `SwitchOfferBanner`, `.wt-banners` and the offer's `reason` go.
- `connection`: "connecting" of the event stream is `unknown`, not `reconnecting`. `lastReadAt: savedAt` and `serverLabel` (the host of `hub_url`, or of the page) are not passed today; do.
- The hidden `data-connection-label` goes: the kit says it.
- `fill`: put the page in a `div` of your own inside the shell, `height: 100%` and `overflow: hidden` when `fill`, and `min-height: 100%` otherwise. It replaces the rules on `.ck-shell__content`.

`App.tsx`: the palette, its state and the app's own Cmd+K listener go. (With both, a second Cmd+K closed it and opened it again.) Theme and signing out stay in `commands`.

`SettingsView.tsx`: "Sign out" and its dialog leave the keys pane and become `account`. Outside the Mac app leave `panes.desktop` out instead of `showDesktop`.

`styles.css`: the rules on `.ck-shell`, `.ck-shell__content` and `.ck-shell__banner` go. Those on `.wt-pre .ck-titlebar` go with the first screen; until then they need `companion-lint-allow kit-class: ...`. Take `web/src/styles.css` out of `ignorePaths`, or the check doesn't see it. Tests that look for `ck-rail__badge` look for "to look at".

Times in the conversation are "13:03" now, not "1:03 PM". `formatTimeShort` should follow, or use `clock`.

## MailKit

`registry/components/mailkit/admin-shell.tsx`

- `places`: Invitations, Product updates, News (each only if its kind is in use), People, Activity. `activeId` is one of those five, "settings" or null, so `ActiveKey` goes.
- What stood under a heading becomes tabs on its page. Invitations: Overview, Review, Links, Sponsors, Emails. Product updates and News: Overview, Subscribers, Emails. "Emails" holds templates, sends, sender and rules. Shared links are part of Links.
- `waiting` on Invitations: `{ count: pending, todo: "review", leadsTo: { href: modeHref(adminBase, "invitations", "review"), onSelect } }`. The numbers beside Links, Sponsors and People are totals and go to the pages.
- `railActions` (New): each entry is the main button of its page already or becomes it. All stay in `commands` under Create, and only with `canWrite`: who can only look finds no command there that makes something, as today.
- Addresses keep working. `?tab=shared` is Links now, so `parseTab` turns it into "links" (`task=new` and `task=edit` of a shared link still open its form), as it already turns "drafts" into "sends". `templates`, `sends` and `sender` open Emails on that part.
- The older names of `AdminSection` keep working too, because websites pass them: "home", "dashboard", "codes" and "sponsors" are Invitations, "waitlist" is People. "email" lights up nothing: `activeId` null. The redirects in `routes.ts` stay as they are.
- `footerExtra`, the pinned shared links with their switches: on Links, where each can be paused.
- `footerExtra`, "Sending ready" and "Can't send email yet": in Settings under Sending, and on the page where somebody tries to send.
- `footerExtra`, the address, light or dark and signing out: `SettingsShell` with `account={signOut ? { name: me.data?.email, onSignOut: signOut } : null}` and `colorScheme`. `ModeToggle` goes.
- The role: `connection.readOnly: !canWrite`. It was in `brand.subtitle` too.
- `brand={{ name: "MailKit", mark, open: title ?? appName }}`. Leave `open` out when it is "MailKit" as well.
- `connection.serverLabel` was the product's name. Leave it out: "Connected". While the first loads are under way the state is `unknown`, not `reconnecting`. `onReconnect: tryAgain`.
- Hrefs stay, for new tabs. The kit now keeps the browser from following the link as well, so a press no longer loads the whole page again.
- `goHref` scrolls the window. In the Mac app the page inside the shell scrolls instead: use `scrollIntoView` on the page's header, which is right in both.
- The palette, its state and the Cmd+K listener go.
- **"Super admins only" needs a Sign out button of its own** when `signOut` is there. The sidebar had one, and Settings can't be reached from that screen.

`settings-page.tsx`: `SettingsShell`. The default sender, Brand, and Bounces and spam go in `ownSection={{ label: "Sending", icon: SentIcon, pane }}`, the agent card in `panes.agent`, database and backup in `panes.server`. Appearance and the server's address are the kit's rows.

The window: nothing to do for dragging. MailKit is the only one that doesn't write `sandbox: false`, and it is Electrobun's default, so its window has always been without that sandbox. The emails it shows are safe with it: both previews are an `<iframe sandbox>` without `allow-scripts`, the page's policy is `script-src 'self'` and holds in them as well, and Electrobun puts its own script only into the page and not into a frame. Never give those frames `allow-scripts`: beside `allow-same-origin` a script in an email could then reach the page, and through it the app.

`tokens-bridge.css`: the rule on `.ck-shell` goes. Its tokens are the one good reason to set the kit's own, so the check wants that said, once, as the first line inside the rule:

```css
:root,
:root[data-theme="light"],
:root.dark {
  /* companion-lint-allow kit-token: websites bring their own brand, and the kit's parts take its colors */
  --ck-canvas: var(--mk-surface-muted);
```

The bridge also gives the canvas, the sidebar and the wells one color, so nothing in the shell stands out in MailKit: leave it out of the Mac app's `styles.css`, and keep it for websites that bring their own brand.

The empty band at the bottom of the window needs no change in `web.ts`: with `desktopChrome` the shell now fills the window by itself. On a website it is as tall as its place on the page, and the sidebar stays in view while the page scrolls.

`package.json` and `desktop/package.json` both name the kit: move them together. Rebuild `registry/public`, and update `registry/DESIGN.md` and the `signOut` line in `docs/guides/admin-ui.md`.
