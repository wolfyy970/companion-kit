# Moving an app

What an app does to move to the kit with one shell and the page Agents, in the order it does it: `createConnection`, `FirstScreen`, the new `AppShell`, one read key and one write key for all agents, and agents that register. Each app's part was checked against its `main` on December 24, 2026: Atlas `342ae25` (0.1.0), Clearway `01d5d49` (v0.4.2), Watchtower `fb45e1f` (0.7.0), MailKit `d700afa`. Nothing was run in them. Delete an app's part once it has moved.

An app says three things: how its server is found and asked, what is in its sidebar, and what is on its pages. Everything from the first launch to signing out is the kit's.

## 1. The server

First the server, then the app: an app from before goes on with a new server, but the page Agents has nothing to show from an old one. For an app whose server doesn't use `go/access` yet, `contract/access.md` says what it has to do, and `access-check` says what is missing.

1. `access.Config` needs `KeyFile`: a file of its own for the two keys, in the data folder. Leave it out of backups, and name it as `keys_file` in the profile for `access-check`. It takes `Can` too: what `Read` and `Write` let one do there, if the words of the contract don't say it well enough. `Asked` is gone.
2. Read who is calling with `store.Caller(r)`, in place of `store.Who(raw)`. It knows the agent by its header or its session. `Holder` is the agent's name, so what is written down under it goes on.
3. Ask `key.MayChange(project)` wherever a write is checked, in place of comparing `key.Project`, and `key.ProjectFor(named)` for the project that something new is for. A tool that makes something needs an argument for that: an agent may have several projects.
4. `mcpserve.Server` needs `Access`, the store, and `Says`: `func(c caller) string { return store.Says(c.Key) }`. It has the tool `register` by itself. Take out of `Instructions` what they say about this key's access. A server with an MCP endpoint of its own puts `store.Says(key)` first in `instructions`, `access.Needs(tool, access.Write, store.Says(key))` in the refusal, gives an `Mcp-Session-Id` with `initialize`, and has the tool `register`.
5. Where the app refuses a key itself, return `store.NotAllowed(key, access.Write)`, and send its text. For an `ErrNoKey` send `access.Refusal(err)`.
6. An owner key for a device is `store.MakeOwnerKey(holder, by)`. `MakeKey`, `Ask`, `Waiting`, `Answer`, `AllowPhrase` and `Request` are gone.
7. `AllowReport` takes the key as `Caller` gave it. One without an id gets `ErrNoKey`: it no longer counts as the app itself.
8. An app with keys from before the kit has them in `Older`. `Who` has to set `Older: true` on each: without that the key opens nothing. `Works` looks it up again, in the transaction it is given. `Stop` is now `Stop(tx *sql.Tx, id string) error`: it stops the key in the transaction it is given, and takes out its own `Begin` and `Commit`. Used beside that transaction, the app's database would wait for itself. The kit looks after it whether an owner is left, so `Stop` needn't. It also stops the older keys of a project that is removed, before it calls `Removed`, and those of one whose id another project takes. It finds them by `Project` in `List`, and tells the two projects apart by `MadeAt`: a key without that ends when another takes the id.
9. In the profile, `owner` is a command that prints a first owner key, in place of `allow`, where the server leaves none in a file. `older` has the commands that leave an owner key from before in the server, and a write key of one project if the app gave out such keys. They can be in a program for tests only. Without them that part is skipped.
10. An agent with the read key can only register for projects that are here. So the app takes in its own projects with `Adopt` when it starts, before it answers anybody. A new one is added by an agent with the write key, or by the owner with `POST /v1/projects`. No screen of the kit does that yet, so an app whose agents mostly read shows a way to add one.
11. An agent that goes from the read key to the write key registers again and gets another id, which goes into its settings in place of the first. While the first still stands there, it is known by its MCP session, as one is that has no id at all: `store.Caller` sees to that. Over plain HTTP, and with the newest version of MCP, there is no session. There it is refused until the new id is in its settings, and `store.Says` tells it so. The owner sees both, and the first can be taken off the list after 30 days. What the app writes down under `Holder` goes on, since that is the name. Something it keeps by `Agent` would not.
12. The answer that the search reads, `/.well-known/<app>.json`, gets `"serverId": store.ServerID()`. That is an id of the server's own, random and kept in its database, so that a server the person has used, or has a key for, isn't there a second time when a tunnel leads to it too. A server without `go/access` makes one once and keeps it with its data: `buildWellKnownManifest` takes it as `serverId`. Without it there are two rows, as before. It is no secret and no proof: a stranger's machine can say it too. So while the person knows neither of two addresses, both are on the list, each with its address. A copy of the data has the same id, so of two that run at once the first screen may list only the one the person knows: the other opens by its address.
13. That a project is being removed stands in the database, so every program that has it knows: the server, and the app's command line beside it. Nothing to do for it, and three things to know. If `Removed` gives back an error, the project is there again, as before. If the program dies in there, the project stays closed, with `removing: true` in `GET /v1/projects`, until the owner removes it once more: show that beside it, with the same button to remove it. Until 30 seconds after the crash that is still refused with 409, since another program may be at it. `Removed` is then called again and finds its work half done. And `Adopt` of a project that is being removed is no error any more: it leaves it as it is, so an app that takes in its projects at the start does start.

**The keys that were given out go on working**, with the powers they had, and need no registration. They are in the list under Who has access as older keys, each with its project if it has one, until the owner stops them there or removes their project. Agents come along when they are handed the new key: nothing has to happen on the day of the update. The two new keys are made when the owner copies them for the first time.

Another device of the owner's gets in with an owner key of its own: `POST /v1/keys` with `{"access": "owner", "holder": "Mira's iPhone"}`, or a command on the server's machine such as `watchtower token mint --owner`, shows it once, and it is typed on that device's first screen. No screen of the kit makes one yet, but each stands under Who has access, where it can be stopped.

The tables are brought up to date at the start. An older version can still open the database: to it a new write key is one that may change nothing. A request that was waiting is over.

A server with this kit still answers `GET /v1/requests`, with an empty list, so that an app from before goes on. `POST /v1/connect` is 410 and says where to read how it is now. An app from before has no way to hand over a key, so bring both up to date together.

## 2. Take all three packages

`@companion/ui`, `@companion/desktop` and `@companion/lint` have to be the same release, and the frame and the connection come together: the shell has no place left for what the old discovery offered. This no longer compiles, and is put right in the steps after:

- `DesktopProxy` takes `connection` in place of `keychain`, `ownerTokenAccount`, `getUpstreamBase`, `fetchImpl` and `onAuthError` (Watchtower, MailKit). The type `FetchLike` is gone (MailKit).
- `HubSupervisor` is gone with `parseEnvFile`, `resolveSecretFiles`, `buildProcessEnv` and `probePort`. No app runs it. Watchtower imports its type `ProcessSpawner` and has to write that line itself.
- `switchOffer` and `SwitchOffer` are gone, from `discovery` and as a method of `createLanDiscovery`: an app never shows another server in place of the one it has. Who wants another one chooses it on the first screen.
- `discover` leaves out a bare number or localhost while a name on the list leads to that number and port and nowhere else. The `serverId` takes nothing off its list, so a server and the tunnel to it are two entries. It no longer joins two names of one server: they are two entries. `DiscoveredServer.host`, `ip` and `port` are those of the address that answered. `probe` stays at the address it was given. `etag` is gone.
- The new `AppShell` and `SettingsShell`: steps 4 to 6.
- `AccessRequests`, `ProjectKeys` and `ConnectAgent` are gone. `Agents` is the whole page: step 6.
- Deleting from the Keychain also deletes from `legacyKeychainServices`, or signing out would bring the older key back. It is true when none is left, also when there was none.

`companion-lint` checks that the versions are the same, and fails on the app's own styles for `.ck-` classes and on setting the kit's `--ck-` tokens. It fails too on a color for every bare button or link in some place, such as `.page button { color: inherit }`: that is stronger than one class, so the kit's buttons in there lose their color. Give yours a class, or write `:where(.page) button`. The kit had such a rule itself in the conversation screens: with it gone, a kit button on them is as everywhere, and an app can drop what it wrote against that. `AppShell` may be imported by its name, so what stands in `allowedProPaths` for it can go.

## 3. The connection, in the app's main process

```ts
import { createConnection, keychainKeys, settingsStore } from "@companion/desktop/connection";
import { createLanDiscovery } from "@companion/desktop/discovery";
import { createKeychainStore } from "@companion/desktop/host";

const discovery = createLanDiscovery({ service, defaultPort, wellKnownPath, bonjourType, mdnsHosts, hintUrls });
const connection = createConnection({
  defaultPort,
  search: discovery.search,
  store: settingsStore(stateDir, legacyStateDirs), // The older folders `loadSettings` gets: the first save takes along what is in them.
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

- **A row is one address.** Its name is what that address answered, it shows where a key would go, and a key typed there goes there and nowhere else. A server with two names is two rows, each with a key of its own. A bare number or localhost is left out while a name on the list leads to that number and port and nowhere else, unless it was used last or has a key. A name that leads to several numbers, such as one for IPv6 too, leaves the number there: nobody can tell which of them answered.
- **What a server says about itself takes no other off the list.** Anybody can say another's id (`serverId`, step 1) and name, and must not be able to hide a server with them. So the same id at two addresses is one row only when the person knows the address that stays: the one used last stands for all that say its id, and one with a key for a number or a tunnel, a name before a number, and a number before this computer's own. On the first launch a server and the tunnel to it are two rows, and each shows its address. An address with a key of its own stays too, unless the one it would give way to opens without asking as well. A key goes to the address it was typed for all the same.
- **"This Mac" is only what the app runs here itself**, as a way in. `localhost` and `127.0.0.1` go by what the server there calls itself, or by the address: a tunnel leads from there to another computer. So Atlas's server on the same Mac stands there under its own name.
- **macOS may keep the app from the local network.** The first screen says so and where to allow it (`search: "blocked"`), and an app takes out what it wrote for that: Watchtower its `local-network.ts`, the route `networkBlocked` and the line under the first screen. The kit notices it by itself while it searches: it sends an empty question to where Bonjour listens, and takes "no route to host" (EHOSTUNREACH, also EPERM and EACCES) on a Mac that is on a network for a refusal, as Watchtower did. Bonjour's own word for it, -65570, counts too: that one is in Apple's TN3179. On a Mac that allows it, the question goes out and nothing is said. **A Mac that refuses hasn't been tried by anybody yet**, only made-up answers: do that once with a signed app, with Local Network switched off for it in System Settings. The app's Info.plist needs `NSLocalNetworkUsageDescription`, and `NSBonjourServices` with its Bonjour type.
- **A server that is gone is noticed without the app asking**: after 15 seconds without a word from it the connection asks `check`. So "Live" is wrong for 20 seconds at most, also while an app only waits for events. That is no reading, so `answeredAt` stays as it was.
- **A 401 reaches the app as it is**, and the request is not sent again. The connection then asks `check` once with the same key. Only when that is refused does the key go and the screen ask for another. After a check, 401s lead to the next one 30 seconds later at the earliest, so a route that always says 401 costs no more than that. `check` has to ask for something that every key the app takes may read, or a good key is forgotten.
- **Only a good answer counts as read** (2xx or 304), for "read 2 min ago". 502, 503 and 504 reach the app as they are and have the server looked at too, as a 401 does.
- **Back to a server that was away** says that it is away until it has answered. So `view().at` can be "away" with `trying` right after "Back".
- **An address that was kept goes by the rule for one that is typed.** A slash or a path at the end is fine. Plain http to somewhere outside the network, a name and password in the address, or something that isn't one is not opened, and nothing is sent to it. The person sees which address it was and why, in the field where it can be corrected. What was kept stays until something else has worked.
- **A key from `before` only fills a gap.** One that is kept under the address already, or that has worked since, wins.

## 4. The window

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
- **While another server is chosen** the app is still there, out of sight, and "Back" returns to it as it was. The kit's dialogs, search and keys are off then. A listener of the app's own on `window` or `document` asks `useOutOfSight()` first, and one for Escape also leaves an event alone that is `defaultPrevented`.
- The window: `buildMainWindowOptions` alone. Take `trafficLightOffset` out of the app's config (all four write `{ x: 10, y: 10 }`, and Clearway's test looks for it): the kit's `{ x: 10, y: 4 }` puts the Mac's three buttons in the middle of the lane. `sandbox: false` beside those options goes too: it is in them, and why it matters stands beside it in the kit's `window.ts`.

The same app in a browser (Watchtower, MailKit) has no `FirstScreen` and makes `connection` itself, from its own requests: `unknown` while the first answer is awaited, `reconnecting` while it tries again by itself (no strip), `offline` once it did not work, `unauthorized` once the server refused the key. Where nothing has been read yet the page is an `EmptyState` with one sentence: "There is nothing to show until basil answers for the first time." Somebody who hasn't signed in yet gets the app's own sign-in page, without the shell.

## 5. What changes in the shell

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
| `formatShortcut("Meta+K")`, and `label` in `SHORTCUTS`, were "Cmd+K" on a Mac | They are "⌘K". Elsewhere it is "Ctrl+K", as before |
| Search, Refresh and the connection in the strip and the foot | At the top of the sidebar, drawn by the kit |
| `accessRequests`, or `<AccessRequests>` in `banner` | Gone. No agent asks an app for access any more |
| Times written out | `<When iso>` on a page: "8 min ago", "9:41 AM". `clock` from `@companion/ui/conversation` is the time alone |
| `inspector={<InspectorDrawer …>}`, `inspectorOpen`, `onCloseInspector`, and the component itself | `inspector={picked ? { title, subtitle, actions, content, onClose } : null}`. The shell draws the pane, and closes it on Esc |
| `railActions`, `footerExtra`, `collapsibleRail`, `forceMobile` | Gone. Where each present use goes is below |

A real `href` is now only for a new tab: a plain press calls `onSelect` and nothing else.

## 6. Settings, the page Agents and the preview

| Before | Now |
|---|---|
| `SettingsShell`: `showDesktop`, `headerActions`, `className`, `railActions`, `footerExtra` | Gone. A section without a pane isn't listed |
| `SettingsShell` | Also needs `connection` (the same object) and `account` (`null` where nobody signs in). It has the rows for the server, "Change server", signing out and the color scheme |
| `panes.keys`, `panes.agent`, with `AccessRequests`, `ProjectKeys` and `ConnectAgent` | `panes.agents`: `<Agents>`, and nothing beside it |
| `ServerLatencyRow`, `LocalLanNotice`, `AgentTransportTabs` | Gone. `latencyMs`, `address` and `unencrypted` in `connection` |
| `PreviewHarness` `brand`, `navGroups` | `app={{ brand, places, server: "basil.lan" }}`. It goes from the first launch on: `?state=choosing`, `blocked`, `key`, `populated`, `offline`, `auth`, `settings` |

**The page Agents** is the kit's, with every word on it. The app fetches and sends:

```tsx
<Agents
  app="Clearway"
  connection={connection} // The same object again. While it isn't live, nothing can be changed.
  data={data}
  onFetchKey={async (access) => {
    const { key } = await post("/v1/keys", { access });
    void readAgain(); // It may be the first one, and "New key" is only there once there is one.
    return key;
  }}
  onNewKey={(id, change_over) => post(`/v1/keys/${id}/replace`, { change_over }).then(readAgain)}
  onStopKey={(id) => remove(`/v1/keys/${id}`).then(readAgain)}
  onSeen={(id) => post(`/v1/agents/${id}/seen`)}
  onForget={(id) => remove(`/v1/agents/${id}`).then(readAgain)}
  standsStill={(id) => (waiting(id) ? `${waiting(id)} runs waiting` : undefined)} // Only if the app knows.
  onCopy={copy} // Only where a page can't write to the clipboard, as in a desktop shell.
/>
```

| `data` | When |
|---|---|
| `{ connect, projects, agents, keys, ownKeyId }` | What `GET /v1/connect`, `/v1/projects`, `/v1/agents` and `/v1/keys` answer, as it comes, and the `id` from `GET /v1/me`. That key can't be stopped there. Read the last two again now and then, and after a change. While the server is away, leave what was read |
| `null` | Nothing has been read yet |
| `"older-server"` | `GET /v1/agents` is 404, or no JSON: the server's program is from before this. The page says that it has to be updated |
| an `Error` | It couldn't be read for another reason, such as a 403 |

- These calls are for an owner key. A call that is refused, or gets no answer, throws an `Error` with the server's `error` as its message: the owner reads it.
- The answers to `POST /v1/keys` and to `replace` have a key in them. Give the first one's `key` back to the page and keep it nowhere, and let go of the second. If the app logs or caches what its server answers, leave these two calls out.
- The page doesn't remove projects. An app that has them does that where it shows them.

## Atlas

**The server** (0.1.0, kit v0.3.0): step 1, all of it. It opens the kit in `internal/store/access.go`. `olderKeys.Stop` loses its transaction and its look at the last owner. `olderKey` sets `MadeAt` to the project's `added`: those keys were made with it, and without a time they would end when an older version has put another project in its place. `KeysThroughProxy` is now only about machines, of which it has none: drop the option. `atlas allow` goes. The first owner has the `owner-key` file, as before. What compares `Project` when a write comes in becomes `MayChange`, and the tools that make something take the project. The keys it gave out were each for one project and stay so, as older keys.

**The connection**

- `check`: `/v1/me` has `access: "owner"`. For any other `access` return "too-little": the page Agents is only for the owner. Where `/v1/me` is null, `/v1/projects` is an array: that is a server from before.
- `keys`: the Keychain under the bare address, as today, and for an address that is this Mac the file `~/.atlas/owner-key` first, read each time and never saved or deleted. A new key in that file is then picked up as it is now. Ask `isLoopbackHost(new URL(address).hostname)` from `@companion/desktop/discovery`, and not for the word "localhost": 127.0.0.1 and [::1] are this Mac too.
- When that file is there, `http://localhost:PORT` goes in `hintUrls`, so that the server on this Mac is always on the list.
- `before`: `serverUrl`. If that is this Mac (`isThisMachine`) and the owner key file is there, it has to become `http://localhost:PORT`: that is where the file's key is sent today, and without it the person is signed out.
- Deletes: from `atlas-service.ts` the session, discovery, sign-in, sign-out, switching, offers (`switchServer`, `keepServer`) and `request`; `shared/signin.ts`, `desktop/SignIn.tsx`, `server-view.ts` but for `agentUrl`.

**The window** (`app/src/renderer/desktop/App.tsx`, `Shell.tsx`)

- `places`: Map, Schedules, Loose ends. `waiting` on Loose ends: `{ count: map.loose.length, todo: "look at" }`. The totals beside Map and Schedules go to those pages.
- Projects and places leave the sidebar: filters above the map with a search, which call `choose()`. A place that can't be read (`place.blind`, the amber number today) says so in words there. In `commands` projects are there already; add places.
- `activeId={view}` and `onSelect={show}`. `NAV_ID` and the `project:` and `place:` ids go.
- `brand={{ name: "Atlas", mark, open: map?.name }}`. `Mark` draws only the `svg`; the kit has the box, so `.mark` goes.
- `connection={{ ...shellConnection(opening), lastReadAt: session.readAt ?? undefined }}`. `readAt` is null until the first read, and null is not a time. `<ConnectionBanner>`, `<Offer>` and `.offer` go.
- `inspector={open && map ? { title: inspectorTitle, subtitle: inspectorSubtitle, content: thing ? <Details/> : …, onClose: () => store.set({ picked: null }) } : null}`. The panels keep their keys.
- **The branch `feat/shared-access`** shows the requests of agents in `banner`, above the `ConnectionBanner`: they go, with `<AccessRequests>`, `.asking`, its rules, `answerRequest`, the notice for a request, and the calls to `/v1/requests` in `atlas-service.ts`.
- "Find" on the page goes: it opened the same search as the strip. Its placeholder becomes `searchPlaceholder`. The commands for Views and "Read everything again" go.
- The page's own `<main className="page">` becomes a `div`: the shell has the `main`.
- "read 09:41" under the title: `<When iso={session.readAt} />`.
- `chrome.ts`: the re-exports of `ShellNavGroup`, `ConnectionBanner` and `CommandPalette` go. `app.css`: the rules on `.ck-shell__main:has(...)` and `.ck-settings__field` go, and `.head` gets 8px at the top instead of 46.

**Settings** (`SettingsView.tsx`): the rows Server and Status, `LocalLanNotice`, `ServerLatencyRow`, "Look again", "Switch to" and "Connect to another server" go: the kit has them. The `desktop` pane only repeats the server, so leave it out. `account={{ onSignOut: () => act({ do: "sign-out" }) }}`. `ConnectAgent` and `ProjectKeys` become `<Agents>` in `panes.agents`. `owner-key` is sent for this Mac, so its `id` from `/v1/me` is `ownKeyId`.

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
- `connection={{ ...shellConnection(opening), latencyMs, lastReadAt: session.lastReadAt ?? undefined }}`. `connectionStateOf`, `railServerName`, `<ConnectionBanner>` and `<CannotRead>` go: v0.4.2 says there which server can't be read and what else was found, and now the shell says the one and the first screen has the other. The board poll stays, and the discovery sweep goes.
- `inspector={state.inspect ? { title: state.inspect.kind === "host" ? "Host details" : "Job details", content: <Inspector store={store} />, onClose: closeInspector } : null}`. "Details" for nothing picked goes, and so does `data-inspector-open` that a test looks for: look for `ck-inspector`.
- `commands`: hosts, jobs and themes stay. Views and refresh go.
- `DiscussionView.tsx:47` listens for Escape by itself: ask `useOutOfSight()` there, or it closes a topic while another server is chosen (step 4).
- `Preview.tsx`: `app={{ brand, places }}`. `app.css`: every rule on `.ck-` goes (`.ck-shell`, `.ck-shell__content`, `.ck-shell__banner`, `.ck-rail`, `.ck-rail__brand-name`, `.ck-settings`, `.ck-settings__pane`), and `.rb-offer`.

**Settings** (`SettingsView.tsx`): `KeysPane` and `ConnectPane` become `<Agents>` in `panes.agents`, once the server has step 1. Until then `data` is "older-server". From Server & Fleet the rows Server and Discovery, "Rescan", "Switch to" with its dialog and the offer go; Controller and Hosts stay in `panes.server`. Desktop & Alerts keeps the app's version and loses the rest. `headerActions` goes. `account={{ onSignOut: () => act({ do: "sign-out" }) }}`: today nothing in the window signs out.

## Watchtower

**The server** (0.7.0, kit v0.2.0): step 1, all of it, and `Older.Works`, which is from v0.3.0. `olderKeys.Stop` can't call `RevokeTokenSafe` any more, which begins a transaction of its own: it sets `revoked_at` in the one it is given, and is `ErrNotFound` when that changes no row. The command line can go on with `RevokeTokenSafe`, or call `RemoveKey`. `AccessAsked`, `FormatAccessRequest` and the event `access_request` go, and so does `watchtower allow`: the first owner has the bootstrap proof, and one who lost every key `watchtower token mint --owner`. Its own list of calls in `discovery.go` changes with them. The keys its machines report with stay as they are: `AllowReport`, `report_key_request`, `POST /v1/connect/key` and `--keys-through-proxy`. So does pairing a machine, which has a phrase of its own. Both kinds of keys it gave out, its own from before the kit and the kit's with a project each, go on as older keys.

**The connection** (`desktop/src`)

- `check`: `/v1/summary` has a `headline`.
- One way in, "Use this Mac": `has` is `watchtower.db` being there, `open` is `ensureRunningForSavedState` or `setupLocalMac` and gives back `localHubUrl` and its token, `close` is `stopAll`. "Watch this Mac" and "Connect a phone" stay the app's own steps, after it is open.
- `before`: `mode: "remote"` is `hubUrl` with `owner-token`. `mode: "local"` is `{ way: "mac" }`. The local hub's token needs an entry of its own, such as `this-mac-token`: in local mode copy `owner-token` there first. In remote mode `owner-token` is the other hub's and must not be used for this Mac. `hub.ts` (420, 431, 464) and `cli.ts:171` read and write `owner-token` for the hub on this Mac today: all four take the new entry, or "Use this Mac" sends the other server's key there.
- The command line writes `state.json` and `owner-token` itself in `join-remote`. It has to use `settingsStore` and `keychainKeys`, or the app won't notice.
- `SummaryPoller` and the notification stream keep running and use `connection.fetch` in place of an address and a token.
- Deletes: `DesktopWelcome.tsx` up to its two later steps, `joinRemoteHub`, `switch-offer.ts` and its routes, the `join-remote`, `setup-local` and `sign-out` routes, `mode` and `hubUrl` in `state.json`, `refreshDiscovery` and `adoptDiscoveredServer`. `validateHubUrl` goes: the kit decides what may be typed.

**The window** (`web/src/Shell.tsx`, which is also the app in a browser)

- `places`: Now, Machines, History, with Hugeicons (`Activity01Icon`, `ServerStack01Icon`, `Clock01Icon`) for `NavGlyph`. `waiting` on Now: `{ count: needsYouCount, todo: "look at", urgent: true }`.
- `footerExtra` ("2 to approve") becomes `settings={{ waiting: { count: approvalsCount, todo: "approve" } }}`: that is where they are approved.
- `banner` goes: the access requests with `AccessRequests` in `App.tsx`, `SwitchOfferBanner` and `.wt-banners`.
- `ProblemDetail.tsx:51` listens for Escape by itself: ask `useOutOfSight()` there, or it closes a problem while another server is chosen (step 4).
- `connection` in the Mac app: `{ ...shellConnection(opening), lastReadAt: savedAt }`. In a browser from its own state: "connecting" of the event stream is `unknown`, not `reconnecting`, and `lastReadAt: savedAt` and `serverLabel` (the host of the page) are not passed today; do.
- The hidden `data-connection-label` goes: the kit says it.
- `fill`: put the page in a `div` of your own inside the shell, `height: 100%` and `overflow: hidden` when `fill`, and `min-height: 100%` otherwise. It replaces the rules on `.ck-shell__content`.
- `App.tsx`: the palette, its state and the app's own Cmd+K listener go. (With both, a second Cmd+K closed it and opened it again.) Theme and signing out stay in `commands`.
- `styles.css`: the rules on `.ck-shell`, `.ck-shell__content`, `.ck-shell__banner` and `.wt-pre .ck-titlebar` go. Take `web/src/styles.css` out of `ignorePaths`, or the check doesn't see it. Tests that look for `ck-rail__badge` look for "to look at".
- `formatTimeShort` can go: the kit's `clock` writes "1:03 PM" as well.

**Settings** (`SettingsView.tsx`): "Sign out" and its dialog leave the keys pane and become `account`. Outside the Mac app leave `panes.desktop` out instead of `showDesktop`. The keys and the agent card become `<Agents>` in `panes.agents`, and `AddTargetPanel.tsx` leads there in place of `ConnectAgent`. What is still to be approved there is a row of the app's own, in `panes.server`: the page Agents has nothing beside it.

## MailKit

**The connection** (`desktop/src`)

- `check`: `/api/mailkit/admin/me` is an object, or it is null and the discovery document names `mailkit`. `keychainKeys(store, (address) => "server-key:" + address)`, as today.
- Two ways in. "Use this Mac": `ThisMac`, with `hasData`. "Open a product's data": `Product`; `existing` means the remembered file, otherwise `open` shows the file dialog and gives null when it is closed. What they say while they work goes to `say`, what they ask to `ask`, and what went wrong is thrown.
- `before`: `productFile` and `productAgreed` are `{ way: "product" }`, and the app keeps both fields. `useThisMac` is `{ way: "mac" }`. `lastServerUrl` is that server, with its key from `server-key:ADDRESS`, else from the older `owner-token`.
- Deletes: `connection.ts`, `server-check.ts`, `server-url.ts`, `serverRows`, the page, styles and script in `welcome-page.ts`, the connect, discover, setup and disconnect routes, and most of `proxy.ts`: handing on packed pages, the timeout and the per-server key are the kit's now. `SCREEN_CSP` and `hasPage` stay.

**The window: its screens come from its server.** They are another page than the first screen, so nothing can be put inside `FirstScreen`, and one window goes back and forth between the two:

1. The app bundles a small page that is only the first screen. Without children it is there until the server is open, also for a server that is away:

   ```tsx
   const { view, onAction } = useConnection(); // The EventSource and the POST from step 4.
   useEffect(() => {
     if (view?.at === "in") location.replace("/");
   }, [view?.at]);
   return <FirstScreen app="MailKit" mark={mark} view={view} onAction={onAction} keyHint="Ask whoever runs it for one." />;
   ```

2. A route of the app's answers every request for a page (`Accept` has `text/html`) with it while `connection.view().at` isn't "in". Otherwise the request goes on to the server. So Cmd+R while the server is away shows the first screen, and not an error.
3. The main process loads "/" again when the screens in the window are no longer the right ones, and leaves the window alone otherwise. While the server is away they stay, with whatever is half written in them. What is in the window is what the route in 2 gave out last, and not what the view was before: after Cmd+R while the server is away that is the first screen, which must not be loaded onto itself.

   ```ts
   /** Whose screens are in the window: the route in 2 sets it each time it answers. Null is the first screen. */
   let served: number | null = null; // In the route: served = view.at === "in" && view.open ? view.open.turn : null
   connection.watch(({ at, open }) => {
     const right = open && (at === "in" || at === "away") ? open.turn : null;
     // From the first screen into the app the page goes by itself.
     if (served === null || served === right) return;
     served = null;
     openWindow("/");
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

**Settings** (`settings-page.tsx`): `SettingsShell`. The default sender, Brand, and Bounces and spam go in `ownSection={{ label: "Sending", icon: SentIcon, pane }}`, the agent card in `panes.agents`, as `<Agents>` once its server keeps to `contract/access.md`, database and backup in `panes.server`. Appearance and the server's address are the kit's rows.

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

These are only kept for the apps as they are now, and go then: `GET /v1/requests` and `POST /v1/connect` in `go/access/http.go`, which only Atlas 0.1.0, Watchtower 0.7.0 and agents with an old guide still ask, `discover`, `formatLocation`, `createSyncKeychainStore` (Atlas, Clearway), `getToken`, `setToken` and `deleteToken`, and `lastServerUrl` in `DesktopSettings` (MailKit).
