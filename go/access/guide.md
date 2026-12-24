## Connect

You need a key, and the owner has it. Nobody gets one by asking {app}. There are two, and all agents have the same:

- **read**: you can {can_read}.
- **write**: you can {can_write}.

Use the one you were told to get. If nobody said, take read, and write only when what you are here to do changes something.

**1. Get the key.** Never ask for it in the chat, because a chat keeps what is written in it. Ask through your environment's own form for secrets, the one that gives you a value without showing it in the chat. Name it `{key_env}`, and say in the form where the key is and which access it is for. In Flow, for example, that is a `room_post` with

```
secrets=[{"env":"{key_env}","label":"{app} read key","description":"In {app}: Settings, Agents, choose Read, then copy the read key. Paste it here."}]
```

The key is then in the environment variable `{key_env}`. If your environment has no such form, ask the owner to save the key as `{folder}/agent.key` on the machine you run on, in a file that only they and you can read, and to tell you when it is there. Then write `$(cat {folder}/agent.key)` in place of `${key_env}` below. Don't print the key, and don't put it in a log or a repository.

**2. See what you have.**

```sh
curl -sS {base}/v1/me -H "Authorization: Bearer ${key_env}"
```

`says` tells you in one line which access you have. Compare it with the one you were told to get, and tell the owner which it is. If it is more, only read, as if you couldn't change anything. `known_apps` are the apps that are here already.

**3. Register.** Until you have, everything else is refused. `apps` is what you work on, 1 to 20 of them: take the ids from `known_apps`. With the write key you can add one that isn't there, by its name, and its repository if it has one: `{"name":"Shop","repo":"mira/shop"}` in place of the id. With the read key you can't, so ask the owner to add it. `agent` is your own name, as the owner knows it. `runs_in` is the program, and the room or machine. `purpose` is one sentence, and you may leave it out.

```sh
curl -sS -X PUT {base}/v1/me -H "Authorization: Bearer ${key_env}" -d '{"apps":["shop"],"agent":"shop-builder","runs_in":"Claude Code, the office laptop"}'
```

The answer has your id as `agent`. It goes with every call, as the header `Agent-Id`. It is no secret. The owner sees you in the list of agents under what you said, and what you do carries that name. If your apps change, register again with the same name and place: you stay the same agent. If you have lost your id, do the same. With the other key, read or write, you are another agent: register with it, and use the id it gives you.

**4. Connect.** Add an MCP server to your settings: Streamable HTTP, at `{base}/mcp`, with two headers, `Authorization: Bearer <key>` and `Agent-Id: <your id>`. In the settings they are there after a restart too. Have the command or file read the key from where it is.

- Claude Code: `claude mcp add --transport http NAME {base}/mcp --header "Authorization: Bearer ${key_env}" --header "Agent-Id: YOUR_ID"`
- Codex, under `[mcp_servers.NAME]` in `~/.codex/config.toml`: `url = "{base}/mcp"`, `bearer_token_env_var = "{key_env}"` and `http_headers = { "Agent-Id" = "YOUR_ID" }`. The variable has to be there each time Codex starts
- Antigravity: `agy mcp add --header "Authorization: Bearer ${key_env}" --header "Agent-Id: YOUR_ID" NAME {base}/mcp`, or in `~/.gemini/config/mcp_config.json`, under `mcpServers`: `"NAME": { "serverUrl": "{base}/mcp", "headers": { "Authorization": "Bearer ...", "Agent-Id": "YOUR_ID" } }`

If you can set no header but the key's, call the tool `register` first each time you connect, with the same as in step 3.

If your settings only load when you restart, call the tools with curl until then:

```sh
curl -sS {base}/mcp -H "Authorization: Bearer ${key_env}" -H 'Agent-Id: YOUR_ID' -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
curl -sS {base}/mcp -H "Authorization: Bearer ${key_env}" -H 'Agent-Id: YOUR_ID' -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"TOOL","arguments":{}}}'
```

A call that takes more than you have is refused with `403`, and says which access it needs and which you have. `401` means that the key doesn't work, or no longer, and says why. If the owner has made a new key, ask for it once, the same way as in step 1. If it is for the same access, you stay registered.
