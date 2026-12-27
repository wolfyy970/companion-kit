# Moving an app

What an app does to move to the kit with one shell and the page Agents, in the order it does it: `createConnection`, `FirstScreen`, the new `AppShell`, one read key and one write key for all agents, and agents that register.

An app says three things: how its server is found and asked, what is in its sidebar, and what is on its pages. Everything from the first launch to signing out is the kit's.

## 1. The server

First the server, then the app: an app from before goes on with a new server, but the page Agents has nothing to show from an old one. For an app whose server doesn't use `go/access` yet, `contract/access.md` says what it has to do, and `access-check` says what is missing.

1. `access.Config` needs `KeyFile`: a file of its own for the two keys, in the data folder. Leave it out of backups, and name it as `keys_file` in the profile for `access-check`. It takes `Can` too: what `Read` and `Write` let one do there, if the words of the contract don't say it well enough. `Asked` is gone.
2. Read who is calling with `store.Caller(r)`, in place of `store.Who(raw)`. It knows the agent by its header or its session. `Holder` is the agent's name, so what is written down under it goes on.
3. Ask `key.MayChange(project)` wherever a write is checked, in place of comparing `key.Project`, and `key.ProjectFor(named)` for the project that something new is for. A tool that makes something needs an argument for that: an agent may have several projects.
4. `mcpserve.Server` needs `Access`, the store, and `Says`: `func(c caller) string { return store.Says(c.Key) }`. It has the tool `register` by itself. Take out of `Instructions` what they say about this key's access. A server with an MCP endpoint of its own puts `store.Says(key)` first in `instructions`, `access.Needs(tool, access.Write, store.Says(key))` in the refusal, gives an `Mcp-Session-Id` with `initialize`, and has the tool `register`. Use `mcpserve.RegisterTool()` and `mcpserve.CallRegister` as described in [the contract](contract/access.md#tools).
5. Where the app refuses a key itself, return `store.NotAllowed(key, access.Write)`, and send its text. For an `ErrNoKey` send `access.Refusal(err)`.
6. An owner key for a device is `store.MakeOwnerKey(holder, by)`. `MakeKey`, `Ask`, `Waiting`, `Answer`, `AllowPhrase` and `Request` are gone.
7. `AllowReport` takes the key as `Caller` gave it. One without an id gets `ErrNoKey`: it no longer counts as the app itself.
8. An app with keys from before the kit has them in `Older`. `Who` has to set `Older: true` on each: without that the key opens nothing. `Works` looks it up again, in the transaction it is given. `Stop` is now `Stop(tx *sql.Tx, id string) error`: it stops the key in the transaction it is given, and takes out its own `Begin` and `Commit`. Used beside that transaction, the app's database would wait for itself. The kit looks after it whether an owner is left, so `Stop` needn't. It also stops the older keys of a project that is removed, before it calls `Removed`, and those of one whose id another project takes. It finds them by `Project` in `List`, and tells the two projects apart by `MadeAt`: a key without that ends when another takes the id.
9. In the profile, `owner` is a command that prints a first owner key, in place of `allow`, where the server leaves none in a file. `older` has the commands that leave an owner key from before in the server, and a write key of one project if the app gave out such keys. They can be in a program for tests only. Without them that part is skipped.
10. An agent with the read key can only register for projects that are here. So the app takes in its own projects with `Adopt` when it starts, before it answers anybody. A new one is added by an agent with the write key, or by the owner with `POST /v1/projects`. To offer that on the Agents page, pass `onCreateProject` (step 6).
11. An agent that goes from the read key to the write key registers again and gets another id, which goes into its settings in place of the first. While the first still stands there, it is known by its MCP session, as one is that has no id at all: `store.Caller` sees to that. Over plain HTTP, and with the newest version of MCP, there is no session. There it is refused until the new id is in its settings, and `store.Says` tells it so. The owner sees both, and the first can be taken off the list after 30 days. What the app writes down under `Holder` goes on, since that is the name. Something it keeps by `Agent` would not.
12. The answer that the search reads, `/.well-known/<app>.json`, gets `"serverId": store.ServerID()`. That is an id of the server's own, random and kept in its database, so that a server the person has used, or has a key for, isn't there a second time when a tunnel leads to it too. A server without `go/access` makes one once and keeps it with its data: `buildWellKnownManifest` takes it as `serverId`. Without it there are two rows, as before. It is no secret and no proof: a stranger's machine can say it too. So while the person knows neither of two addresses, both are on the list, each with its address. A copy of the data has the same id, so of two that run at once the first screen may list only the one the person knows: the other opens by its address.
13. That a project is being removed stands in the database, so every program that has it knows: the server, and the app's command line beside it. Nothing to do for it, and three things to know. If `Removed` gives back an error, the project is there again, as before. If the program dies in there, the project stays closed, with `removing: true` in `GET /v1/projects`, until the owner removes it once more: show that beside it, with the same button to remove it. Until 30 seconds after the crash that is still refused with 409, since another program may be at it. `Removed` is then called again and finds its work half done. And `Adopt` of a project that is being removed is no error any more: it leaves it as it is, so an app that takes in its projects at the start does start.

**The keys that were given out go on working**, with the powers they had, and need no registration. They are in the list under Who has access as older keys, each with its project if it has one, until the owner stops them there or removes their project. Agents come along when they are handed the new key: nothing has to happen on the day of the update. The two new keys are made when the owner copies them for the first time.

If the app keeps its own sign-in in `Older`, leave `Older: true` and `Access: access.Owner` on that key. Give it the same id in `Who` and `List`. Since 0.5.4, `Agents` calls that row "Your sign-in" when its id matches `ownKeyId` from `GET /v1/me`. Without `ownKeyId` it can label a sole owner, but only `ownKeyId` marks "This app" and takes away Stop.

Another device of the owner's gets in with an owner key of its own: `POST /v1/keys` with `{"access": "owner", "holder": "Mira's iPhone"}`, or a command on the server's machine that calls `store.MakeOwnerKey`, shows it once, and it is typed on that device's first screen. No screen of the kit makes one yet, but each stands under Who has access, where it can be stopped.

The tables are brought up to date at the start. An older version can still open the database: to it a new write key is one that may change nothing. A request that was waiting is over.

A server with this kit still answers `GET /v1/requests`, with an empty list, so that an app from before goes on. `POST /v1/connect` is 410 and says where to read how it is now. An app from before has no way to hand over a key, so bring both up to date together.

## 2. Take all three packages

`@companion/ui`, `@companion/desktop` and `@companion/lint` have to be the same release, and the frame and the connection come together: the shell has no place left for what the old discovery offered. This no longer compiles, and is put right in the steps after:

- `DesktopProxy` takes `connection` in place of `keychain`, `ownerTokenAccount`, `getUpstreamBase`, `fetchImpl` and `onAuthError`. The type `FetchLike` is gone.
- `HubSupervisor` is gone with `parseEnvFile`, `resolveSecretFiles`, `buildProcessEnv` and `probePort`. Declare `ProcessSpawner` in the app if needed.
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
- **"This Mac" is only what the app runs here itself**, as a way in. `localhost` and `127.0.0.1` go by what the server there calls itself, or by the address: a tunnel leads from there to another computer.
- **macOS may keep the app from the local network.** The app's Info.plist needs `NSLocalNetworkUsageDescription`, and `NSBonjourServices` with its Bonjour type. Leave the words and the way to System Settings to the kit: `FirstScreen` and the shell have both, and an app that has them already gets this without new code. A refused socket (EHOSTUNREACH, EPERM or EACCES on a Mac on a network) or Bonjour's PolicyDenied (-65570) can mean macOS is still asking, so only a refusal that has lasted ten seconds counts as a No, and not while the window is without the focus, since macOS's question may have it. That's a grace period, not a way to read the answer from macOS. The kit checks again while the person chooses, once a second after they pressed "Open System Settings", with every new try of a server that is away, and when the window gets the focus. It goes on by itself when access is on. The steps for System Settings stay for who goes back and forth, and go once the person has stayed in the app's window for ten seconds. With every window closed the search and these checks rest; only the server used last is still tried.
- **A server that doesn't answer isn't taken for a block, or the other way round.** The problem is `blocked` only when the server is on this Mac's network and macOS refuses the app. It is `no-network` when the Mac isn't on one, and `no-answer` otherwise.
- **The very first search waits for a press** on "Find my server" (`search: "before"`), so that macOS asks after it. Who has a server from before, or has searched once, sees no new step. A server on this same Mac needs no permission: `http://localhost` with the app's usual port is asked with `check` meanwhile, and stands above the button if it is there. Its name is only known after the search.
- **Local Network is about the network this Mac is on.** That goes by the Mac's own IPv4 and IPv6 addresses, without those of a VPN. A server on another network at home, behind the router, still "doesn't answer" when it is macOS that keeps the app from it: whether macOS blocks those isn't known.
- **A server that is gone is noticed without the app asking**: after 15 seconds without a word from it the connection asks `check`. So "Live" is wrong for 20 seconds at most, also while an app only waits for events. That is no reading, so `answeredAt` stays as it was.
- **A 401 reaches the app as it is**, and the request is not sent again. The connection then asks `check` once with the same key. Only when that is refused does the key go and the screen ask for another. After a check, 401s lead to the next one 30 seconds later at the earliest, so a route that always says 401 costs no more than that. `check` has to ask for something that every key the app takes may read, or a good key is forgotten.
- **Only a good answer counts as read** (2xx or 304), for "read 2 min ago". 502, 503 and 504 reach the app as they are and have the server looked at too, as a 401 does.
- **Back to a server that was away** says that it is away until it has answered. So `view().at` can be "away" with `trying` right after "Back".
- **An address that was kept goes by the rule for one that is typed.** A slash or a path at the end is fine. Plain http to somewhere outside the network, a name and password in the address, or something that isn't one is not opened, and nothing is sent to it. The person sees which address it was and why, in the field where it can be corrected. What was kept stays until something else has worked.
- **A key from `before` only fills a gap.** One that is kept under the address already, or that has worked since, wins.

## 4. The window

The window's page hears the view and sends back what the person does.

- **With RPC**: `connection.watch((view) => rpc.proxy.send.connection(view))`, one request that calls `connection.act` and answers at once, since what comes of it is in the next view, and one that returns `connection.view()` for a window that has just opened.
- **Behind the proxy**: `new DesktopProxy({ connection, customRoutes: { routes: { [CONNECTION_PATH]: connectionRoute(connection) } } })`. The page listens with `new EventSource("/_desktop/connection")` and posts actions, as JSON, to the same path.

The view has `permission`, and the actions are `find`, `look`, `look-away`, `open-settings` and `show-in-finder` too. A bridge that lets through only the actions or fields it knows has to know these.

Then this is all of it. `app`, `view` and `onAction` go to the first screen and to `shellConnection`, which makes the shell's `connection` from them:

```tsx
import { AppShell, FirstScreen, SettingsShell, shellConnection, When } from "@companion/ui";

const opening = { app: "Notes", view, onAction: act };
const connection = { ...shellConnection(opening), readOnly, latencyMs };

<FirstScreen {...opening} mark={mark} keyHint="Where a person gets a key, if not in the app on another device.">
  <AppShell
    desktopChrome
    brand={{ name: "Notes", mark, open: whatIsOpenIfThereCanBeMoreThanOne }}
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
- Since 0.5.3, an app that asks for a password can add `secretLabel: "Password"` to `opening` so `FirstScreen` and `shellConnection` use the same words. Set `keyHint` on `FirstScreen` to explain where to get it. In a browser, set `connection.secretLabel` for the refusal in the shell and Settings. Omit the label to keep "Access key". Only the wording changes; the action is still `"key"`.
- **A refused key** takes the whole app off the screen, and the first screen asks for another. The app has nothing to do for it. `state: "unauthorized"`, with which the shell itself hides what was read, is only for an app in a browser.
- **While another server is chosen** the app is still there, out of sight, and "Back" returns to it as it was. The kit's dialogs, search and keys are off then. A listener of the app's own on `window` or `document` asks `useOutOfSight()` first, and one for Escape also leaves an event alone that is `defaultPrevented`.
- The window: `buildMainWindowOptions` alone. Take `trafficLightOffset` out of the app's config: the kit's `{ x: 10, y: 4 }` puts the Mac's three buttons in the middle of the lane. `sandbox: false` beside those options goes too: it is in them, and why it matters stands beside it in the kit's `window.ts`.

### From 0.5.6 to 0.5.7

- **Update `@companion/desktop` and `@companion/ui` together.** With only the first, a fresh start shows "No Notes found yet. Still looking." and nothing to start the search with.
- **A fresh start on macOS 15 and later waits at "Find my server".** Nothing is searched before the action `find`. A test that starts with an empty store and expects a search sends `find` first, or brings `localNetwork: { asks: false }`.
- **Hand on the third argument of `search`** where the app wraps it: `search: (hints, heard, refused) => discovery.search(hints, heard, refused)`. With only two it still works, but a block is noticed only at the end of a search and not during it.
- **Changed words.** On the list, a block is now titled "macOS blocks Notes", with "macOS doesn't let Notes look for servers on your network." A saved server that macOS blocks says "macOS blocks Notes" in place of "Can't reach". A test that compares these needs the new ones.
- `Problem` has `blocked` and `no-network` too. An app with words of its own for each problem, such as a command line, needs two more.
- An app that draws `AppShell` without `FirstScreen` has nothing to do: `shellConnection` gives the shell what it needs. One that makes `connection` itself from a view of `createConnection` passes `onWindowFocus: (has) => act({ do: has ? "look" : "look-away" })`.

### Permissions of macOS

**The guide beside System Settings.** The app's own window is easily hidden behind System Settings, so a small one stays on top with the steps, until access is on. It never takes the focus. Once it was closed, by the person or with `guide.close()`, only another press on "Open System Settings" brings it back. It stands at the right edge of the screen, since macOS tells only native code where System Settings is. In the main process:

```ts
import { createSettingsGuide } from "@companion/desktop/permissions";

const guide = createSettingsGuide({
  app: "Notes",
  url: () => "views://guide/index.html", // Or an address from the proxy, with `proxyOrigin`.
  open: (options) => new BrowserWindow({ ...options, rpc: guideRpc }),
  screen: Screen,
});
connection.watch((view) => guide.show(view.permission));
// The main window's native focus and blur, both: macOS WKWebView can miss `window.focus` after the guide was active.
mainWindow.on("focus", () => connection.focus(true));
mainWindow.on("blur", () => connection.focus(false));
// When the main window closes, and when quitting: guide.close();
```

Electrobun's `BrowserWindow` already accepts the first mouse click in an inactive window (`acceptsFirstMouse:` returns `YES`), so one click on "Show in Finder" works without taking focus from System Settings when the guide opens. An app that hosts the guide in its own native window or panel with a `WKWebView` must override `acceptsFirstMouse:` to return `YES` as well, or the first click only activates the window.

The page at that address hears the same view and sends the same actions as the main window's, and has only this in it:

```tsx
<SettingsGuide app="Notes" subject={{ name: "Notes", icon: mark }} view={view?.permission ?? null} onAction={act} />
```

**Full Disk Access**, or Local Network in an app without `createConnection`, is a permission of its own:

```ts
import { createPermission } from "@companion/desktop/permissions";

const disk = createPermission({
  id: "full-disk-access",
  subject: { name: "Notes Collector", path: "/Applications/Notes Collector.app" }, // As it stands in the list.
  parts: [{ id: "messages", label: "Messages", file: messagesDatabase }], // Files that prove it. They are opened, not read.
  asked: settings.askedForDisk, // Remembered by the app, once the person pressed the button.
  restart: relaunch, // Only if the app can.
});
const off = disk.watch((view) => (send(view), guide.show(view))); // Nothing is checked while nobody listens.
// The main window's focus and blur, both: disk.focus(true) and disk.focus(false). Quitting: disk.close().
```

`<PermissionCard app mark view words onAction={disk.act} />` draws every state. `words` say why, what it opens and what works without it. Put the card away on `{ do: "later" }`. The checks are those of the program that runs them: when a helper needs the access and not the app, the helper checks and `read` hands over what it found: a state, or `{ state, parts }` to say which parts are on. An app with both permissions gives each a guide of its own.

The same app in a browser has no `FirstScreen` and makes `connection` itself, from its own requests: `unknown` while the first answer is awaited, `reconnecting` while it tries again by itself (no strip), `offline` once it did not work, `unauthorized` once the server refused the key. Where nothing has been read yet the page is an `EmptyState` with one sentence: "There is nothing to show until basil answers for the first time." Somebody who hasn't signed in yet gets the app's own sign-in page, without the shell.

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
| `railActions`, `footerExtra`, `collapsibleRail`, `forceMobile` | Gone. Use the page or a Settings pane for app-specific actions |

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
  app="Notes"
  connection={connection} // The same object again. While it isn't live, nothing can be changed.
  data={data}
  // Both optional since 0.5.2. Only offer creation to the owner.
  captions={{ read: "Views notes", write: "Edits project notes" }}
  onCreateProject={async ({ id, name }) => {
    const { project } = await post("/v1/projects", { id, name });
    void readAgain();
    return project;
  }}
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
- Keep `key` on each agent row. It is the id used for replacement warnings, not the secret from `POST /v1/keys`. No server change is needed for a server already returning it.
- The page doesn't remove projects. An app that has them does that where it shows them.

## Compatibility during migration

- Where a server runs on the same machine, read its owner key file locally. Do not forward that key to another address. If a saved password has no reliable association with a server, ask for it again.
- Where a desktop window shows pages served by the app's server, keep the first screen bundled locally. Replace the server page when the connection closes or its `turn` changes. Do not let untrusted content run scripts in the window.
- Move filters and totals onto the page, put actions in Settings or the command palette, and remove duplicate shell shortcuts and connection messages.

Existing clients may still use `GET /v1/requests`, `POST /v1/connect`, `discover`, `formatLocation`, `createSyncKeychainStore`, `getToken`, `setToken`, `deleteToken` or `lastServerUrl` in `DesktopSettings`. Keep these in place until those clients have moved.
