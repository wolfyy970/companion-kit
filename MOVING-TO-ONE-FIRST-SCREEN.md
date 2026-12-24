# Moving an app to the kit's first screen

`createConnection` (`@companion/desktop/connection`) finds, opens and comes back to a server. `FirstScreen`
(`@companion/ui`) draws it. Checked against `origin/main` of the four apps on December 24, 2026; nothing was run in them.

## The same in every app

Bun side:

```ts
const discovery = createLanDiscovery({ service, defaultPort, wellKnownPath, bonjourType, mdnsHosts, ... })
const connection = createConnection({
  defaultPort,
  store: settingsStore(stateDir),
  keys: keychainKeys(createKeychainStore(config)),
  search: discovery.search,
  check: async (ask) => looksRight(await ask("/a/path/the/server/guards")),
  before: async () => whatTheAppKeptUntilNow,
})
void connection.start()
```

Every request to the server is `connection.fetch(path, init)`. When `view().open` goes, or its `turn` changes, drop what
the app keeps in memory. Quit with `await connection.close()`.

Window: `<FirstScreen app mark view onAction>{the app}</FirstScreen>`. The app fills the room it is given: its outermost
`height: 100vh` becomes `100%` (Clearway, Watchtower). "Change server" in Settings is
`{ do: "choose" }`, "Sign out" is `{ do: "sign-out" }`.

- **With RPC:** `connection.watch((view) => rpc.proxy.send.connection(view))`, one request that calls `connection.act`
  and answers at once, since what comes of it is in the next view, and one that returns `connection.view()` for a window that has just opened.
- **Behind the proxy:** `new DesktopProxy({ connection, customRoutes: { routes: { [CONNECTION_PATH]: connectionRoute(connection) } } })`.
  The window listens with `new EventSource("/_desktop/connection")` and posts actions, as JSON, to the same path.

`before` is asked only until the connection has saved something of its own. From then on the old fields and the old key
are never read, so an old key can't reach a server chosen later. They stay where they are: going back to the version
before still works.

What holds in every app, so none has to see to it:

- **A row is one address.** Its name is what that address answered, it shows where a key would go, and a key typed there
  goes there and nowhere else. A server with two names is two rows, each with a key of its own. A bare number or
  localhost is left out while a name on the list leads to the same number and port, unless it was used last or has a key.
- **A 401 reaches the app as it is**, and the request is not sent again. The connection then asks `check` once with the
  same key. Only when that is refused does the key go and the screen ask for another. After a check, 401s lead to the
  next one 30 seconds later at the earliest, so a route that always says 401 costs no more than that. `check` has to ask
  for something that every key the app takes may read, or a good key is forgotten.
- **An address that was kept goes by the rule for one that is typed.** A slash or a path at the end is fine. Plain http
  to somewhere outside the network, a name and password in the address, or something that isn't one is not opened, and
  nothing is sent to it. The person sees which address it was and why, in the field where it can be corrected. What was
  kept stays until something else has worked.
- **A key from `before` only fills a gap.** One that is kept under the address already, or that has worked since, wins.

## Atlas

- **Deletes:** from `atlas-service.ts` the session, discovery, sign-in, sign-out, switching, offers and `request`;
  `shared/signin.ts`, `desktop/SignIn.tsx`, `server-view.ts` but for `agentUrl`; the offer to switch in `Shell.tsx`, and the `ConnectionBanner` in `App.tsx`.
- **Passes in:** `check`: `/v1/projects` is an array. That is a 200 for a read key too, so a read key now opens the app,
  and only the owner's actions are refused. When the server has `GET /v1/me`, return "too-little" for less than owner.
  `keys`: the Keychain under the bare address, as today, and for a localhost address the file `~/.atlas/owner-key`
  first, read each time and never saved or deleted. A new key in that file is then picked up as it is now.
- **Carries over:** `serverUrl`. If that is this Mac (`isThisMachine`) and the owner key file is there, it has to become
  `http://localhost:PORT`: that is where the file's key is sent today, and without it the person is signed out.

## Clearway

- **Deletes:** the same parts of `board-service.ts` and `board-client.ts`'s errors about reaching the board;
  `shared/signin.ts`, `SignIn.tsx`, `server-view.ts`, and the `ConnectionBanner` in `App.tsx`. `BOARD_FALLBACK_URL` stays, as a `hintUrls` entry: it is listed
  and no longer opened by itself.
- **Passes in:** `authorization: (key) => "Basic " + btoa("desktop:" + key)`. `check`: `/api/board` has a `queued` array.
  "Board password" becomes "access key" everywhere.
- **Carries over:** since v0.4.2 a password is kept under the address it was entered for, which is where `keychainKeys`
  looks, so those need nothing. `before` gives `serverUrl` (also from the `ci-board-desktop` folder, which `loadSettings`
  reads). The one password from before that, `board-password` (also from the `dev.betabeta.ci-board` service), goes along
  as its key only when `sharedPasswordServer` is that address. When the setting isn't there at all, v0.4.2 never ran, and
  `serverUrl` counts as that server, as v0.4.2 has it.
- **Can't be put right:** before v0.4.2 a server was saved when it was picked, before the password had worked there. For
  someone who comes from such a version and did that last, the old password is sent to that server once, as v0.4.2 does.
  From v0.4.2 on, a server is only saved with a password that is its own.

## Watchtower

- **Deletes:** `DesktopWelcome.tsx` up to its two later steps, `joinRemoteHub`, `switch-offer.ts` and its routes, the
  `join-remote`, `setup-local` and `sign-out` routes, `mode` and `hubUrl` in `state.json`, `refreshDiscovery` and
  `adoptDiscoveredServer`. `validateHubUrl` goes: the kit decides what may be typed. `SummaryPoller` and the
  notification stream keep running and use `connection.fetch` in place of an address and a token.
- **Passes in:** `check`: `/v1/summary` has a `headline`. One way in, "Use this Mac": `has` is `watchtower.db` being
  there, `open` is `ensureRunningForSavedState` or `setupLocalMac` and gives back `localHubUrl` and its token, `close` is
  `stopAll`. "Watch this Mac" and "Connect a phone" stay the app's own steps, after it is open.
- **Carries over:** `mode: "remote"`: `hubUrl` with `owner-token`. `mode: "local"`: `{ way: "mac" }`. The local hub's token
  needs an entry of its own, such as `this-mac-token`: in local mode copy `owner-token` there first. In remote mode
  `owner-token` is the other hub's and must not be used for this Mac.
- **Also:** the command line writes `state.json` and `owner-token` itself in `join-remote`. It has to use
  `settingsStore` and `keychainKeys`, or the app won't notice.

## MailKit

- **Deletes:** `connection.ts`, `server-check.ts`, `server-url.ts`, `serverRows`, the page, styles and script in
  `welcome-page.ts`, the connect, discover, setup and disconnect routes, and most of `proxy.ts`: handing on packed pages,
  the timeout and the per-server key are the kit's now. `SCREEN_CSP` and `hasPage` stay.
- **Passes in:** `check`: `/api/mailkit/admin/me` is an object, or it is null and the discovery document names `mailkit`.
  `account`: `server-key:ADDRESS`, as today. `keyHint`: "Ask whoever runs it for one." Two ways in. "Use this Mac":
  `ThisMac`, with `hasData`. "Open a product's data": `Product`; `existing` means the remembered file, otherwise `open`
  shows the file dialog and gives null when it is closed. What they say while they work goes to `say`, what they ask to
  `ask`, and what went wrong is thrown.
- **Carries over:** `productFile` and `productAgreed`: `{ way: "product" }`, and the app keeps both fields. `useThisMac`:
  `{ way: "mac" }`. `lastServerUrl`: that server, with its key from `server-key:ADDRESS`, else from the older `owner-token`.
- **Differs:** its screens come from the server, so there is nothing for `FirstScreen` to wrap. The app bundles a small
  page with it, shows that at `/` while nothing is open, and loads `/` again when `open` comes or goes. While the
  server is away the screens stay as they are and say so themselves, as now.

## What the kit changed under them

An app meets these when it takes the new version, and not before:

- `DesktopProxy` takes `connection` in place of `keychain`, `ownerTokenAccount`, `getUpstreamBase`, `fetchImpl` and
  `onAuthError` (Watchtower, MailKit). The type `FetchLike` is gone (MailKit).
- `HubSupervisor` is gone with `parseEnvFile`, `resolveSecretFiles`, `buildProcessEnv` and `probePort`. No app runs it.
  Watchtower imports its type `ProcessSpawner` and has to write that line itself.
- `discover` leaves out a bare number or localhost by the rule above, and no longer joins two names of one server: they
  are two entries.
- `DiscoveredServer.host`, `ip` and `port` are those of the address that answered. `probe` stays at the address it was
  given. `etag` is gone.

Kept until the last of the four has moved, then to be deleted: `discover`, `switchOffer`, `formatLocation`,
`createSyncKeychainStore` (Atlas, Clearway), `getToken`, `setToken` and `deleteToken`, and `lastServerUrl` in
`DesktopSettings` (MailKit). `ConnectionBanner` in `@companion/ui` is used by Atlas and Clearway and has no use once
`FirstScreen` puts its own strip over an app whose server is away.
