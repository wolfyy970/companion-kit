## Connect

You need a key of your own. You ask for it, and the owner allows it in {app}. There are two kinds:

- **read**: you can {can_read}.
- **write**: you can {can_write}.

Ask for the kind you were told to get. If nobody said, ask for read, and for write only when what you were asked to do here changes something.

The commands below are for a project with the id `shop` and for `read`. Put yours in their place everywhere, in the names of files too. If `{folder}/shop-read.key` is there from an earlier time, start at step 4: it may still work.

**1. Ask.** `project` is an id: lower-case letters, digits and hyphens. Every agent of a project has to use the same one, so take the name of its repository or folder. `name` is what the owner calls it. `access` is `read` or `write`. `holder` says who you are and where you run.

```sh
curl -sS {base}/v1/connect -d '{"project":"shop","name":"Shop","access":"read","holder":"Claude on the office laptop"}'
```

The answer has a `request` and a `phrase`. The request is a secret: don't show it to anyone. An answer with an `error` says what was wrong. If it says that keys aren't given out through this address, or you can't send anything to it, go on with "If you can't ask for a key here".

**2. Tell the owner**, with your project's name, the access and the phrase from the answer: "Please allow Shop read access in {app}. The phrase is amber-cedar-41."

**3. Collect the key** into a private file. Run this with your request in it, every 3 seconds for the first few minutes and then once a minute:

```sh
umask 077; mkdir -p {folder}
curl -sS -o {folder}/shop-read.key -w '%{http_code}\n' -H 'Accept: text/plain' {base}/v1/connect/key -d '{"request":"YOUR_REQUEST"}'
```

- `200`: the key is in the file. It is given out once. Don't print it, and don't put it in a chat, a log or a repository.
- `400`: the file says why. `authorization_pending`: the owner hasn't answered, so keep going. They may be away, and have a day to answer. If you have to stop, keep the request in a private file and come back: once it is allowed, you have another day to collect the key. `slow_down`: wait longer between tries. `access_denied`: the owner said no, so stop and ask them. `expired_token`: a day has passed, the key was already collected, or your project was added or removed in the meantime, so start again.

**4. See what you have.** The owner may have allowed something else than you asked for.

```sh
curl -sS {base}/v1/me -H "Authorization: Bearer $(cat {folder}/shop-read.key)"
```

`says` tells you in one line which access you have and what you can do with it. When you connect over MCP, the server's instructions start with the same line. Compare it with the access you were told to get, and tell the owner which one you have:

- It is the same: go on.
- It is less, read where you were to have write: the owner may have meant that. Tell them what you can't do with it, do what you can, and leave it to them whether you get more.
- It is more, write where you were to have read: tell the owner that too, and only read, as if you couldn't change anything.

**5. Use it.** Add an MCP server to your settings: Streamable HTTP, at `{base}/mcp`, with the header `Authorization: Bearer <key>`. Have the command that adds it read the key from the file.

If your settings only load when you restart, call the tools with curl until then:

```sh
curl -sS {base}/mcp -H "Authorization: Bearer $(cat {folder}/shop-read.key)" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
curl -sS {base}/mcp -H "Authorization: Bearer $(cat {folder}/shop-read.key)" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"TOOL","arguments":{}}}'
```

A call that takes more than you have is refused with `403`, and says which access it needs and which you have. `401` means the key doesn't work, or no longer: the owner removed or replaced it, so ask again.

### If you can't ask for a key here

Some addresses don't give keys out, such as one that leads through a proxy: step 1 is then refused with `403`. Or you can read this page, and can't send anything to the server from where you run. Then the owner makes the key and hands it to you.

Never ask for it in the chat, because a chat keeps what is written in it. Ask through your environment's own form for secrets, the one that gives you a value without showing it in the chat. The owner makes the key in {app}, under Settings, Access & Keys, and pastes it into that form. Name it `{key_env}`, and say in the form where the key is made, which access it is for and which project. In Flow, for example, that is a `room_post` with

```
secrets=[{"env":"{key_env}","label":"{app} read key","description":"In {app}: Settings, Access & Keys, make a key with read access for the project Shop. Paste it here."}]
```

The key is then in the environment variable `{key_env}`. Go on at step 4, with `${key_env}` in place of `$(cat {folder}/shop-read.key)`.

If your environment has no such form, ask the owner to save the key as `{folder}/shop-read.key` on the machine you run on, in a file that only they and you can read, and to tell you when it is there. Then go on at step 4.
