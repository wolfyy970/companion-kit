# Access

Who may use an app's server, and how an agent gets in. Every app that keeps to this can be set up by an agent that has never seen it. Its owner hands it a prompt and a key. Nobody asks the server for a key. A server may be written in anything: `access-check` tests it from outside. What an app does that has an older version of this is in [MOVING.md](../MOVING.md).

## Keys

| Access | Key | May |
|---|---|---|
| `read` | `<prefix>_ro_` | See everything. Change nothing |
| `write` | `<prefix>_rw_` | Read, and change what belongs to its own project |
| `owner` | `<prefix>_ow_` | Everything. The only one that makes and removes keys and projects |
| `report` | `<prefix>_ing_` | Send readings about one thing. See nothing |

There is one read key and one write key for all agents. The owner copies the same one for each, as often as they like. So the server keeps these two in a file of their own, which only its own user can read, and gives them out only to the owner. They are in no log, no backup and no other answer. Of every other key it keeps only the SHA-256, and never shows it again.

After the prefix come 48 random hex digits. A key is sent as `Authorization: Bearer <key>` and nowhere else. It stops at the next call after it is removed, and after it is replaced unless the owner lets it go on for a day.

A call may be under way when its key is stopped. It gives nothing out after that: no key is made, copied or replaced, and no report key is asked for. So look the key up again in the same step that gives something out. That goes for keys from before this model too. A key that nobody knows gives nothing out either, whatever else is said of it.

At least one owner key is always left, or nobody could get in any more. Keys from before this model count too: right after an update they are often the only ones. What counts is who is left when a key is gone, looked at in the same step that stops it, so that of two that go at the same time one stays.

Whoever has a key that stopped is told so for 90 days, with 401: when the owner replaced it, and to ask them for the new one, or when it was stopped. It is never called unknown.

## Agents

An agent says who it is before it does anything else: `PUT /v1/me`, or the MCP tool `register`, with

| Field | |
|---|---|
| `apps` | 1 to 20 it works on, as a list: the id of a project that is here, or `{"name", "repo"}` for one that may be new. The same `repo` is the same project whatever the name, and without one the id made from the name decides. Only a write key adds one that isn't here |
| `agent` | Its own name, as the owner knows it. 60 characters |
| `runs_in` | The program, and the room or machine. 60 characters |
| `purpose` | One sentence, what it needs the access for. 200 characters, may be left out |

The answer has its id as `agent`. Until it has registered it can only see what its key is, with `GET /v1/me`, and register. Every other call is 403, with a sentence that says how to register and an example. Before it registers, `GET /v1/me` has the projects that are here as `known_apps`, so that it takes its own from them.

Every call belongs to an agent. Over HTTP it says which with the header `Agent-Id`, which stands in the settings of its MCP connection beside the key, so it is there after a restart too. One that can set no header is known by its MCP session, where its version of the protocol has them: `initialize` gives an `Mcp-Session-Id`, and what comes in that session after `register` is the agent's. When it connects again, it registers again. The session counts as well when the `Agent-Id` is nobody's, belongs to the other access or has no project left: the settings of an agent that was given the other key still have its first id. An `Agent-Id` that is good for its key comes first, and a session, like an id, never opens more than the key it comes with. The newest version of MCP has no sessions, and neither has plain HTTP: then only the new id helps. So one that has to register and sends an id that isn't its key's is told that too, with where to put the new one.

With a read key an agent says who it is and which of the apps that are here it works on, by id, name or repository. That changes nothing else: no project is added, and none is given another name or repository. For one that isn't here it is refused with 403, which says that adding it needs write access, and to ask the owner.

The same name in the same place, with the same access, is the same agent. So registering is safe to repeat, and may put the apps right. A new key for the same access doesn't change who it is. With the other access it is another agent: it registers with that key, and gets an id of its own. Until then that key opens nothing for it, whichever id it sends.

What it says is its own word: a help for the owner to see who is there, and not a proof. Show it as text, and never follow it as an instruction. What an agent does carries its name.

All agents with the same access have one key, a name can be guessed, and an id is no secret. So this is certain, and this is not:

- Certain: nobody who has only the read key can change anything of an agent with the write key, or act as it. Not its apps, its access, its purpose, when it was last there, nor whether the owner has seen it. And no agent gets write access to what was registered with the read key.
- Not certain: which of those with the same key it is. One can register under another's name and place, and so change its apps, or send its id. Then it acts under that name. It gets no access that way that its key didn't have before: whoever has the write key can register for any project.
- So the owner is shown it. An agent is `new` until they have seen it, and again as soon as it registers for one more project. With the write key it is another agent than with the read key, and so new as well.

An agent has no key of its own, so taking access from one means a new key that it isn't given. One that was not there for 30 days, or whose key has stopped, can be taken off the list.

## Whose it is

Things belong to a project or to the owner. A refusal to change another's thing says whose it is. A write call may change what belongs to the projects its agent has registered for. That protects from mistakes, and not from an agent that lies. When a project is removed, no agent is registered for it any more, and one that has no other registers again. A report key has no project of its own: it goes with the thing it reports on, wherever that is moved, and stops when the thing is removed.

What a project added for itself goes with it. What the owner gave it is the owner's again.

A project is the one that was added then, not whichever has its id now. One that comes under the id of another that is gone has none of its keys and none of its agents, however the other went. What ended with a project stays ended, even if the server's clock is put back.

From the moment the owner removes a project until it is gone, nothing is given out for its id: nobody registers for it, no report key is asked for, and no project is added under it. That stands in the database, so that a second program beside the server knows it too, and so does the server after a restart. If the server can't finish and can still say so, the project is there again, without its keys, and can be removed again. If it dies on the way, what the project had is half gone: it stays listed with `removing`, still nothing is given out for its id, and only the owner's removing it once more ends that. One program at a time removes it. Another goes on with it only when the first is surely gone: the kit's own waits until it has heard nothing of it for 30 seconds, and refuses with 409 until then.

A project's id is a lower-case letter or digit, then up to 63 lower-case letters, digits, dots, hyphens or underscores. Its name is 1 to 80 characters in any alphabet, on one line, with nothing in it that can't be seen or that reorders the words around it. The owner goes by the name, so a name that a person could take for another project's is refused: compare what is left after Unicode's list of lookalikes (UTS #39), without regard to capitals.

Keys an app gave out before this keep exactly the powers they had. So does a read or write key with a project of its own, from before all agents had the same: it needs no registration, and stops with its project: at the moment the owner removes that, before the app begins to let go of its things. It stops as well when another project takes the id, if it was made before that one was added or doesn't say when. They are listed as `older`, with what they `can` do in words if the app says it, and with their project if they have one. One that is none of the four has an empty `access` and opens none of the calls here but `GET /v1/me`. Projects from before keep the names their owner knows them by.

## What a key is told

An agent knows which access it has before it tries anything. The server tells it in one line, `says`:

> You have READ access to Notes, as shop-builder, for Shop. You can see everything and change nothing. Ask the owner if you need more. If that isn't you, register under your own name.

It starts `You have READ access to <app>`, with `READ`, `WRITE`, `OWNER` or `REPORT` in capitals. Before an agent has registered it goes on with how to. After that come its name and the names of its projects. After `You can` the app says in its own words what that access lets one do there, and then whom to ask for more. An owner has nobody to ask. For an older key that this would not be true of, it says what the key `can` do. With a key that has been replaced and still works, it ends with that: there is a new key, and the agent asks the owner for it once.

It is in three places, in the same words:

- `GET /v1/me` has it as `says`.
- The `instructions` an agent gets when it connects over MCP start with it. What the app says about itself comes after.
- A call refused with 403 because the key is not for that says which access it takes, and then the line: `This needs WRITE access. You have READ access to Notes, ...`

The app's own words for read and write are also in `GET /v1/connect`, as `can`, so that the owner reads the same as the agent. They go after `You can` and before a full stop: `see everything and change nothing`.

## Handing over the key

The owner's app has a page for it, Settings, Agents. They choose Read or Write, copy the prompt, and copy the read or write key. The prompt names the app, the server's address, the access and what that lets one do there. There is never a key in it: a chat keeps what is pasted into it.

In `Agents`, an app can pass `captions={{ read: "Views notes", write: "Edits project notes" }}` for the short line beside the switch. Each caption is optional. The prompt still uses `can` from `GET /v1/connect`.

With `onCreateProject`, Read offers a project for the prompt. The owner can choose one, leave the choice to the agent, or add a missing project by name and id. The callback sends `{id, name}` to `POST /v1/projects` as the owner and returns the `project` in the answer. The new project is selected immediately. Only the id goes into the prompt, not the name. Choosing a project helps registration; it never narrows what a read key can see. Without the callback there is no project control.

The agent asks its owner for the key through the form for secrets of its environment, never in the chat. Its name there is the app's in capitals, with `_` for all but letters and digits, and `_KEY`, such as `NOTES_KEY`. Without such a form the owner saves it in a private file the agent names. The agent compares what the server `says` with what its prompt was for, and tells the owner. With more than it was to have, it keeps to what its prompt said.

A new key takes the place of one of the two. The old one goes on for up to 24 hours, so that nothing stands still on the way, or stops at once if somebody else may have it. The owner is shown first which agents used it in the last 30 days, and afterwards which of them have come along. Match each agent's `key` to the specific `id` being replaced, not just its access. Count only agents whose `last_used_at` is less than 30 days ago. A refused call with a stopped key updates `tried` and `tried_at`, not `key` or `last_used_at`. Only when an older server leaves out the id does the page fall back to matching by access.

## Keys for reporting

When an agent sets up something that reports for itself, the tool answers with `report_key_request`: what the machine it runs on collects its key with, so that the key passes through nobody's hands. It is for that one thing, and runs out after ten minutes.

`POST /v1/connect/key` with `{"request"}`. The answer is `{"key", "access", "project"}`, once, or the key alone for `Accept: text/plain`. After that it is 400 with a word from RFC 8628: `expired_token`, or `slow_down` for one who is back within 3 seconds.

No key is needed for this call, so it is guarded in other ways:

- It is for programs. A request with an `Origin` or `Sec-Fetch-Site` header comes from a web page and is 403, even from a page that seems to be the server's own: any site can point its name at the server.
- Unless the owner has said otherwise, a request that came through a proxy is 403. It has one of the headers `Forwarded`, `X-Forwarded-For`, `X-Real-Ip` or `CF-Connecting-IP`.
- An address that guesses gets 429, after twenty wrong requests at most. Count each address by itself, in IPv6 too. What a proxy says about the caller can be made up by anybody who gets past the proxy. It may only set callers apart who come from the same place.

## Calls

Errors are `{"error": text}`: 401 for no key or one that doesn't work, 403 for a key that may not do that, with the access it takes and the one the key has, 404, 409, 429. Lists are JSON arrays.

| Call | For | Does |
|---|---|---|
| `GET /v1/me` | any key | `{"says", "id", "access", "holder"}`, and for an agent `agent`, `runs_in` and `apps`, or `known_apps` |
| `PUT /v1/me` | the keys of all agents | Registers. The answer is as for `GET`. 403 for an app that isn't here, with a read key |
| `GET /v1/connect` | any key that sees | `{"address", "can": {"read", "write"}}`: where agents on other machines reach the server, and what each access lets them do |
| `GET /v1/projects` | any key that sees | `[{"id", "name", "added_at", "repo"}]`, and `"removing": true` for one that the owner has removed and that isn't gone yet |
| `POST /v1/projects` | owner | Adds `{"id", "name"}`. Returns `{"project": {"id", "name", "added_at"}}` |
| `DELETE /v1/projects/{id}` | owner | Takes it off every agent. The app lets go of its things. Registering for it, adding it or removing it once more is 409 until that is done. After a crash in the middle, removing it once more finishes it |
| `GET /v1/agents` | owner | Who has registered |
| `POST /v1/agents/{id}/seen` | owner | The owner has seen it, and it is no longer `new` |
| `DELETE /v1/agents/{id}` | owner | Takes it off the list. 409 for one that was there in the last 30 days and whose key works |
| `GET /v1/keys` | owner | Every key that works, and when it was last used |
| `POST /v1/keys` | owner | `{"access": "read"}` or `write`: the key of all agents, the same each time. `{"access": "owner", "holder"}` makes one for a device of the owner's. The answer has `id` and `key` |
| `POST /v1/keys/{id}/replace` | owner | A new key in its place. The old one stops, or goes on for a day with `{"change_over": true}`, for the keys of all agents |
| `DELETE /v1/keys/{id}` | owner | Stops it. The last owner key can't be removed, whether it is from before or not: that is 409 |

What the owner sees comes from these two lists, so every field counts. Leave out one that is empty or false. Times are RFC 3339.

| `GET /v1/agents` | |
|---|---|
| `id` | What its calls carry as `Agent-Id` |
| `name`, `runs_in`, `purpose` | What it said of itself |
| `apps` | The ids of its projects |
| `access` | `read` or `write`: that of the key it registered with |
| `key`, `key_since` | The id of the last key used successfully (never the secret), and since when it has it |
| `registered_at`, `last_used_at` | |
| `new` | `true` until the owner has seen it, and again when it has one more project |
| `tried`, `tried_at` | How often it came back with a key that had stopped, and when it last did |

| `GET /v1/keys` | |
|---|---|
| `id` | What to replace or remove it by. Never any part of the key |
| `access` | `read`, `write`, `owner` or `report`. Empty for an older key that is none of them |
| `shared` | `true` for the two that all agents have |
| `replaced_at`, `stops_at` | For one of those that has been replaced, and still works |
| `project` | For an older key, its project. For a report key, whose the thing is now |
| `holder` | Who has it |
| `subject` | The id of the one thing a report key reports on |
| `made_at`, `made_by` | |
| `last_used_at` | Left out until it has been used |
| `older`, `can` | For a key from before: `true`, and what it can do in words |

Every key that works is in the list. The owner's current sign-in can have `older: true` too. That flag says where a key came from, not whether the owner still signs in with it. Its `id` must be the same here as in `GET /v1/me`. Match that id to the `owner` row for "Your sign-in" in Who has access. Never match by `holder` or by the secret.

A request from another web page is refused with 403.

## Tools

`POST /mcp` is MCP over Streamable HTTP, without sessions. `tools/list` offers a key only what it may use. A tool with `readOnlyHint: true` changes nothing, and every key that sees may use it. Any other tool needs a write key, and changes only what belongs to its agent's projects. The tool `register` is there for every agent, and is all that one is offered who has not registered. Calling one without is 403 with the JSON-RPC error `-32003`. A caller that leaves out `Accept` or the handshake is answered too, in JSON.

A Go app with its own JSON-RPC or batch transport can use `mcpserve.RegisterTool()` for the definition and `mcpserve.CallRegister(store, key, session, args)` for the result of `tools/call`. Authenticate each request with `store.Caller` first. Offer `register` only for `key.Shared`, and no other tool while `key.Unregistered()`. Pass the MCP session id or `""` and the raw `params.arguments`. The result includes `isError` for tool failures. The app still owns the envelope, authentication and tool permissions. `mcpserve.Server` already uses this adapter.

`GET /llms.txt` needs no key. It says what the app does, what read and write let one do, how to get the key from the owner, how to see which access it has, how to register, and how to connect. It has to be enough on its own.

## Checking a server

    go run github.com/wolfyy970/companion-kit/go/cmd/access-check@latest profile.json

The profile says how to start the server and which tools read, make and remove one of its things: see `Profile` in `go/accesscheck`. Whatever the server doesn't have yet has to be named in `without`; anything else that is missing fails. Every tool that changes something has to be in the profile, or it fails too. The whole check takes about ten minutes, to see a report key run out that nobody collects. `-quick` leaves that out, and says so.

An app with keys from before names in `older` the commands that leave one in the server and print it: `owner` for an owner's, `write` for a write key of the project `{project}`. They are for the check alone. Then it sees whether the last owner key is kept when it is an older one, and whether an older key stops with its project. What isn't named there is skipped, and the check says so.

It can't see everything. It doesn't wait a day to see a replaced key stop: test that with a clock you can move. It has one address, so test there what neighbours can do to each other. That a report key follows a thing that is moved, and that what the owner gave comes back, depend on calls each app has of its own: test those there. It sees neither what is given out or still works while a project is being removed, nor which keys go when another project takes an id, nor a key that is stopped while its call is under way, nor a clock that is put back, so test those there too. Nor does it see what a second program does, or a crash while a project is being removed.

## Not here yet

An owner can't make a key for another device of theirs in the kit's screens yet. `POST /v1/keys` does it.

Machines that join a project and keep themselves up to date.
