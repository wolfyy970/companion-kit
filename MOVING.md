# Moving an app to the one shell

What an app does to move to the release with `createConnection`, `FirstScreen` and the new `AppShell`, in the order it does it. Checked against each app's `main` on December 24, 2026: Atlas `342ae25`, Clearway `01d5d49` (v0.4.2), Watchtower `fb45e1f`, MailKit `d700afa`. Nothing was run in them. Delete an app's part once it has moved.

An app says three things: how its server is found and asked, what is in its sidebar, and what is on its pages. Everything from the first launch to signing out is the kit's.

## 1. Take all three packages

`@companion/ui`, `@companion/desktop` and `@companion/lint` have to be the same release, and the frame and the connection come together: the shell has no place left for what the old discovery offered. This no longer compiles, and is put right in the steps after:

- `DesktopProxy` takes `connection` in place of `keychain`, `ownerTokenAccount`, `getUpstreamBase`, `fetchImpl` and `onAuthError` (Watchtower, MailKit). The type `FetchLike` is gone (MailKit).
- `HubSupervisor` is gone with `parseEnvFile`, `resolveSecretFiles`, `buildProcessEnv` and `probePort`. No app runs it. Watchtower imports its type `ProcessSpawner` and has to write that line itself.
- `switchOffer` and `SwitchOffer` are gone, from `discovery` and as a method of `createLanDiscovery`: an app never shows another server in place of the one it has. Who wants another one chooses it on the first screen.
- `discover` leaves out a bare number or localhost while a name on the list leads to the same number and port, and no longer joins two names of one server: they are two entries. `DiscoveredServer.host`, `ip` and `port` are those of the address that answered. `probe` stays at the address it was given. `etag` is gone.
- The new `AppShell` and `SettingsShell`: steps 3 to 5.

`companion-lint` checks that the versions are the same, and fails on the app's own styles for `.ck-` classes and on setting the kit's `--ck-` tokens. `AppShell` may be imported by its name, so what stands in `allowedProPaths` for it can go.

## 2. The connection, in the app's main process

```ts
import { createConnection, keychainKeys, settingsStore } from "@companion/desktop/connection";
import { createLanDiscovery } from "@companion/desktop/discovery";
import { createKeychainStore } from "@companion/desktop/host";

const discovery = createLanDiscovery({ service, defaultPort, wellKnownPath, bonjourType, mdnsHosts, hintUrls });
const connection = createConnection({
  defaultPort,
  search: discovery.search,
  store: settingsStore(stateDir),
  keys: keychainKeys(createKeychainStore(config)),
  // Something the server guards, and a look at what comes back.
  check: async (ask) => looksRight(await ask("/a/path/the/server/guards")),
  // The server and the key the app kept until now. Asked once.
  before: async () => ({ last: { server: { id: oldAddress, name: "" } }, key: oldKey }),
  // Only where they are needed: ways, authorization.
});
void connection.start();
// Quitting: await connection.close();
```

Every request to the server is `connection.fetch(path, init)`. When `view().open` goes, or its `turn` changes, drop what the app keeps in memory.

`before` is asked only until the connection has saved something of its own. From then on the old fields and the old key are never read, so an old key can't reach a server chosen later. They stay where they are: going back to the version before still works.

What holds in every app, so none has to see to it:

- **A row is one address.** Its name is what that address answered, it shows where a key would go, and a key typed there goes there and nowhere else. A server with two names is two rows, each with a key of its own. A bare number or localhost is left out while a name on the list leads to the same number and port, unless it was used last or has a key.
- **A 401 reaches the app as it is**, and the request is not sent again. The connection then asks `check` once with the same key. Only when that is refused does the key go and the screen ask for another. After a check, 401s lead to the next one 30 seconds later at the earliest, so a route that always says 401 costs no more than that. `check` has to ask for something that every key the app takes may read, or a good key is forgotten.
- **An address that was kept goes by the rule for one that is typed.** A slash or a path at the end is fine. Plain http to somewhere outside the network, a name and password in the address, or something that isn't one is not opened, and nothing is sent to it. The person sees which address it was and why, in the field where it can be corrected. What was kept stays until something else has worked.
- **A key from `before` only fills a gap.** One that is kept under the address already, or that has worked since, wins.

## 3. The window

The window's page hears the view and sends back what the person does.

- **With RPC** (Atlas, Clearway): `connection.watch((view) => rpc.proxy.send.connection(view))`, one request that calls `connection.act` and answers at once, since what comes of it is in the next view, and one that returns `connection.view()` for a window that has just opened.
- **Behind the proxy** (Watchtower, MailKit): `new DesktopProxy({ connection, customRoutes: { routes: { [CONNECTION_PATH]: connectionRoute(connection) } } })`. The page listens with `new EventSource("/_desktop/connection")` and posts actions, as JSON, to the same path.

Then this is all of it. `app`, `view` and `onAction` go to the first screen and to `shellConnection`, which makes the shell's `connection` from them:

```tsx
import { AppShell, FirstScreen, SettingsShell, shellConnection, When } from "@companion/ui";

const opening = { app: "Clearway", view, onAction: act };
const connection = { ...shellConnection(opening), readOnly, latencyMs };

<FirstScreen {...opening} mark={mark} keyHint="Where a person gets a key, if not in the app on another device.">
  <AppShell
    desktopChrome
    brand={{ name: "Clearway", mark, open: whatIsOpenIfThereCanBeMoreThanOne }}
    places={[{ id: "queue", label: "Queue", icon: Layers01Icon, waiting: { count, todo: "review", urgent, leadsTo } }]}
    activeId={view}
    onSelect={show} // Gets "settings" too.
    connection={connection}
    settings={{ waiting }}
    commands={commands}
    searchPlaceholder="Jump to a host or job"
    onRefresh={refresh}
    inspector={picked ? { title, subtitle, actions, content, onClose } : null}
  >
    {page}
  </AppShell>
</FirstScreen>;

// The page for "settings":
<SettingsShell
  connection={connection}
  account={{ name, onSignOut: () => act({ do: "sign-out" }) }}
  colorScheme={theme}
  onColorSchemeChange={setTheme}
  panes={{ server, agents, desktop }}
  ownSection={{ label: "Sending", icon: SentIcon, pane }}
/>;
```

- **Who says that the server is away:** the shell, and only it: a strip with "Try again" and "Choose another", and the line under the app's name. The page and the numbers stay as they were last read, so don't put an error or an empty page in their place. When `connection.state` is "live" again, read again.
- `lastReadAt` makes "Live, read just now". It is when the server last answered. An app that knows better when what it shows was read passes its own, ISO 8601.
- **A refused key** takes the whole app off the screen, and the first screen asks for another. The app has nothing to do for it. `state: "unauthorized"`, with which the shell itself hides what was read, is only for an app in a browser.
- **While another server is chosen** the app is still there, out of sight, and "Back" returns to it as it was.
- The window: `buildMainWindowOptions` alone. Take `trafficLightOffset` out of the app's config (all four write `{ x: 10, y: 10 }`, and Clearway's test looks for it): the kit's `{ x: 10, y: 4 }` puts the Mac's three buttons in the middle of the lane. `sandbox: false` beside those options goes too: it is in them, and why it matters stands beside it in the kit's `window.ts`.

The same app in a browser (Watchtower, MailKit) has no `FirstScreen` and makes `connection` itself, from its own requests: `unknown` while the first answer is awaited, `reconnecting` while it tries again by itself (no strip), `offline` once it did not work, `unauthorized` once the server refused the key. Where nothing has been read yet the page is an `EmptyState` with one sentence: "There is nothing to show until basil answers for the first time." Somebody who hasn't signed in yet gets the app's own sign-in page, without the shell.

## 4. What changes in the shell

| Before | Now |
|---|---|
| `groups`, headings, `count`, `collapsible` | `places`, one flat list. Totals stand on the page |
| `icon: <Icon .../>` | `icon: MapsIcon`, the Hugeicons icon itself. The kit draws it |
| `shortcutIndex` | Gone. Cmd+1 to 9 follow the order of `places` |
| `badgeCount`, `badgeTone` | `waiting: { count, todo, urgent }`, only for what waits for the owner. `todo` is a verb: "3 to review" |
| An item for Settings | Gone. The shell adds it and calls `onSelect("settings")` |
| `connection.onOpenSettings` | Gone. `onSelect("settings")` |
| `brand.subtitle` | `brand.open`: what is open, never a role or a status |
| `banner={<ConnectionBanner/>}`, and the app's own strip about the server or an offer | Gone, and the component is the kit's own now. The shell shows it from `connection` |
| `onOpenCommandPalette`, `<CommandPalette>` and its open state | Gone in the same way: `commands` and `searchPlaceholder`. Places, Settings, Refresh and the sidebar are in it already, with their keys |
| Search, Refresh and the connection in the strip and the foot | At the top of the sidebar, drawn by the kit |
| `accessRequests`, or `<AccessRequests>` in `banner` | Gone. No agent asks an app for access any more |
| Times written out | `<When iso>` on a page: "8 min ago", "9:41 AM". `clock` from `@companion/ui/conversation` is the time alone |
| `inspector={<InspectorDrawer …>}`, `inspectorOpen`, `onCloseInspector`, and the component itself | `inspector={picked ? { title, subtitle, actions, content, onClose } : null}`. The shell draws the pane, and closes it on Esc |
| `railActions`, `footerExtra`, `collapsibleRail`, `forceMobile` | Gone. Where each present use goes is below |

A real `href` is now only for a new tab: a plain press calls `onSelect` and nothing else.

## 5. Settings and the preview

| Before | Now |
|---|---|
| `SettingsShell`: `showDesktop`, `headerActions`, `className`, `railActions`, `footerExtra` | Gone. A section without a pane isn't listed |
| `SettingsShell` | Also needs `connection` (the same object) and `account` (`null` where nobody signs in). It has the rows for the server, "Change server", signing out and the color scheme |
| `panes.keys`, `panes.agent` | `panes.agents`, one page: "Agents" |
| `ServerLatencyRow`, `LocalLanNotice`, `AgentTransportTabs` | Gone. `latencyMs`, `address` and `unencrypted` in `connection` |
| `PreviewHarness` `brand`, `navGroups` | `app={{ brand, places, server: "basil.lan" }}`. It goes from the first launch on: `?state=choosing`, `key`, `populated`, `offline`, `auth`, `settings` |

## Atlas

**The connection**

- `check`: `/v1/projects` is an array. That is a 200 for a read key too, so a read key now opens the app, and only the owner's actions are refused. When the server has `GET /v1/me`, return "too-little" for less than owner.
- `keys`: the Keychain under the bare address, as today, and for a localhost address the file `~/.atlas/owner-key` first, read each time and never saved or deleted. A new key in that file is then picked up as it is now.
- `before`: `serverUrl`. If that is this Mac (`isThisMachine`) and the owner key file is there, it has to become `http://localhost:PORT`: that is where the file's key is sent today, and without it the person is signed out.
- Deletes: from `atlas-service.ts` the session, discovery, sign-in, sign-out, switching, offers (`switchServer`, `keepServer`) and `request`; `shared/signin.ts`, `desktop/SignIn.tsx`, `server-view.ts` but for `agentUrl`.

**The window** (`app/src/renderer/desktop/App.tsx`, `Shell.tsx`)

- `places`: Map, Schedules, Loose ends. `waiting` on Loose ends: `{ count: map.loose.length, todo: "look at" }`. The totals beside Map and Schedules go to those pages.
- Projects and places leave the sidebar: filters above the map with a search, which call `choose()`. A place that can't be read (`place.blind`, the amber number today) says so in words there. In `commands` projects are there already; add places.
- `activeId={view}` and `onSelect={show}`. `NAV_ID` and the `project:` and `place:` ids go.
- `brand={{ name: "Atlas", mark, open: map?.name }}`. `Mark` draws only the `svg`; the kit has the box, so `.mark` goes.
- `connection={{ ...shellConnection(opening), lastReadAt: session.readAt }}`. `<ConnectionBanner>`, `<Offer>` and `.offer` go.
- `inspector={open && map ? { title: inspectorTitle, subtitle: inspectorSubtitle, content: thing ? <Details/> : …, onClose: () => store.set({ picked: null }) } : null}`. The panels keep their keys.
- **The branch `feat/shared-access`** shows the requests of agents in `banner`, above the `ConnectionBanner`: they go, with `<AccessRequests>`, `.asking`, its rules and `answerRequest`.
- "Find" on the page goes: it opened the same search as the strip. Its placeholder becomes `searchPlaceholder`. The commands for Views and "Read everything again" go.
- The page's own `<main className="page">` becomes a `div`: the shell has the `main`.
- "read 09:41" under the title: `<When iso={session.readAt} />`.
- `chrome.ts`: the re-exports of `ShellNavGroup`, `ConnectionBanner` and `CommandPalette` go. `app.css`: the rules on `.ck-shell__main:has(...)` and `.ck-settings__field` go, and `.head` gets 8px at the top instead of 46.

**Settings** (`SettingsView.tsx`): the rows Server and Status, `LocalLanNotice`, `ServerLatencyRow`, "Look again", "Switch to" and "Connect to another server" go: the kit has them. The `desktop` pane only repeats the server, so leave it out. `account={{ onSignOut: () => act({ do: "sign-out" }) }}`.

## Clearway

From v0.4.2 (`01d5d49`), which already keeps each password under the address it was entered for.

**The connection** (`board/desktop/src/bun`)

- `authorization: (key) => "Basic " + btoa("desktop:" + key)`. `check`: `/api/board` has a `queued` array. "Board password" becomes "access key" everywhere.
- `keys`: `keychainKeys` looks where v0.4.2 keeps them, so those need nothing.
- `before`: `serverUrl` (also from the `ci-board-desktop` folder, which `loadSettings` reads). The one password from before v0.4.2, `board-password` (also from the `dev.betabeta.ci-board` service), goes along as its key only when `sharedPasswordServer` is that address. When that setting isn't there at all, v0.4.2 never ran, and `serverUrl` counts as that server, as v0.4.2 has it.
- **Can't be put right:** before v0.4.2 a server was saved when it was picked, before the password had worked there. For someone who comes from such a version and did that last, the old password is sent to that server once, as v0.4.2 does. From v0.4.2 on, a server is only saved with a password that is its own.
- `BOARD_FALLBACK_URL` stays, as a `hintUrls` entry: it is listed and no longer opened by itself.
- Deletes: from `board-service.ts` the session, discovery, sign-in, sign-out, switching and `switchOffer`; from `board-client.ts` the errors about reaching the board; `shared/signin.ts`, `SignIn.tsx`, `server-view.ts`.

**The window** (`board/desktop/src/renderer/desktop/App.tsx`)

- `SHELL_EXPORT` and `ShellComponent` go: `import { AppShell } from "@companion/ui"`, so that the types hold.
- `places`: Queue, Fleet, Discussion. Settings leaves the list, and Cmd+4 with it: it is Cmd+comma, as everywhere. `VIEW_SHORTCUTS` and its test go.
- The number beside Queue is a total: "2 running, 3 waiting" under the page's title. "At a glance" (hosts) is on Fleet already.
- Discussion: `todo: "answer"`, and as `count` the topics in `OPEN_GROUP` without `waitingFor`: those with it wait for somebody else.
- `connection={{ ...shellConnection(opening), latencyMs, lastReadAt: session.lastReadAt }}`. `connectionStateOf`, `railServerName`, `<ConnectionBanner>` and `<CannotRead>` go: v0.4.2 says there which server can't be read and what else was found, and now the shell says the one and the first screen has the other. The board poll stays, and the discovery sweep goes.
- `inspector={state.inspect ? { title: state.inspect.kind === "host" ? "Host details" : "Job details", content: <Inspector store={store} />, onClose: closeInspector } : null}`. "Details" for nothing picked goes, and so does `data-inspector-open` that a test looks for: look for `ck-inspector`.
- `commands`: hosts, jobs and themes stay. Views and refresh go.
- `Preview.tsx`: `app={{ brand, places }}`. `app.css`: every rule on `.ck-` goes (`.ck-shell`, `.ck-shell__content`, `.ck-shell__banner`, `.ck-rail`, `.ck-rail__brand-name`, `.ck-settings`, `.ck-settings__pane`), and `.rb-offer`.

**Settings** (`SettingsView.tsx`): `KeysPane` and `ConnectPane` become `panes.agents`. From Server & Fleet the rows Server and Discovery, "Rescan", "Switch to" with its dialog and the offer go; Controller and Hosts stay in `panes.server`. Desktop & Alerts keeps the app's version and loses the rest. `headerActions` goes. `account={{ onSignOut: () => act({ do: "sign-out" }) }}`: today nothing in the window signs out.

## Watchtower

**The connection** (`desktop/src`)

- `check`: `/v1/summary` has a `headline`.
- One way in, "Use this Mac": `has` is `watchtower.db` being there, `open` is `ensureRunningForSavedState` or `setupLocalMac` and gives back `localHubUrl` and its token, `close` is `stopAll`. "Watch this Mac" and "Connect a phone" stay the app's own steps, after it is open.
- `before`: `mode: "remote"` is `hubUrl` with `owner-token`. `mode: "local"` is `{ way: "mac" }`. The local hub's token needs an entry of its own, such as `this-mac-token`: in local mode copy `owner-token` there first. In remote mode `owner-token` is the other hub's and must not be used for this Mac.
- The command line writes `state.json` and `owner-token` itself in `join-remote`. It has to use `settingsStore` and `keychainKeys`, or the app won't notice.
- `SummaryPoller` and the notification stream keep running and use `connection.fetch` in place of an address and a token.
- Deletes: `DesktopWelcome.tsx` up to its two later steps, `joinRemoteHub`, `switch-offer.ts` and its routes, the `join-remote`, `setup-local` and `sign-out` routes, `mode` and `hubUrl` in `state.json`, `refreshDiscovery` and `adoptDiscoveredServer`. `validateHubUrl` goes: the kit decides what may be typed.

**The window** (`web/src/Shell.tsx`, which is also the app in a browser)

- `places`: Now, Machines, History, with Hugeicons (`Activity01Icon`, `ServerStack01Icon`, `Clock01Icon`) for `NavGlyph`. `waiting` on Now: `{ count: needsYouCount, todo: "look at", urgent: true }`.
- `footerExtra` ("2 to approve") becomes `settings={{ waiting: { count: approvalsCount, todo: "approve" } }}`: that is where they are approved.
- `banner` goes: the access requests, `SwitchOfferBanner` and `.wt-banners`.
- `connection` in the Mac app: `{ ...shellConnection(opening), lastReadAt: savedAt }`. In a browser from its own state: "connecting" of the event stream is `unknown`, not `reconnecting`, and `lastReadAt: savedAt` and `serverLabel` (the host of the page) are not passed today; do.
- The hidden `data-connection-label` goes: the kit says it.
- `fill`: put the page in a `div` of your own inside the shell, `height: 100%` and `overflow: hidden` when `fill`, and `min-height: 100%` otherwise. It replaces the rules on `.ck-shell__content`.
- `App.tsx`: the palette, its state and the app's own Cmd+K listener go. (With both, a second Cmd+K closed it and opened it again.) Theme and signing out stay in `commands`.
- `styles.css`: the rules on `.ck-shell`, `.ck-shell__content`, `.ck-shell__banner` and `.wt-pre .ck-titlebar` go. Take `web/src/styles.css` out of `ignorePaths`, or the check doesn't see it. Tests that look for `ck-rail__badge` look for "to look at".
- `formatTimeShort` can go: the kit's `clock` writes "1:03 PM" as well.

**Settings** (`SettingsView.tsx`): "Sign out" and its dialog leave the keys pane and become `account`. Outside the Mac app leave `panes.desktop` out instead of `showDesktop`. The keys and the agent card go in `panes.agents`.

## MailKit

**The connection** (`desktop/src`)

- `check`: `/api/mailkit/admin/me` is an object, or it is null and the discovery document names `mailkit`. `keychainKeys(store, (address) => "server-key:" + address)`, as today.
- Two ways in. "Use this Mac": `ThisMac`, with `hasData`. "Open a product's data": `Product`; `existing` means the remembered file, otherwise `open` shows the file dialog and gives null when it is closed. What they say while they work goes to `say`, what they ask to `ask`, and what went wrong is thrown.
- `before`: `productFile` and `productAgreed` are `{ way: "product" }`, and the app keeps both fields. `useThisMac` is `{ way: "mac" }`. `lastServerUrl` is that server, with its key from `server-key:ADDRESS`, else from the older `owner-token`.
- Deletes: `connection.ts`, `server-check.ts`, `server-url.ts`, `serverRows`, the page, styles and script in `welcome-page.ts`, the connect, discover, setup and disconnect routes, and most of `proxy.ts`: handing on packed pages, the timeout and the per-server key are the kit's now. `SCREEN_CSP` and `hasPage` stay.

**The window: its screens come from its server.** They are another page than the first screen, so nothing can be put inside `FirstScreen`, and one window goes back and forth between the two:

1. The app bundles a small page that is only the first screen. Without children it is there until the server is open, also for a server that is away:

   ```tsx
   const { view, onAction } = useConnection(); // The EventSource and the POST from step 3.
   useEffect(() => {
     if (view?.at === "in") location.replace("/");
   }, [view?.at]);
   return <FirstScreen app="MailKit" mark={mark} view={view} onAction={onAction} keyHint="Ask whoever runs it for one." />;
   ```

2. A route of the app's answers every request for a page (`Accept` has `text/html`) with it while `connection.view().at` isn't "in". Otherwise the request goes on to the server. So Cmd+R while the server is away shows the first screen, and not an error.
3. The main process loads "/" again when the screens in the window are no longer the right ones, and leaves the window alone otherwise. While the server is away they stay, with whatever is half written in them:

   ```ts
   /** Whose screens belong in the window. Null is the first screen. */
   const shown = ({ at, open }: OpenView) => (open && (at === "in" || at === "away") ? open.turn : null);
   let was = shown(connection.view());
   connection.watch((view) => {
     const now = shown(view);
     // From the first screen into the app the page goes by itself.
     if (was !== null && now !== was) openWindow("/");
     was = now;
   });
   ```

4. **The strip is the one of the shell in the server's screens** (`registry/components/mailkit/admin-shell.tsx`), and there is no second one: the bundled page isn't in the window then. In the app's window (`desktopWindow`) these screens reach `/_desktop/connection` too, because the proxy answers it before anything goes to the server. So there they use the same `useConnection` and `{ ...shellConnection({ app: "MailKit", view, onAction }), readOnly: !canWrite }`, which has the server's name, "Try again" and "Choose another". When the state goes from "offline" back to "live" they call `tryAgain`, so that what got no answer is loaded.
5. On a website, and in the app's window until the first view is heard, `connection` comes from the screens' own requests, as today: `offline` when one got no answer, with `onReconnect: tryAgain`, and `unknown`, not `reconnecting`, while the first loads are under way. A server that still runs an older MailKit has only that in the app's window too: then "Choose another" is in the app's menu, where "leave" is today, as `connection.act({ do: "choose" })`.
6. "Choose another" and "Change server" replace the page, unlike in the other three apps. With an email half written the screens ask first, and only then call `onChangeServer`.

What that gives a server's page is what it has today with `/_desktop/discover` and `/_desktop/connect`: it can see the names and addresses on the network and ask the app to open one. No key is ever in the view, and none goes to another server.

**The shell** (`registry/components/mailkit/admin-shell.tsx`)

- `places`: Invitations, Product updates, News (each only if its kind is in use), People, Activity. `activeId` is one of those five, "settings" or null, so `ActiveKey` goes.
- What stood under a heading becomes tabs on its page. Invitations: Overview, Review, Links, Sponsors, Emails. Product updates and News: Overview, Subscribers, Emails. "Emails" holds templates, sends, sender and rules. Shared links are part of Links.
- `waiting` on Invitations: `{ count: pending, todo: "review", leadsTo: { href: modeHref(adminBase, "invitations", "review"), onSelect } }`. The numbers beside Links, Sponsors and People are totals and go to the pages.
- `railActions` (New): each entry is the main button of its page already or becomes it. All stay in `commands` under Create, and only with `canWrite`: who can only look finds no command there that makes something, as today.
- Addresses keep working. `?tab=shared` is Links now, so `parseTab` turns it into "links" (`task=new` and `task=edit` of a shared link still open its form), as it already turns "drafts" into "sends". `templates`, `sends` and `sender` open Emails on that part.
- The older names of `AdminSection` keep working too, because websites pass them: "home", "dashboard", "codes" and "sponsors" are Invitations, "waitlist" is People. "email" lights up nothing: `activeId` null. The redirects in `routes.ts` stay as they are.
- `footerExtra`, the pinned shared links with their switches: on Links, where each can be paused.
- `footerExtra`, "Sending ready" and "Can't send email yet": in Settings under Sending, and on the page where somebody tries to send.
- `footerExtra`, the address, light or dark and signing out: `SettingsShell` with `account={signOut ? { name: me.data?.email, onSignOut: signOut } : null}` and `colorScheme`. `ModeToggle` goes. In the app's window `onSignOut` is `{ do: "sign-out" }`.
- The role: `connection.readOnly: !canWrite`. It was in `brand.subtitle` too.
- `brand={{ name: "MailKit", mark, open: title ?? appName }}`. Leave `open` out when it is "MailKit" as well.
- `connection.serverLabel` was the product's name. On a website leave it out. Its `lastReadAt` is when the last of its loads was answered.
- Hrefs stay, for new tabs. The kit now keeps the browser from following the link as well, so a press no longer loads the whole page again.
- `goHref` scrolls the window. In the Mac app the page inside the shell scrolls instead: use `scrollIntoView` on the page's header, which is right in both.
- The palette, its state and the Cmd+K listener go.
- **"Super admins only" needs a Sign out button of its own** when `signOut` is there. The sidebar had one, and Settings can't be reached from that screen.

**Settings** (`settings-page.tsx`): `SettingsShell`. The default sender, Brand, and Bounces and spam go in `ownSection={{ label: "Sending", icon: SentIcon, pane }}`, the agent card in `panes.agents`, database and backup in `panes.server`. Appearance and the server's address are the kit's rows.

**The rest**

- Dragging the window needs nothing. MailKit is the only one that doesn't write `sandbox: false`, and it is Electrobun's default, so its window has always been without that sandbox. The emails it shows are safe with it: both previews are an `<iframe sandbox>` without `allow-scripts`, the page's policy is `script-src 'self'` and holds in them as well, and Electrobun puts its own script only into the page and not into a frame. Never give those frames `allow-scripts`: beside `allow-same-origin` a script in an email could then reach the page, and through it the app.
- `tokens-bridge.css`: the rule on `.ck-shell` goes. Its tokens are the one good reason to set the kit's own, so the check wants that said, once, as the first line inside the rule:

  ```css
  :root,
  :root[data-theme="light"],
  :root.dark {
    /* companion-lint-allow kit-token: websites bring their own brand, and the kit's parts take its colors */
    --ck-canvas: var(--mk-surface-muted);
  ```

  The bridge also gives the canvas, the sidebar and the wells one color, so nothing in the shell stands out in MailKit: leave it out of the Mac app's `styles.css`, and keep it for websites that bring their own brand.
- The empty band at the bottom of the window needs no change in `web.ts`: with `desktopChrome` the shell now fills the window by itself. On a website it is as tall as its place on the page, and the sidebar stays in view while the page scrolls.
- `package.json` and `desktop/package.json` both name the kit: move them together. Rebuild `registry/public`, and update `registry/DESIGN.md` and the `signOut` line in `docs/guides/admin-ui.md`.

## When the last of the four has moved

These are only kept for the apps as they are now, and go then: `discover`, `formatLocation`, `createSyncKeychainStore` (Atlas, Clearway), `getToken`, `setToken` and `deleteToken`, and `lastServerUrl` in `DesktopSettings` (MailKit).
