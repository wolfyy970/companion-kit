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

Every key but an owner's belongs to a project. A project's id is a lower-case letter or digit, then up to 63 lower-case letters, digits, dots, hyphens or underscores. Things belong to a project or to the owner. A refusal to change another's thing says whose it is.

Keys an app gave out before this keep working with the powers they had. They are listed as `older`, with what they `can` do in words.

## Asking for a key

No key is needed for these two calls. A server gives keys out only to callers who reach it directly, unless its owner says otherwise, and slows down an address that keeps guessing.

`POST /v1/connect` with `{"project", "name", "access", "holder"}`. `access` is `read`, `write` or `owner`; an owner has no project. `holder` says who is asking and where. The answer is `{"request", "phrase", "expires_in", "interval"}`. `request` is a secret that collects the key. The asker tells the owner the `phrase`, and the owner compares it with the one their app shows.

`POST /v1/connect/key` with `{"request"}`, every `interval` seconds. The answer is `{"key", "access", "project"}`, once, or the key alone for `Accept: text/plain`. Until then it is 400 with one of the words from RFC 8628: `authorization_pending`, `slow_down`, `access_denied`, `expired_token`.

Allowing a request for a new project adds the project. An owner may allow `write` as `read`, never the other way. Only an owner can allow another owner. The first owner is allowed on the server's own machine.

When a project's agent sets up something that reports for itself, the tool answers with `report_key_request`: a request that is allowed already, for a key that reports on that one thing. The machine the thing runs on collects it, so the key passes through nobody's hands.

## Calls

Errors are `{"error": text}`: 401 for no key or one that doesn't work, 403 for a key that may not do that, 404, 409, 429. Lists are JSON arrays.

| Call | For | Does |
|---|---|---|
| `GET /v1/me` | any key | `{"id", "access", "project", "holder", "subject"}` |
| `GET /v1/connect` | any key that sees | `{"address"}`, where agents on other machines reach the server |
| `GET /v1/projects` | any key that sees | `[{"id", "name", "added_at"}]` |
| `POST /v1/projects` | owner | Adds `{"id", "name"}` |
| `DELETE /v1/projects/{id}` | owner | Stops its keys. The app lets go of its things |
| `GET /v1/requests` | owner | Who is waiting, with their phrases |
| `POST /v1/requests/{id}` | owner | `{"allow": true}`, `{"allow": true, "access": "read"}` or `{"allow": false}` |
| `GET /v1/keys` | owner | Who holds which key, and when it was last used |
| `POST /v1/keys` | owner | Makes one from `{"access", "project", "holder"}`. The answer has `id` and `key` |
| `POST /v1/keys/{id}/replace` | owner | A new key for the same holder. The old one stops |
| `DELETE /v1/keys/{id}` | owner | Stops it. The last owner key can't be removed |

A request from another web page is refused with 403.

## Tools

`POST /mcp` is MCP over Streamable HTTP, without sessions. `tools/list` offers a key only what it may use. A tool with `readOnlyHint: true` changes nothing, and every key that sees may use it. Any other tool needs a write key, and changes only what belongs to its project. Calling one without is 403 with the JSON-RPC error `-32003`. A caller that leaves out `Accept` or the handshake is answered too, in JSON.

`GET /llms.txt` needs no key. It says what the app does, how to ask for a key, and how to use it. It has to be enough on its own.

## Checking a server

    go run github.com/wolfyy970/companion-kit/go/cmd/access-check@latest profile.json

The profile says how to start the server and which tools read, make and remove one of its things: see `Profile` in `go/accesscheck`. Whatever the server doesn't have yet has to be named in `without`; anything else that is missing fails.

## Not here yet

Machines that join a project and keep themselves up to date.
