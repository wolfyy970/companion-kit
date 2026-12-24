# Access

Who may use an app's server, and how an agent gets in. Every app that keeps to this can be set up by an agent that has never seen it, with one tap from its owner. A server may be written in anything: `access-check` tests it from outside.

## Keys

| Access | Key | May |
|---|---|---|
| `read` | `<prefix>_ro_` | See everything. Change nothing |
| `write` | `<prefix>_rw_` | Read, and change what belongs to its own project |
| `owner` | `<prefix>_ow_` | Everything. The only one that makes and removes keys and projects |
| `report` | `<prefix>_ing_` | Send readings about one thing. See nothing |

After the prefix come 48 random hex digits. A server keeps only a key's SHA-256, never shows a key again, and never prints one. A key is sent as `Authorization: Bearer <key>` and nowhere else. It stops at the next call after it is replaced or removed.

A call may be under way when its key is stopped. It gives nothing out after that: no key is made or replaced, no request is allowed, and no report key is asked for. So look the key up again in the same step that gives something out. For a key from before this, that is up to the app.

## Whose it is

Things belong to a project or to the owner. A refusal to change another's thing says whose it is. A read or write key belongs to its project and stops when the project is removed. A report key has no project of its own: it goes with the thing it reports on, wherever that is moved, and stops when the thing is removed.

What a project added for itself goes with it. What the owner gave it is the owner's again.

A project is the one that was added then, not whichever has its id now. One that comes under the id of another that is gone has none of its keys and none of its requests, however the other went. What ended with a project stays ended, even if the server's clock is put back.

From the moment the owner removes a project until it is gone, nothing is given out for its id: no key is made or collected, no request is taken or allowed, and no project is added under it. If the server can't finish, the project is still listed, without its keys, and can be removed again.

A project's id is a lower-case letter or digit, then up to 63 lower-case letters, digits, dots, hyphens or underscores. Its name is 1 to 80 characters in any alphabet, on one line, with nothing in it that can't be seen or that reorders the words around it. The owner goes by the name, so a name that a person could take for another project's is refused: compare what is left after Unicode's list of lookalikes (UTS #39), without regard to capitals.

Keys an app gave out before this keep exactly the powers they had. They are listed as `older`, with what they `can` do in words, and with their project if they have one. One that is none of the four has an empty `access` and opens none of the calls here but `GET /v1/me`. Projects from before keep the names their owner knows them by.

## Asking for a key

No key is needed for these two calls, so they are guarded in other ways:

- They are for programs. A request with an `Origin` or `Sec-Fetch-Site` header comes from a web page and is 403, even from a page that seems to be the server's own: any site can point its name at the server. Programs may use whatever name or address leads to the server.
- Unless the owner has said otherwise, a request that came through a proxy is 403. It has one of the headers `Forwarded`, `X-Forwarded-For`, `X-Real-Ip` or `CF-Connecting-IP`.
- One address may have a few requests waiting, at least five and at most ten, and then gets 429. A refused one counts with them for ten minutes at most, so that nobody is asked the same over and over, and an honest agent can soon ask again. An address that guesses gets 429, after twenty wrong requests at most. Count each address by itself, in IPv6 too: every machine in a home may share a /64, and none may use up what its neighbours have.
- A machine can have many addresses, so counting them is not enough. The owner's list is short, and a request that comes when it is full takes the place of another: one from the network with the most waiting, and there one that nobody has come back for. The owner is not told of those. An honest request, which somebody comes back for, keeps its place.
- What a proxy says about the caller can be made up by anybody who gets past the proxy. It may only set callers apart who come from the same place.

`POST /v1/connect` with `{"project", "name", "access", "holder"}`. `access` is `read`, `write` or `owner`; an owner has no project. `holder` says who is asking and where. The answer is `{"request", "phrase", "expires_in", "interval"}`. `request` is a secret that collects the key. The asker tells the owner the `phrase`, and the owner compares it with the one their app shows.

`POST /v1/connect/key` with `{"request"}`, no more often than every `interval` seconds. The answer is `{"key", "access", "project"}`, once, or the key alone for `Accept: text/plain`. Until then it is 400 with one of the words from RFC 8628: `authorization_pending`, `slow_down`, `access_denied`, `expired_token`.

A request runs out after `expires_in` seconds, which is a day: the owner may be away. Allowing it gives as long again to collect the key. After that it is `expired_token`, the owner is not shown it, and it can't be allowed.

Allowing a request for a new project adds the project. It is only for the project the owner saw: once a project is added, in whichever way, every other request waiting for that id is over, and its asker hears `expired_token`. They can ask again, and the owner is then shown the project that is there. An owner may allow `write` as `read`, never the other way. Only an owner can allow another owner. The first owner is allowed on the server's own machine.

When a project's agent sets up something that reports for itself, the tool answers with `report_key_request`: a request that is allowed already, for a key that reports on that one thing. It runs out after ten minutes. The machine the thing runs on collects it, so the key passes through nobody's hands.

## Calls

Errors are `{"error": text}`: 401 for no key or one that doesn't work, 403 for a key that may not do that, 404, 409, 429. Lists are JSON arrays.

| Call | For | Does |
|---|---|---|
| `GET /v1/me` | any key | `{"id", "access", "project", "holder", "subject"}` |
| `GET /v1/connect` | any key that sees | `{"address"}`, where agents on other machines reach the server |
| `GET /v1/projects` | any key that sees | `[{"id", "name", "added_at"}]` |
| `POST /v1/projects` | owner | Adds `{"id", "name"}` |
| `DELETE /v1/projects/{id}` | owner | Stops its keys. The app lets go of its things. Asking, adding, making a key or removing it once more is 409 until that is done |
| `GET /v1/requests` | owner | Who is waiting, with their phrases |
| `POST /v1/requests/{id}` | owner | `{"allow": true}`, `{"allow": true, "access": "read"}` or `{"allow": false}` |
| `GET /v1/keys` | owner | Who holds which key, and when it was last used |
| `POST /v1/keys` | owner | Makes one from `{"access", "project", "holder"}`. The answer has `id` and `key` |
| `POST /v1/keys/{id}/replace` | owner | A new key for the same holder. The old one stops |
| `DELETE /v1/keys/{id}` | owner | Stops it. The last owner key can't be removed |

What the owner sees comes from these two lists, so every field counts. Leave out one that is empty or false. Times are RFC 3339.

| `GET /v1/requests` | |
|---|---|
| `id` | What to answer it by |
| `phrase` | The one the asker was given |
| `access` | What was asked for: `read`, `write` or `owner` |
| `project` | The project's id. Empty for an owner |
| `project_name` | Its name: the owner's for a project that is there, whatever the asker says |
| `new_project` | `true` when allowing it adds the project |
| `same_name` | `true` when another project that is there has this name, or one a person could take for it. The owner is then shown the id beside the name. Only projects from before this can |
| `holder` | Who says they are asking |
| `asked_at`, `expires_at` | |

| `GET /v1/keys` | |
|---|---|
| `id` | What to replace or remove it by. Never any part of the key |
| `access` | `read`, `write`, `owner` or `report`. Empty for an older key that is none of them |
| `project` | Whose it is now. For a report key, whose the thing is now. Empty for the owner |
| `holder` | Who has it |
| `subject` | The id of the one thing a report key reports on |
| `made_at`, `made_by` | |
| `last_used_at` | Left out until it has been used |
| `older`, `can` | For a key from before: `true`, and what it can do in words |

Every key that works is in the list.

A request from another web page is refused with 403.

## Tools

`POST /mcp` is MCP over Streamable HTTP, without sessions. `tools/list` offers a key only what it may use. A tool with `readOnlyHint: true` changes nothing, and every key that sees may use it. Any other tool needs a write key, and changes only what belongs to its project. Calling one without is 403 with the JSON-RPC error `-32003`. A caller that leaves out `Accept` or the handshake is answered too, in JSON.

`GET /llms.txt` needs no key. It says what the app does, how to ask for a key, and how to use it. It has to be enough on its own.

## Checking a server

    go run github.com/wolfyy970/companion-kit/go/cmd/access-check@latest profile.json

The profile says how to start the server and which tools read, make and remove one of its things: see `Profile` in `go/accesscheck`. Whatever the server doesn't have yet has to be named in `without`; anything else that is missing fails. Every tool that changes something has to be in the profile, or it fails too. The whole check takes about ten minutes, to see a report key run out that nobody collects. `-quick` leaves that out, and says so.

It can't see everything. It doesn't wait a day to see a request run out, and says so: test that with a clock you can move. It has one address, so test there what neighbours can do to each other. That a report key follows a thing that is moved, and that what the owner gave comes back, depend on calls each app has of its own: test those there. It sees neither what is asked for while a project is being removed, nor a key that is stopped while its call is under way, nor a clock that is put back, so test those there too.

## Not here yet

Machines that join a project and keep themselves up to date.
