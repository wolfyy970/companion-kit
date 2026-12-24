package access

import (
	"cmp"
	"strings"
)

// Guide is the part of an app's llms.txt that gets an agent from the server's
// address to a key and its tools. base is the address the agent reached it at.
func (s *Store) Guide(base string) string {
	return strings.NewReplacer(
		"{app}", s.cfg.App,
		"{base}", base,
		"{folder}", cmp.Or(s.cfg.Folder, "~/."+strings.ToLower(strings.ReplaceAll(s.cfg.App, " ", "-"))),
	).Replace(guide)
}

const guide = `## Connect

You need a key of your own. Ask for one, and the owner allows it in {app}. Nobody has to copy a key.

**1. Ask.** Change the four values to yours. ` + "`project`" + ` is an id: lower-case letters, digits and hyphens. ` + "`access`" + ` is ` + "`write`" + ` to set things up, or ` + "`read`" + ` to only look. ` + "`holder`" + ` says who you are and where you run.

` + "```sh" + `
curl -sS {base}/v1/connect -d '{"project":"shop","name":"Shop","access":"write","holder":"Claude on the office laptop"}'
` + "```" + `

The answer has a ` + "`request`" + ` and a ` + "`phrase`" + `. The request is a secret: don't show it to anyone.

**2. Tell the owner**, with your project's name and the phrase from the answer: "Please allow Shop in {app}. The phrase is amber-cedar-41."

**3. Collect the key** into a private file. Run this with your request in it, every 3 seconds for the first few minutes and then once a minute:

` + "```sh" + `
umask 077; mkdir -p {folder}
curl -sS -o {folder}/shop.key -w '%{http_code}\n' -H 'Accept: text/plain' {base}/v1/connect/key -d '{"request":"YOUR_REQUEST"}'
` + "```" + `

- ` + "`200`" + `: the key is in the file. It is given out once. Don't print it, and don't put it in a chat, a log or a repository.
- ` + "`400`" + `: the file says why. ` + "`authorization_pending`" + `: the owner hasn't answered, so keep going. They may be away, and have a day to answer. If you have to stop, keep the request in a private file and come back: once it is allowed, you have another day to collect the key. ` + "`slow_down`" + `: wait longer between tries. ` + "`access_denied`" + `: the owner said no, so stop and ask them. ` + "`expired_token`" + `: a day has passed, the key was already collected, or your project was added or removed in the meantime, so start again.

**4. Use it.** Add an MCP server to your settings: Streamable HTTP, at ` + "`{base}/mcp`" + `, with the header ` + "`Authorization: Bearer <key>`" + `. Have the command that adds it read the key from the file.

If your settings only load when you restart, call the tools with curl until then:

` + "```sh" + `
curl -sS {base}/mcp -H "Authorization: Bearer $(cat {folder}/shop.key)" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
curl -sS {base}/mcp -H "Authorization: Bearer $(cat {folder}/shop.key)" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"TOOL","arguments":{}}}'
` + "```" + `

A write key sees everything and changes only what belongs to its own project. A read key sees everything and changes nothing. If a key stops working, the owner removed or replaced it: ask again.
`
