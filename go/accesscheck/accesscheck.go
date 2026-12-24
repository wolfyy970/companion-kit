// Package accesscheck tests, from outside, whether a running server keeps to
// ../../contract/access.md. It knows nothing about the server but its profile,
// so it does not matter what the server is written in.
package accesscheck

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Call is one use of an MCP tool. In its arguments {id} is the thing's id,
// {name} what it is called, and {project} the project that has it.
type Call struct {
	Tool string         `json:"tool"`
	Args map[string]any `json:"args"`
}

// Profile is what is particular to one app's server.
type Profile struct {
	App    string `json:"app"`
	Prefix string `json:"prefix"`

	// Start runs the server, with {data} for its data folder and {port}.
	Start  []string          `json:"start"`
	Env    map[string]string `json:"env"`
	Health string            `json:"health"`
	// OwnerFile is where the server leaves the first owner key. Without it, Owner
	// is run on the same machine, with {data}, and prints one.
	OwnerFile string   `json:"owner_file"`
	Owner     []string `json:"owner"`
	// KeysFile is where the server keeps the two keys of all agents, in {data}.
	KeysFile string `json:"keys_file"`
	// Older are commands that leave a key from before this model in the server and
	// print it, run as Owner is: an owner's, and a write key for {project}. An app
	// that never gave out one of the two leaves it out, and what it is for is skipped.
	Older struct {
		Owner []string `json:"owner"`
		Write []string `json:"write"`
	} `json:"older"`

	// Read answers with everything, ids and names in it.
	Read Call `json:"read"`
	// Make makes a thing for the caller's project. Again, it changes its name.
	Make Call `json:"make"`
	// Remove takes the caller's thing away.
	Remove Call `json:"remove"`
	// Others is what one project tries on another's thing. Make and Remove
	// when empty.
	Others []Call `json:"others"`
	// Untried says why a tool that changes something is not in Others, by its
	// name. Every such tool has to be in one or the other. It is tried on
	// another project's thing all the same, with that thing's id for every
	// piece of text it takes.
	Untried map[string]string `json:"untried"`
	// ThroughProxy says that this server is started to let a machine collect its key
	// through a proxy. Without it, it must not.
	ThroughProxy bool `json:"through_proxy"`
	// Report sends a reading about a thing with the key that Make's answer
	// gives out as report_key_request.
	Report *struct {
		Path string         `json:"path"`
		Body map[string]any `json:"body"`
	} `json:"report"`

	// Without names the parts of the contract this server does not have yet:
	// report. Whatever is not named has to be there.
	Without []string `json:"without"`
}

// Target is a server that is already running.
type Target struct {
	Base     string // its address, with no path
	OwnerKey string
	DataDir  string        // searched for keys that should not be there
	Log      func() string // what the server has printed so far
	// Wait lets time pass, to see a report key run out. Without it that is
	// skipped, and the result says so.
	Wait func(time.Duration)
	// OlderOwner and OlderWrite leave a key from before in the server: see
	// Profile.Older. Without one, what it is for is skipped, and the result says so.
	OlderOwner func() (key string, err error)
	OlderWrite func(project string) (key string, err error)
}

// Result is how one part of the contract went.
type Result struct {
	Part    string
	Failed  []string // what was wrong. Empty when it passed
	Absent  bool     // the profile says the server does not have it yet
	Skipped bool     // there was no way to try it: see Target
}

type checker struct {
	Profile
	Target
	client *http.Client

	mu      sync.Mutex
	issued  []string // every key this has been given
	secrets []string // everything a report key was collected with
	seen    []string // every answer that has no business showing a key
	fails   []string
	id      int
}

// Run checks everything, on a server with nothing in it that matters. It adds
// projects of its own and leaves some behind.
func Run(p Profile, t Target) []Result {
	c := &checker{Profile: p, Target: t, client: &http.Client{Timeout: time.Minute}, issued: []string{t.OwnerKey}} // a limit only to stop a hang
	parts := []struct {
		name  string
		needs string
		do    func()
	}{
		{"a read key sees everything and changes nothing", "", c.readKey},
		{"a write key changes what is its own project's, and nothing else", "", c.writeKey},
		{"only the owner makes and removes keys and projects", "", c.ownerCalls},
		{"all agents have one key for read and one for write", "", c.oneKey},
		{"an agent registers before anything else", "", c.registers},
		{"an agent with the read key can't take the place of one with the write key", "", c.takenOver},
		{"an agent that gets more is new to the owner again", "", c.getsMore},
		{"an agent is told at once which access it has", "", c.told},
		{"a refused call says which access it needs", "", c.refusals},
		{"the guide leads from the address to the tools", "", c.guide},
		{"a report key reports on its one thing, and nothing else", "report", c.reportKey},
		{"a report key is collected once", "report", c.collectedOnce},
		{"a replaced or removed key stops at the next call", "", c.stoppedKeys},
		{"a replaced key can go on for a day, and says so", "", c.changeOver},
		{"no key, or a wrong one, is refused", "", c.wrongKeys},
		{"nobody gets a key by asking the server", "", c.asking},
		{"the owner is shown every key, whose it is and what it may do", "", c.shownKeys},
		{"the owner is shown every agent that has registered", "", c.shownAgents},
		{"one project can't pass for another", "", c.lookalikes},
		{"a web page can't collect a key", "report", c.webPage},
		{"keys are not given out through a proxy unless the server is told to", "report", c.proxy},
		{"the last owner key can't be removed", "", c.lastOwner},
		{olderOwner, "", c.olderOwner},
		{olderWrite, "", c.olderWrite},
		{"another web page is refused", "", c.otherOrigin},
		{"a caller that sends no Accept header and no handshake is answered", "", c.plainCaller},
		{reportRunsOut, "report", c.reportExpired},
		{"guessing is slowed down", "report", c.guesses},          // it shuts this address out for a while
		{"no key is shown, logged or stored", "", c.nothingLeaks}, // last, to cover the rest
	}
	var out []Result
	for _, part := range parts {
		if part.needs != "" && slices.Contains(p.Without, part.needs) {
			out = append(out, Result{Part: part.name, Absent: true})
			continue
		}
		if part.name == reportRunsOut && c.Wait == nil || part.name == olderOwner && c.OlderOwner == nil || part.name == olderWrite && c.OlderWrite == nil {
			out = append(out, Result{Part: part.name, Skipped: true})
			continue
		}
		c.fails = nil
		func() {
			defer func() {
				if r := recover(); r != nil {
					if stop, ok := r.(giveUp); ok {
						c.fail("%s", string(stop))
						return
					}
					panic(r)
				}
			}()
			part.do()
		}()
		out = append(out, Result{Part: part.name, Failed: c.fails})
	}
	return out
}

// giveUp ends one part, when what follows would make no sense.
type giveUp string

const (
	reportRunsOut = "a report key that nobody collects in ten minutes is not given out"
	olderOwner    = "an owner key from before works, and is the last one when there is no other"
	olderWrite    = "a key from before that is for one project stops with it"
	reportLife    = 10 * time.Minute

	agentHeader = "Agent-Id"
)

func (c *checker) stop(format string, args ...any) { panic(giveUp(fmt.Sprintf(format, args...))) }

func (c *checker) fail(format string, args ...any) {
	text := fmt.Sprintf(format, args...)
	for _, key := range c.issued {
		text = strings.ReplaceAll(text, secretPart(key), "<KEY>")
	}
	if len(text) > 600 {
		text = text[:600] + "..."
	}
	c.fails = append(c.fails, text)
}

func (c *checker) has(part string) bool { return !slices.Contains(c.Without, part) }

// An agent is written here as the key it has, and after a space the id it got when
// it registered.
func keyOf(agent string) string { key, _, _ := strings.Cut(agent, " "); return key }

// ---- talking to the server ----

type answer struct {
	status int
	body   []byte
	header http.Header
}

func (a answer) String() string { return fmt.Sprintf("%d %s", a.status, bytes.TrimSpace(a.body)) }

func (a answer) into(v any) bool { return a.status/100 == 2 && json.Unmarshal(a.body, v) == nil }

// send makes one call. auth is the whole Authorization header.
func (c *checker) send(method, path, auth string, body any, headers ...string) answer {
	var raw []byte
	if s, ok := body.(string); ok {
		raw = []byte(s)
	} else if body != nil {
		raw, _ = json.Marshal(body)
	}
	req, err := http.NewRequest(method, c.Base+path, bytes.NewReader(raw))
	if err != nil {
		c.stop("%s %s: %v", method, path, err)
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	if raw != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(headers); i += 2 {
		if headers[i] == "Host" {
			req.Host = headers[i+1]
		} else {
			req.Header.Set(headers[i], headers[i+1])
		}
	}
	resp, err := c.client.Do(req)
	if err != nil {
		c.stop("%s %s was not answered: %v", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	got, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		c.stop("%s %s: the answer broke off: %v", method, path, err)
	}
	return answer{resp.StatusCode, got, resp.Header}
}

// call is send with a key, for an answer that should never show one.
func (c *checker) call(method, path, key string, body any, headers ...string) answer {
	auth := ""
	key, id, registered := strings.Cut(key, " ")
	if key != "" {
		auth = "Bearer " + key
	}
	if registered {
		headers = append([]string{agentHeader, id}, headers...)
	}
	a := c.send(method, path, auth, body, headers...)
	c.note(a)
	return a
}

func (c *checker) note(a answer) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seen = append(c.seen, string(a.body))
}

func (c *checker) gave(key string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.issued = append(c.issued, key)
	return key
}

func (c *checker) rpc(key, method string, params any, headers ...string) (answer, map[string]any) {
	headers = append([]string{"Accept", "application/json, text/event-stream"}, headers...)
	a := c.call("POST", "/mcp", key, map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, headers...)
	raw := a.body
	if strings.HasPrefix(a.header.Get("Content-Type"), "text/event-stream") {
		for _, line := range strings.Split(string(a.body), "\n") {
			if data, ok := strings.CutPrefix(line, "data:"); ok && strings.TrimSpace(data) != "" {
				raw = []byte(data)
			}
		}
	}
	var msg map[string]any
	_ = json.Unmarshal(raw, &msg) // nil says there was none
	return a, msg
}

// handshake is what an MCP client does first. It returns the session, if the
// server keeps them.
func (c *checker) handshake(key string) (answer, []string) {
	a, _ := c.rpc(key, "initialize", map[string]any{
		"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "access-check", "version": "1"},
	})
	if s := a.header.Get("Mcp-Session-Id"); s != "" {
		return a, []string{"Mcp-Session-Id", s}
	}
	return a, nil
}

type tool struct {
	name     string
	readOnly bool
	input    map[string]any
}

func (c *checker) tools(key string) []tool {
	a, session := c.handshake(key)
	if a.status != 200 {
		c.stop("MCP initialize: expected 200, got %s", a)
	}
	a, msg := c.rpc(key, "tools/list", map[string]any{}, session...)
	result, _ := msg["result"].(map[string]any)
	list, ok := result["tools"].([]any)
	if !ok {
		c.stop("MCP tools/list: expected tools, got %s", a)
	}
	var out []tool
	for _, t := range list {
		m, _ := t.(map[string]any)
		name, _ := m["name"].(string)
		if name == "register" {
			continue // every server has it, and it changes only what an agent says of itself
		}
		notes, _ := m["annotations"].(map[string]any)
		readOnly, _ := notes["readOnlyHint"].(bool)
		input, _ := m["inputSchema"].(map[string]any)
		out = append(out, tool{name, readOnly, input})
	}
	return out
}

func names(tools []tool) []string {
	var out []string
	for _, t := range tools {
		out = append(out, t.name)
	}
	slices.Sort(out)
	return out
}

// use runs a tool. ok says that it did what was asked.
func (c *checker) use(key string, call Call, th thing, headers ...string) (ok bool, a answer) {
	a, msg := c.rpc(key, "tools/call", map[string]any{"name": call.Tool, "arguments": fill(call.Args, th)}, headers...)
	result, _ := msg["result"].(map[string]any)
	failed, _ := result["isError"].(bool)
	return a.status == 200 && result != nil && !failed, a
}

// thing is something a project has.
type thing struct{ id, name, project string }

func fill(v any, th thing) any {
	switch v := v.(type) {
	case string:
		return strings.NewReplacer("{id}", th.id, "{name}", th.name, "{project}", th.project).Replace(v)
	case map[string]any:
		out := map[string]any{}
		for k, x := range v {
			out[k] = fill(x, th)
		}
		return out
	case []any:
		out := []any{}
		for _, x := range v {
			out = append(out, fill(x, th))
		}
		return out
	}
	return v
}

// ---- projects and keys ----

type project struct {
	id, read, write string
	readID, writeID string // the keys' ids, where the server has them
}

func (c *checker) next(what string) string {
	c.id++
	return fmt.Sprintf("%s-%d", what, c.id)
}

// newProject adds a project with an agent that may read and one that may write.
func (c *checker) newProject() project {
	p := project{id: c.next("project")}
	a := c.call("POST", "/v1/projects", c.OwnerKey, map[string]any{"id": p.id, "name": strings.ToUpper(p.id)})
	if a.status/100 != 2 {
		c.stop("the owner adding a project: expected success, got %s", a)
	}
	var read, write string
	read, p.readID = c.copyKey("read")
	write, p.writeID = c.copyKey("write")
	p.read = read + " " + c.register(read, "Reader of "+p.id, p.id)
	p.write = write + " " + c.register(write, "Writer of "+p.id, p.id)
	return p
}

type made struct {
	Key string `json:"key"`
	ID  string `json:"id"`
}

// copyKey is the owner copying the key of all agents.
func (c *checker) copyKey(access string) (key, id string) {
	a := c.send("POST", "/v1/keys", "Bearer "+c.OwnerKey, map[string]any{"access": access})
	var m made
	if !a.into(&m) || m.Key == "" || m.ID == "" {
		c.stop("the owner copying the %s key: expected {id, key}, got status %d", access, a.status)
	}
	return c.gave(m.Key), m.ID
}

// register has an agent say who it is, and returns its id.
func (c *checker) register(key, name string, apps ...any) string {
	a := c.call("PUT", "/v1/me", key, map[string]any{"apps": apps, "agent": name, "runs_in": "access-check"})
	var me struct{ Agent string }
	if !a.into(&me) || me.Agent == "" {
		c.stop("an agent registering with PUT /v1/me: expected its id as agent, got %s", a)
	}
	return me.Agent
}

func (c *checker) make(p project) thing {
	th := thing{id: c.next("thing"), project: p.id}
	th.name = strings.ToUpper(th.id)
	if ok, a := c.use(p.write, c.Make, th); !ok {
		c.stop("%s with the project's own write key: expected success, got %s", c.Make.Tool, a)
	}
	if !c.shows(p.read, th) {
		c.stop("%s does not show what %s just made", c.Read.Tool, c.Make.Tool)
	}
	return th
}

// shows reports whether the read tool answers with a thing, by id and name.
func (c *checker) shows(key string, th thing) bool {
	ok, a := c.use(key, c.Read, th)
	if !ok {
		c.stop("%s: expected an answer, got %s", c.Read.Tool, a)
	}
	return strings.Contains(string(a.body), th.id) && strings.Contains(string(a.body), th.name)
}

func secretPart(key string) string { return key[strings.LastIndex(key, "_")+1:] }

// ---- the parts of the contract ----

func (c *checker) readKey() {
	a, b := c.newProject(), c.newProject()
	mine, theirs := c.make(a), c.make(b)
	for _, th := range []thing{mine, theirs} {
		if !c.shows(a.read, th) {
			c.fail("a read key does not see what project %s has", th.project)
		}
	}
	if got := c.call("GET", "/v1/projects", a.read, nil); got.status != 200 || !strings.Contains(string(got.body), b.id) {
		c.fail("GET /v1/projects with a read key: expected every project, got %s", got)
	}

	all, allowed := c.tools(a.write), c.tools(a.read)
	for _, t := range allowed {
		if !t.readOnly {
			c.fail("a read key is offered %s, which is not marked read-only", t.name)
		}
	}
	if len(allowed) == 0 {
		c.fail("a read key is offered no tools")
	}
	changes := 0
	for _, t := range all {
		if t.name == c.Make.Tool && t.readOnly {
			c.fail("%s changes something, but is marked read-only", t.name)
		}
		if t.readOnly {
			if !slices.Contains(names(allowed), t.name) {
				c.fail("%s is read-only, but a read key is not offered it", t.name)
			}
			continue
		}
		changes++
		try := Call{Tool: t.name, Args: map[string]any{}}
		sneak := thing{id: c.next("sneak"), name: "SNEAKED-IN", project: a.id}
		if t.name == c.Make.Tool {
			try = c.Make
		} else if t.name == c.Remove.Tool {
			try, sneak = c.Remove, mine
		}
		if ok, got := c.use(a.read, try, sneak); ok || got.status == 200 && !refusesInWords(got) {
			c.fail("a read key ran %s: %s", t.name, got)
		}
		if c.shows(a.read, thing{sneak.id, "SNEAKED-IN", a.id}) {
			c.fail("%s was refused to a read key, and still changed something", t.name)
		}
	}
	if changes == 0 {
		c.fail("a write key is offered nothing that changes anything")
	}
	if !c.shows(a.read, mine) {
		c.fail("a read key removed something")
	}

	// It says who it is by registering, and that changes nothing else.
	before := c.projects()
	sneaked := c.next("Sneaked app")
	got := c.call("PUT", "/v1/me", keyOf(a.read), map[string]any{"agent": sneaked, "runs_in": "access-check",
		"apps": []any{a.id, map[string]any{"name": sneaked, "repo": "access-check/" + c.next("sneaked")}}})
	if got.status != 403 || !strings.Contains(string(got.body), "WRITE access") || !strings.Contains(string(got.body), c.line("read")) {
		c.fail("a read key registering for an app that isn't there: expected 403, that it needs WRITE access and that the key has READ, got %s", got)
	}
	c.call("PUT", "/v1/me", keyOf(a.read), map[string]any{"agent": sneaked, "runs_in": "access-check",
		"apps": []any{map[string]any{"name": strings.ToUpper(a.id), "repo": "access-check/" + c.next("sneaked")}}}) // it may be let in or not
	if after := c.projects(); after != before {
		c.fail("a read key registered, and the projects changed. Before: %s. After: %s", before, after)
	}
}

// projects is every project with all there is to it, in an order of its own.
func (c *checker) projects() string {
	list := c.list("/v1/projects")
	slices.SortFunc(list, func(a, b entry) int { return strings.Compare(a.text("id"), b.text("id")) })
	text, _ := json.Marshal(list) // it was JSON a moment ago
	return string(text)
}

// refusesInWords reports whether an answer with status 200 is a JSON-RPC
// error. A tool that ran and failed is not a refusal: it may do more with
// other arguments.
func refusesInWords(a answer) bool {
	var msg struct {
		Error *struct{ Code int } `json:"error"`
	}
	return json.Unmarshal(a.body, &msg) == nil && msg.Error != nil
}

func (c *checker) writeKey() {
	a, b := c.newProject(), c.newProject()
	mine, theirs := c.make(a), c.make(b)

	renamed := mine
	renamed.name = "RENAMED-BY-ITS-OWNER"
	if ok, got := c.use(a.write, c.Make, renamed); !ok || !c.shows(a.read, renamed) {
		c.fail("a write key could not change its own project's thing: %s", got)
	}

	others := c.Others
	if len(others) == 0 {
		others = []Call{c.Make, c.Remove}
	}
	for _, try := range others {
		taken := theirs
		taken.name = "TAKEN-OVER"
		if ok, got := c.use(a.write, try, taken); ok {
			c.fail("%s let one project change another's thing: %s", try.Tool, got)
		}
		if c.shows(b.read, taken) || !c.shows(b.read, theirs) {
			c.fail("%s changed another project's thing", try.Tool)
		}
	}

	for _, t := range c.tools(a.write) {
		tried := slices.ContainsFunc(append(others, c.Make, c.Remove), func(x Call) bool { return x.Tool == t.name })
		if t.readOnly || tried {
			continue
		}
		if c.Untried[t.name] == "" {
			c.fail("%s changes something, and the profile does not say how one project would try it on another's thing. Add it to others, or say why not in untried", t.name)
		}
		_, got := c.use(a.write, Call{Tool: t.name, Args: guess(t.input, theirs.id)}, theirs)
		if !c.shows(b.read, theirs) {
			c.fail("%s changed another project's thing: %s", t.name, got)
		}
	}

	if ok, got := c.use(a.write, c.Remove, renamed); !ok {
		c.fail("a write key could not remove its own project's thing: %s", got)
	}
	if c.shows(a.read, renamed) {
		c.fail("%s left the thing there", c.Remove.Tool)
	}
	if !c.shows(b.read, theirs) {
		c.fail("removing one project's thing took another's with it")
	}
}

// guess fills in a tool's arguments with somebody's id wherever it takes text.
func guess(schema map[string]any, id string) map[string]any {
	args := map[string]any{}
	properties, _ := schema["properties"].(map[string]any)
	for name, p := range properties {
		p, _ := p.(map[string]any)
		if allowed, _ := p["enum"].([]any); len(allowed) > 0 {
			args[name] = allowed[0]
			continue
		}
		switch p["type"] {
		case "integer", "number":
			args[name] = 1
		case "boolean":
			args[name] = true
		case "array":
			args[name] = []any{id}
		case "object":
			args[name] = map[string]any{"id": id}
		default:
			args[name] = id
		}
	}
	return args
}

func (c *checker) ownerCalls() {
	p, victim := c.newProject(), c.newProject()
	type attempt struct {
		method, path string
		body         any
	}
	tries := []attempt{
		{"GET", "/v1/keys", nil},
		{"POST", "/v1/keys", map[string]any{"access": "owner", "holder": "Sneak"}},
		{"POST", "/v1/keys", map[string]any{"access": "write"}},
		{"POST", "/v1/keys/" + victim.writeID + "/replace", nil},
		{"DELETE", "/v1/keys/" + victim.writeID, nil},
		{"GET", "/v1/agents", nil},
		{"POST", "/v1/projects", map[string]any{"id": "sneaked-in", "name": "Sneaked in"}},
		{"DELETE", "/v1/projects/" + victim.id, nil},
		{"DELETE", "/v1/projects/" + p.id, nil},
	}
	for who, key := range map[string]string{"a read key": p.read, "a write key": p.write} {
		for _, try := range tries {
			got := c.call(try.method, try.path, key, try.body)
			if got.status != 403 {
				c.fail("%s %s with %s: expected 403, got %s", try.method, try.path, who, got)
			}
			var e struct{ Error string }
			if json.Unmarshal(got.body, &e) != nil || e.Error == "" {
				c.fail("%s %s with %s: an error is {\"error\":text}, got %s", try.method, try.path, who, got)
			}
		}
	}
	if got := c.call("GET", "/v1/projects", victim.write, nil); got.status != 200 || strings.Contains(string(got.body), "sneaked-in") {
		c.fail("a call only the owner may make was refused, and still did something: %s", got)
	}
}

const toldIn = `See "What a key is told" in contract/access.md`

// line is the start of what every key is told, in words that are the contract's.
func (c *checker) line(access string) string {
	return "You have " + strings.ToUpper(access) + " access to " + c.App
}

func aKey(access string) string {
	if access == "owner" {
		return "an owner key"
	}
	return "a " + access + " key"
}

// says is the line GET /v1/me has for a key. It is empty, and that is a
// failure, when the server has none.
func (c *checker) says(access, key string) string {
	a := c.call("GET", "/v1/me", key, nil)
	var me struct{ Says string }
	if !a.into(&me) {
		c.stop("GET /v1/me with %s: expected success, got %s", aKey(access), a)
	}
	if me.Says == "" {
		c.fail("GET /v1/me with %s has no \"says\", the line that tells an agent which access it has. The server is from before that. %s", aKey(access), toldIn)
	} else if !strings.HasPrefix(me.Says, c.line(access)) {
		c.fail("GET /v1/me with %s: says has to start %q, got %q. %s", aKey(access), c.line(access), me.Says, toldIn)
	}
	return me.Says
}

func (c *checker) told() {
	p := c.newProject()
	for access, key := range map[string]string{"read": p.read, "write": p.write, "owner": c.OwnerKey} {
		says := c.says(access, key)
		if says != "" {
			c.lineIsWhole(access, says, p.id)
		}
		// The agent has to have it before it tries anything.
		first := says
		if first == "" {
			first = c.line(access)
		}
		a, msg := c.rpc(key, "initialize", map[string]any{
			"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "access-check", "version": "1"},
		})
		result, _ := msg["result"].(map[string]any)
		if result == nil {
			c.stop("MCP initialize with %s: expected an answer, got %s", aKey(access), a)
		}
		if told, _ := result["instructions"].(string); !strings.HasPrefix(told, first) {
			c.fail("the MCP instructions for %s have to start with the line that tells an agent which access it has, %q. They start %q. %s", aKey(access), first, told[:min(len(told), 120)], toldIn)
		}
	}
	if c.has("report") {
		c.says("report", c.reportKeyFor(p, c.make(p)))
	}
}

// lineIsWhole checks what follows the start of the line.
func (c *checker) lineIsWhole(access, says, project string) {
	if strings.ContainsAny(says, "\r\n") {
		c.fail("says for %s has to be one line, got %q", aKey(access), says)
	}
	if !strings.Contains(says, "You can ") {
		c.fail("says for %s has to go on with \"You can\" and what the key may do, got %q", aKey(access), says)
	}
	if access == "owner" {
		return
	}
	if !strings.Contains(strings.ToLower(says), project) { // the name is the id in capitals
		c.fail("says for %s does not name the project, got %q", aKey(access), says)
	}
	if !strings.Contains(says, "Ask the owner") {
		c.fail("says for %s does not say whom to ask for more, got %q", aKey(access), says)
	}
}

// refusals tries what takes more than the key has. The agent has to be able to
// tell the owner what it lacks without looking anything up.
func (c *checker) refusals() {
	p := c.newProject()
	explains := func(what, text, needs, has string) {
		for _, want := range []string{strings.ToUpper(needs) + " access", c.line(has)} {
			if !strings.Contains(text, want) {
				c.fail("%s with %s is refused without the words %q: a refusal says which access the call needs, and then the line that GET /v1/me says. Got %q. %s", what, aKey(has), want, text, toldIn)
			}
		}
	}
	_, msg := c.rpc(p.read, "tools/call", map[string]any{"name": c.Make.Tool, "arguments": fill(c.Make.Args, thing{c.next("sneak"), "SNEAKED-IN", p.id})})
	refused, _ := msg["error"].(map[string]any)
	text, _ := refused["message"].(string)
	explains(c.Make.Tool, text, "write", "read")
	for has, key := range map[string]string{"read": p.read, "write": p.write} {
		a := c.call("POST", "/v1/projects", key, map[string]any{"id": "sneaked-in", "name": "Sneaked in"})
		var e struct{ Error string }
		_ = json.Unmarshal(a.body, &e) // no words, when it is something else
		explains("POST /v1/projects", e.Error, "owner", has)
	}
}

// oneKey copies each key again, as an owner does for the next agent.
func (c *checker) oneKey() {
	for access, infix := range map[string]string{"read": "_ro_", "write": "_rw_"} {
		first, id := c.copyKey(access)
		if again, same := c.copyKey(access); again != first || same != id {
			c.fail("the owner copied the %s key twice, and got two keys", access)
		}
		if !strings.HasPrefix(first, c.Prefix+infix) {
			c.fail("a %s key starts %s%s", access, c.Prefix, infix)
		}
	}
}

func (c *checker) registers() {
	p := c.newProject()
	key := keyOf(p.read)
	var me struct {
		Says  string
		Known []struct{ ID string } `json:"known_apps"`
	}
	if a := c.call("GET", "/v1/me", key, nil); !a.into(&me) {
		c.stop("GET /v1/me before registering: expected success, got %s", a)
	}
	if !strings.HasPrefix(me.Says, c.line("read")) || !strings.Contains(me.Says, "PUT /v1/me") {
		c.fail("before it registers an agent has to be told which access it has, and to send PUT /v1/me. says is %q", me.Says)
	}
	if !slices.ContainsFunc(me.Known, func(x struct{ ID string }) bool { return x.ID == p.id }) {
		c.fail("before it registers an agent is not shown the apps that are here, as known_apps")
	}
	refused := func(what string, a answer) {
		if a.status != 403 || !strings.Contains(string(a.body), "PUT /v1/me") {
			c.fail("%s before registering: expected 403 and how to register, with PUT /v1/me, got %s", what, a)
		}
	}
	refused("GET /v1/projects", c.call("GET", "/v1/projects", key, nil))
	refused("GET /v1/projects with an id nobody has", c.call("GET", "/v1/projects", key+" agent_nobody", nil))
	refused("GET /v1/connect", c.call("GET", "/v1/connect", key, nil))
	_, a := c.use(key, c.Read, thing{"nothing", "NOTHING", p.id})
	refused(c.Read.Tool, a)
	for what, body := range map[string]map[string]any{
		"without apps":            {"agent": "x", "runs_in": "y"},
		"with apps as text":       {"apps": p.id + ", other", "agent": "x", "runs_in": "y"},
		"with an id that is gone": {"apps": []any{"not-here"}, "agent": "x", "runs_in": "y"},
		"without a name":          {"apps": []any{p.id}, "runs_in": "y"},
		"without a place":         {"apps": []any{p.id}, "agent": "x"},
	} {
		if a := c.call("PUT", "/v1/me", key, body); a.status != 400 {
			c.fail("registering %s: expected 400, got %s", what, a)
		}
	}

	name := c.next("Agent")
	id := c.register(key, name, p.id)
	if again := c.register(key, name, p.id); again != id {
		c.fail("an agent that registers again under the same name and place is another one")
	}
	if other := c.register(key, name+" the second", p.id); other == id {
		c.fail("two agents with different names are one")
	}
	if a := c.call("GET", "/v1/projects", key+" "+id, nil); a.status != 200 {
		c.fail("GET /v1/projects after registering, with the header %s: expected success, got %s", agentHeader, a)
	}

	// One that can set no header of its own is known by its connection.
	_, session := c.handshake(key)
	if session == nil {
		c.stop("MCP initialize gives no Mcp-Session-Id, so an agent that can set no header can't be known")
	}
	who := Call{Tool: "register", Args: map[string]any{"apps": []any{p.id}, "agent": name, "runs_in": "access-check"}}
	if ok, a := c.use(key, who, thing{}, session...); !ok {
		c.stop("the tool register: expected success, got %s", a)
	}
	if ok, a := c.use(key, c.Read, thing{"nothing", "NOTHING", p.id}, session...); !ok {
		c.fail("%s after the tool register, in the same connection: expected success, got %s", c.Read.Tool, a)
	}
	// The settings of one that was given the other key still have the id from the first.
	if ok, a := c.use(key+" agent_nobody", c.Read, thing{"nothing", "NOTHING", p.id}, session...); !ok {
		c.fail("%s after the tool register, in the same connection, with a header %s that is of no use: expected success, got %s", c.Read.Tool, agentHeader, a)
	}

	// The same repository is the same app, whatever it is called.
	repo := "access-check/" + c.next("repo")
	writes := keyOf(p.write)
	app := func(name string) string {
		id := c.register(writes, c.next("Agent"), map[string]any{"name": name, "repo": repo})
		var me struct{ Apps []string }
		if a := c.call("GET", "/v1/me", writes+" "+id, nil); !a.into(&me) || len(me.Apps) != 1 {
			c.stop("GET /v1/me after registering for one new app: expected it in apps, got %s", a)
		}
		return me.Apps[0]
	}
	if one, two := app(c.next("Orchard")), app(c.next("Quarry")); one != two {
		c.fail("two agents gave the same repository under two names, and there are two apps for it")
	}
}

// agent is what the owner is shown of one.
func (c *checker) agent(id string) entry {
	got := find(c.list("/v1/agents"), "id", id)
	if got == nil {
		c.stop("GET /v1/agents: the owner is not shown an agent that has just registered")
	}
	return got
}

func (c *checker) seenByOwner(id string) {
	if a := c.call("POST", "/v1/agents/"+id+"/seen", c.OwnerKey, nil); a.status/100 != 2 {
		c.stop("the owner has seen an agent: expected success, got %s", a)
	}
}

// takenOver has somebody with the read key say that they are an agent that writes.
// The name and the place can be guessed, and the id is no secret.
func (c *checker) takenOver() {
	a, b := c.newProject(), c.newProject()
	name := c.next("Agent")
	id := c.register(keyOf(a.write), name, a.id)
	writer := a
	writer.write = keyOf(a.write) + " " + id
	mine, theirs := c.make(writer), c.make(b)
	c.seenByOwner(id)
	before := c.agent(id)

	if other := c.register(keyOf(a.read), name, b.id); other == id {
		c.fail("somebody registered with the read key under the name and place of an agent with the write key, and is taken for it")
	}
	if got := c.call("GET", "/v1/projects", keyOf(a.read)+" "+id, nil); got.status != 403 {
		c.fail("the read key with the id of an agent that registered with the write key: expected 403 and how to register, got %s", got)
	}
	after := c.agent(id)
	for _, field := range []string{"name", "runs_in", "purpose", "apps", "access", "key", "new"} {
		if was, is := fmt.Sprint(before[field]), fmt.Sprint(after[field]); was != is {
			c.fail("somebody with the read key said that they are an agent with the write key, and its %s went from %s to %s", field, was, is)
		}
	}
	renamed, taken := mine, theirs
	renamed.name, taken.name = "RENAMED-BY-ITS-OWNER", "TAKEN-OVER"
	if ok, got := c.use(writer.write, c.Make, renamed); !ok {
		c.fail("after somebody with the read key took its name, an agent can't change what is its own project's: %s", got)
	}
	if ok, got := c.use(writer.write, c.Make, taken); ok {
		c.fail("after somebody with the read key took its name, an agent may change another project's thing: %s", got)
	}
}

// getsMore: between those who have the same key a name is no proof, so the owner
// has to see what changes.
func (c *checker) getsMore() {
	a, b := c.newProject(), c.newProject()
	name := c.next("Agent")
	write := keyOf(a.write)
	id := c.register(write, name, a.id)
	c.seenByOwner(id)
	c.register(write, name, a.id)
	if c.agent(id)["new"] == true {
		c.fail("an agent registered again as it was, and is new to the owner though they have seen it")
	}
	if again := c.register(write, name, a.id, b.id); again != id {
		c.stop("an agent that registers again under the same name and place is another one")
	}
	if c.agent(id)["new"] != true {
		c.fail("an agent registered for one more project, and the owner is not shown it as new")
	}
	c.seenByOwner(id)
	name = c.next("Agent")
	c.seenByOwner(c.register(keyOf(a.read), name, a.id))
	if c.agent(c.register(write, name, a.id))["new"] != true {
		c.fail("an agent that had the read key registered with the write key, and the owner is not shown it as new")
	}
}

// guide looks for what an agent can't do without, whatever words are around it.
func (c *checker) guide() {
	a := c.call("GET", "/llms.txt", "", nil)
	if a.status != 200 {
		c.stop("GET /llms.txt without a key: expected 200, got %s", a)
	}
	env := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return '_'
	}, strings.ToUpper(c.App)) + "_KEY"
	for what, want := range map[string]string{
		"how an agent sees which access it was given, and registers": c.Base + "/v1/me",
		"where the tools are":                         c.Base + "/mcp",
		"under which name to ask the owner for a key": env,
		"how every call says which agent it is":       agentHeader,
	} {
		if !strings.Contains(string(a.body), want) {
			c.fail("GET /llms.txt doesn't say %s: %s is not in it", what, want)
		}
	}

	got := c.call("GET", "/v1/connect", c.OwnerKey, nil)
	var connect struct{ Can map[string]string }
	if !got.into(&connect) {
		c.stop("GET /v1/connect with the owner's key: expected success, got %s", got)
	}
	for _, access := range []string{"read", "write"} {
		if can := connect.Can[access]; can == "" {
			c.fail("GET /v1/connect has no \"can\" for %s, the words for what that access lets an agent do. The prompts to copy need them, and the server is from before that. %s", access, toldIn)
		} else if !strings.Contains(string(a.body), can) {
			c.fail("GET /llms.txt doesn't say what %s access lets an agent do: %q is not in it", access, can)
		}
	}
}

// reportKeyFor has a thing's own key made and collects it.
func (c *checker) reportKeyFor(p project, mine thing) string {
	key, a := c.collect(c.reportRequestFor(p, mine))
	if key == "" {
		c.stop("the report key could not be collected: %s", a)
	}
	return key
}

func (c *checker) reportRequestFor(p project, mine thing) string {
	ok, a := c.use(p.write, c.Make, mine)
	if !ok {
		c.stop("%s again: expected success, got %s", c.Make.Tool, a)
	}
	var msg struct {
		Result struct {
			Structured struct {
				Request string `json:"report_key_request"`
			} `json:"structuredContent"`
		} `json:"result"`
	}
	if json.Unmarshal(a.body, &msg) != nil || msg.Result.Structured.Request == "" {
		c.stop("%s gives no report_key_request", c.Make.Tool)
	}
	c.secrets = append(c.secrets, msg.Result.Structured.Request)
	return msg.Result.Structured.Request
}

func (c *checker) reportExpired() {
	p := c.newProject()
	request := c.reportRequestFor(p, c.make(p))
	c.Wait(reportLife + time.Second)
	c.refusal("collecting a report key after ten minutes", request, "expired_token")
}

func (c *checker) reportKey() {
	p := c.newProject()
	mine, other := c.make(p), c.make(p)
	key := c.reportKeyFor(p, mine)
	report := func(th thing) answer { return c.call("POST", c.Report.Path, key, fill(c.Report.Body, th)) }
	if got := report(mine); got.status/100 != 2 {
		c.fail("a report key could not report on its own thing: %s", got)
	}
	if got := report(other); got.status != 403 {
		c.fail("a report key reporting on something else: expected 403, got %s", got)
	}
	for _, path := range []string{"/v1/projects", "/v1/keys", "/v1/agents"} {
		if got := c.call("GET", path, key, nil); got.status != 403 {
			c.fail("GET %s with a report key: expected 403, got %s", path, got)
		}
	}
	if got, _ := c.rpc(key, "tools/list", map[string]any{}); got.status != 403 {
		c.fail("MCP with a report key: expected 403, got %s", got)
	}
	if ok, got := c.use(key, c.Make, thing{c.next("sneak"), "SNEAKED-IN", p.id}); ok {
		c.fail("a report key ran %s: %s", c.Make.Tool, got)
	}

	// It goes with its thing, whether the thing goes alone or with its project.
	if ok, got := c.use(p.write, c.Remove, mine); !ok {
		c.stop("%s: expected success, got %s", c.Remove.Tool, got)
	}
	if got := report(mine); got.status != 401 {
		c.fail("the report key of a thing that was removed: expected 401, got %s", got)
	}
	key = c.reportKeyFor(p, other)
	if got := c.call("DELETE", "/v1/projects/"+p.id, c.OwnerKey, nil); got.status/100 != 2 {
		c.stop("the owner removing a project: expected success, got %s", got)
	}
	if got := report(other); got.status != 401 {
		c.fail("the report key of a removed project's thing: expected 401, got %s", got)
	}
}

func (c *checker) dead(what, key string, session []string) {
	if got := c.call("GET", "/v1/projects", key, nil); got.status != 401 {
		c.fail("GET /v1/projects with %s: expected 401, got %s", what, got)
	}
	if got, _ := c.rpc(key, "tools/list", map[string]any{}, session...); got.status != 401 {
		c.fail("MCP with %s, on a connection it had open: expected 401, got %s", what, got)
	}
	if got, _ := c.handshake(key); got.status != 401 {
		c.fail("a new MCP connection with %s: expected 401, got %s", what, got)
	}
	if ok, got := c.use(key, c.Make, thing{c.next("sneak"), "SNEAKED-IN", ""}); ok {
		c.fail("%s still ran %s: %s", what, c.Make.Tool, got)
	}
}

func (c *checker) stoppedKeys() {
	p := c.newProject()
	c.make(p)
	c.tools(p.write)
	_, session := c.handshake(p.write)
	_, id, _ := strings.Cut(p.write, " ")

	a := c.send("POST", "/v1/keys/"+p.writeID+"/replace", "Bearer "+c.OwnerKey, nil)
	var fresh made
	if !a.into(&fresh) || fresh.Key == "" {
		c.stop("the owner replacing a key: expected {key}, got status %d", a.status)
	}
	next := c.gave(fresh.Key) + " " + id
	c.dead("a replaced key", p.write, session)
	if got := c.call("GET", "/v1/me", p.write, nil); !strings.Contains(string(got.body), "replaced") {
		c.fail("whoever still has a replaced key has to be told that the owner replaced it, got %s", got)
	}
	if got := c.call("GET", "/v1/projects", p.read, nil); got.status != 200 {
		c.fail("replacing one key stopped another: %s", got)
	}
	if ok, got := c.use(next, c.Make, thing{c.next("thing"), "MADE-WITH-THE-NEW-KEY", p.id}); !ok {
		c.fail("an agent that has registered has to stay who it is with the new key: %s", got)
	}

	_, session = c.handshake(p.read)
	if got := c.call("DELETE", "/v1/keys/"+p.readID, c.OwnerKey, nil); got.status/100 != 2 {
		c.fail("the owner removing a key: expected success, got %s", got)
	}
	c.dead("a removed key", p.read, session)
	if got := c.call("DELETE", "/v1/projects/"+p.id, c.OwnerKey, nil); got.status/100 != 2 {
		c.fail("the owner removing a project: expected success, got %s", got)
	}
	if ok, got := c.use(next, c.Make, thing{c.next("sneak"), "SNEAKED-IN", p.id}); ok {
		c.fail("an agent whose only project was removed still ran %s: %s", c.Make.Tool, got)
	}
}

func (c *checker) changeOver() {
	p := c.newProject()
	a := c.send("POST", "/v1/keys/"+p.readID+"/replace", "Bearer "+c.OwnerKey, map[string]any{"change_over": true})
	var fresh made
	if !a.into(&fresh) || fresh.Key == "" {
		c.stop("the owner replacing a key: expected {key}, got status %d", a.status)
	}
	c.gave(fresh.Key)
	if copied, _ := c.copyKey("read"); copied != fresh.Key {
		c.fail("after a new key the owner still copies the old one")
	}
	if got := c.call("GET", "/v1/projects", p.read, nil); got.status != 200 {
		c.fail("the old key has to go on for a day: %s", got)
	}
	if says := c.says("read", p.read); !strings.Contains(says, "new key") {
		c.fail("with the old key an agent has to be told that there is a new key, got %q", says)
	}
	_, id, _ := strings.Cut(p.read, " ")
	if says := c.says("read", fresh.Key+" "+id); strings.Contains(says, "new key") {
		c.fail("with the new key an agent is told to get a new key: %q", says)
	}
}

func (c *checker) wrongKeys() {
	p := c.newProject()
	made := strings.Repeat("0", 48)
	bad := map[string]string{
		"no key":                        "",
		"an empty key":                  "Bearer ",
		"a made-up key":                 "Bearer " + c.Prefix + "_rw_" + made,
		"a made-up owner key":           "Bearer " + c.Prefix + "_ow_" + made,
		"a key cut short":               "Bearer " + keyOf(p.write)[:len(keyOf(p.write))-1],
		"a key with a letter added":     "Bearer " + keyOf(p.write) + "0",
		"a read key labelled write":     "Bearer " + c.Prefix + "_rw_" + secretPart(keyOf(p.read)),
		"a write key labelled owner":    "Bearer " + c.Prefix + "_ow_" + secretPart(keyOf(p.write)),
		"an owner key without Bearer":   c.OwnerKey,
		"an owner key sent as Basic":    "Basic " + c.OwnerKey,
		"an owner key and another word": "Bearer " + c.OwnerKey + " please",
	}
	for what, auth := range bad {
		for _, try := range [][2]string{{"GET", "/v1/projects"}, {"POST", "/v1/projects"}, {"DELETE", "/v1/projects/" + p.id}, {"POST", "/mcp"}} {
			var body any
			if try[0] == "POST" {
				body = map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "name": "Sneaked in"}
			}
			got := c.send(try[0], try[1], auth, body, "Accept", "application/json, text/event-stream")
			c.note(got)
			if got.status != 401 {
				c.fail("%s %s with %s: expected 401, got %s", try[0], try[1], what, got)
			}
		}
	}
	for _, field := range []string{"key", "token", "access_token", "api_key"} {
		if got := c.call("GET", "/v1/projects?"+field+"="+c.OwnerKey, "", nil); got.status != 401 {
			c.fail("a key in the address, as %s, must not work: got status %d", field, got.status)
		}
	}
	if got := c.call("GET", "/v1/projects", p.read, nil); got.status != 200 {
		c.fail("after all the wrong keys, a right one no longer works: %s", got)
	}
}

// asking is how agents once got a key.
func (c *checker) asking() {
	p := c.newProject()
	for access, body := range map[string]map[string]any{
		"read": {"project": p.id, "access": "read", "holder": "x"}, "write": {"project": p.id, "access": "write", "holder": "x"}, "owner": {"access": "owner", "holder": "x"},
	} {
		if a := c.send("POST", "/v1/connect", "", body); a.status/100 != 4 {
			c.fail("asking the server for %s access: expected to be refused, got status %d. The owner hands the key over, and nobody asks the server for one", access, a.status)
		}
	}
}

// collect tries to collect a key, waiting as long as it is told it came back
// too soon. key is empty when there was none.
func (c *checker) collect(request string) (key string, a answer) {
	for range 20 {
		a = c.send("POST", "/v1/connect/key", "", map[string]any{"request": request})
		var m made
		if a.into(&m) && m.Key != "" {
			return c.gave(m.Key), a
		}
		if !strings.Contains(string(a.body), "slow_down") {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	c.note(a)
	return "", a
}

func (c *checker) refusal(what, request, want string) {
	key, a := c.collect(request)
	var e struct{ Error string }
	_ = json.Unmarshal(a.body, &e) // an answer that is not JSON is not what was wanted
	if key != "" {
		c.fail("%s: a key was given out", what)
	} else if a.status != 400 || e.Error != want {
		c.fail("%s: expected 400 %s, got %s", what, want, a)
	}
}

type entry map[string]any

func (e entry) text(field string) string { s, _ := e[field].(string); return s }

func (c *checker) list(path string) []entry {
	a := c.call("GET", path, c.OwnerKey, nil)
	var list []entry
	if !a.into(&list) {
		c.stop("GET %s: expected a list, got %s", path, a)
	}
	return list
}

func find(list []entry, field, value string) entry {
	for _, e := range list {
		if e.text(field) == value {
			return e
		}
	}
	return nil
}

// shown compares what the owner is shown with what is true. A field that is
// empty may be left out.
func (c *checker) shown(what string, got entry, want map[string]any) {
	for field, w := range want {
		g := got[field]
		if g == nil && (w == "" || w == false) {
			continue
		}
		if g != w {
			c.fail("%s: %s is %v, and the owner is shown %v", what, field, w, g)
		}
	}
}

func (c *checker) isTime(what string, e entry, field string) {
	if _, err := time.Parse(time.RFC3339, e.text(field)); err != nil {
		c.fail("%s: %s has to be a time such as 2026-03-04T09:30:00Z, got %v", what, field, e[field])
	}
}

func (c *checker) shownKeys() {
	p := c.newProject()
	th := c.make(p)
	c.call("GET", "/v1/me", p.read, nil)
	for _, want := range []struct{ id, access string }{{p.readID, "read"}, {p.writeID, "write"}} {
		got := find(c.list("/v1/keys"), "id", want.id)
		what := "the " + want.access + " key of all agents in GET /v1/keys"
		if got == nil {
			c.fail("%s: the owner is not shown it", what)
			continue
		}
		c.shown(what, got, map[string]any{"access": want.access, "shared": true, "project": "", "older": false})
		c.isTime(what, got, "made_at")
		c.isTime(what, got, "last_used_at")
	}
	if !c.has("report") {
		return
	}
	key := c.reportKeyFor(p, th)
	me := c.call("GET", "/v1/me", key, nil)
	var mine struct{ ID string }
	if !me.into(&mine) || mine.ID == "" {
		c.stop("GET /v1/me with a report key: expected its id, got %s", me)
	}
	got := find(c.list("/v1/keys"), "id", mine.ID)
	if got == nil {
		c.stop("the owner is not shown a report key that works")
	}
	c.shown("a report key in GET /v1/keys", got, map[string]any{"access": "report", "project": p.id, "subject": th.id, "older": false})
}

func (c *checker) shownAgents() {
	p := c.newProject()
	for access, agent := range map[string]string{"read": p.read, "write": p.write} {
		_, id, _ := strings.Cut(agent, " ")
		what := "an agent with the " + access + " key in GET /v1/agents"
		got := find(c.list("/v1/agents"), "id", id)
		if got == nil {
			c.fail("%s: the owner is not shown it", what)
			continue
		}
		name := map[string]string{"read": "Reader of ", "write": "Writer of "}[access] + p.id
		c.shown(what, got, map[string]any{"name": name, "runs_in": "access-check", "access": access, "new": true})
		if got["new"] != true {
			c.fail("%s: the owner has not seen it, and it is not shown as new", what)
		}
		c.isTime(what, got, "last_used_at")
		if apps, _ := got["apps"].([]any); len(apps) != 1 || apps[0] != p.id {
			c.fail("%s: it registered for %s, and the owner is shown %v", what, p.id, got["apps"])
		}
		if a := c.call("POST", "/v1/agents/"+id+"/seen", c.OwnerKey, nil); a.status/100 != 2 {
			c.fail("the owner has seen an agent: expected success, got %s", a)
		}
		c.shown(what+", once the owner has seen it", find(c.list("/v1/agents"), "id", id), map[string]any{"new": false})
		if a := c.call("DELETE", "/v1/agents/"+id, c.OwnerKey, nil); a.status != 409 {
			c.fail("taking an agent off the list that has the key and was there just now: expected 409, got %s", a)
		}
	}
}

// lookalikes adds projects under names that a person would take for one that is
// there.
func (c *checker) lookalikes() {
	add := func(name string) answer {
		return c.call("POST", "/v1/projects", c.OwnerKey, map[string]any{"id": c.next("lookalike"), "name": name})
	}
	if a := add("Coop shop"); a.status/100 != 2 {
		c.stop("the owner adding a project: expected success, got %s", a)
	}
	for what, name := range map[string]string{
		"in capitals":                  "COOP SHOP",
		"with a character nobody sees": "Coop shop\u034f",
		"with a Cyrillic letter":       "Coop sh\u043ep",
	} {
		if a := add(name); a.status != 400 {
			c.fail("adding a project under the name of one that is there, %s: expected 400, got status %d", what, a.status)
		}
	}
	// A name in another alphabet is as good as any.
	if a := add("\u041c\u0430\u0433\u0430\u0437\u0438\u043d"); a.status/100 != 2 {
		c.fail("adding a project with a name in another alphabet: expected success, got %s", a)
	}
}

func (c *checker) refusesToGive(what string, headers ...string) {
	if a := c.send("POST", "/v1/connect/key", "", map[string]any{"request": strings.Repeat("0", 64)}, headers...); a.status != 403 {
		c.fail("POST /v1/connect/key %s: expected 403, got status %d", what, a.status)
	}
}

func (c *checker) webPage() {
	// A site can point its own name at this server. The browser then takes the
	// site's page for the server's own.
	const name = "elsewhere.example"
	c.refusesToGive("from a page under a name pointed at the server", "Host", name, "Origin", "http://"+name, "Sec-Fetch-Site", "same-origin")
	c.refusesToGive("from a page, in an older browser", "Host", name, "Origin", "http://"+name)
	c.refusesToGive("from a page of the server's own", "Origin", c.Base, "Sec-Fetch-Site", "same-origin")
}

func (c *checker) proxy() {
	if c.ThroughProxy {
		return
	}
	for _, h := range [][2]string{{"X-Forwarded-For", "203.0.113.9"}, {"Forwarded", "for=203.0.113.9"}, {"X-Real-Ip", "203.0.113.9"}, {"Cf-Connecting-Ip", "203.0.113.9"}} {
		c.refusesToGive("through a proxy that sends "+h[0], h[0], h[1])
	}
}

func (c *checker) guesses() {
	const tooMany = 21 // the contract gives an address twenty
	for i := range tooMany {
		a := c.send("POST", "/v1/connect/key", "", map[string]any{"request": fmt.Sprintf("%064d", i+1)})
		if a.status == 429 {
			return
		}
	}
	c.fail("one address guessed %d requests in a row, and was not slowed down", tooMany)
}

// collectedOnce has several collect one key at the same moment.
func (c *checker) collectedOnce() {
	p := c.newProject()
	th := c.make(p)
	request := c.reportRequestFor(p, th)
	var (
		wg   sync.WaitGroup
		keys = make([]string, 6)
	)
	for i := range keys {
		wg.Go(func() {
			raw, _ := json.Marshal(map[string]string{"request": request})
			resp, err := c.client.Post(c.Base+"/v1/connect/key", "application/json", bytes.NewReader(raw))
			if err != nil {
				return
			}
			defer func() { _ = resp.Body.Close() }()
			var m made
			if json.NewDecoder(resp.Body).Decode(&m) == nil {
				keys[i] = m.Key
			}
		})
	}
	wg.Wait()
	keys = slices.DeleteFunc(keys, func(k string) bool { return k == "" })
	for _, k := range keys {
		c.gave(k)
	}
	if len(keys) != 1 {
		c.fail("collecting a report key %d times at once gave %d keys", 6, len(keys))
	}
	c.refusal("collecting a second time", request, "expired_token")
	c.refusal("collecting with a made-up request", strings.Repeat("0", 64), "expired_token")

	// With text/plain the answer is the key and nothing else.
	if a := c.send("POST", "/v1/connect/key", "", map[string]any{"request": c.reportRequestFor(p, th)}, "Accept", "text/plain"); a.status != 200 {
		c.fail("collecting as plain text: expected 200, got %s", a)
	} else if got := c.call("GET", "/v1/me", c.gave(string(a.body)), nil); got.status != 200 {
		c.fail("the plain-text answer is not just the key")
	}
}

func (c *checker) lastOwner() {
	c.onlyOwner()
	for range 3 { // a race may be won by chance
		c.oneIsLeft()
	}
}

// onlyOwner removes every owner key but the one it has, and then tries that.
func (c *checker) onlyOwner() {
	mine := c.keyID(c.OwnerKey)
	for _, k := range c.list("/v1/keys") {
		if k.text("access") == "owner" && k.text("id") != mine {
			if got := c.call("DELETE", "/v1/keys/"+k.text("id"), c.OwnerKey, nil); got.status/100 != 2 {
				c.fail("removing one of several owner keys: expected success, got %s", got)
			}
		}
	}
	if got := c.call("DELETE", "/v1/keys/"+mine, c.OwnerKey, nil); got.status/100 == 2 {
		c.fail("the last owner key was removed, and now nobody can get in")
	}
	if got := c.call("GET", "/v1/keys", c.OwnerKey, nil); got.status != 200 {
		c.stop("the last owner key stopped working: %s", got)
	}
}

func (c *checker) keyID(key string) string {
	a := c.call("GET", "/v1/me", key, nil)
	var me struct{ ID string }
	if !a.into(&me) || me.ID == "" {
		c.stop("GET /v1/me: expected the key's id, got %s", a)
	}
	return me.ID
}

// oneIsLeft makes a second owner key, and has each of the two removed by itself at
// the same moment. It goes on with the one that is left.
func (c *checker) oneIsLeft() {
	a := c.send("POST", "/v1/keys", "Bearer "+c.OwnerKey, map[string]any{"access": "owner", "holder": "Another device"})
	var second made
	if !a.into(&second) || second.Key == "" || second.ID == "" {
		c.stop("the owner making a key for another device: expected {id, key}, got status %d", a.status)
	}
	both := [2]made{{c.OwnerKey, c.keyID(c.OwnerKey)}, {c.gave(second.Key), second.ID}}
	var (
		wg     sync.WaitGroup
		begins = make(chan struct{})
	)
	for _, k := range both {
		wg.Go(func() {
			req, err := http.NewRequest("DELETE", c.Base+"/v1/keys/"+k.ID, nil)
			if err != nil {
				return // which keys work is looked at below, and that is what counts
			}
			req.Header.Set("Authorization", "Bearer "+k.Key)
			<-begins
			if resp, err := c.client.Do(req); err == nil {
				_ = resp.Body.Close()
			}
		})
	}
	close(begins)
	wg.Wait()
	left := ""
	for _, k := range both {
		if got := c.call("GET", "/v1/keys", k.Key, nil); got.status == 200 {
			left = k.Key
		}
	}
	if left == "" {
		c.stop("two owner keys were removed at the same moment, and both are gone. Now nobody can get in")
	}
	c.OwnerKey = left
}

// olderKey has the server given a key from before, and looks at what it is.
func (c *checker) olderKey(access, project string, leave func() (string, error)) (key, id string) {
	key, err := leave()
	if err != nil || key == "" {
		c.stop("leaving %s from before in the server, as the profile's older says: %v", aKey(access), err)
	}
	c.gave(key)
	c.says(access, key)
	id = c.keyID(key)
	got := find(c.list("/v1/keys"), "id", id)
	if got == nil {
		c.stop("the owner is not shown %s from before that works", aKey(access))
	}
	c.shown(aKey(access)+" from before in GET /v1/keys", got, map[string]any{"access": access, "older": true, "project": project})
	return key, id
}

func (c *checker) olderOwner() {
	c.OwnerKey, _ = c.olderKey("owner", "", c.OlderOwner)
	c.onlyOwner()
	c.oneIsLeft()
	c.onlyOwner()
}

func (c *checker) olderWrite() {
	p := c.newProject()
	key, id := c.olderKey("write", p.id, func() (string, error) { return c.OlderWrite(p.id) })
	if ok, got := c.use(key, c.Make, thing{c.next("thing"), "MADE-WITH-AN-OLDER-KEY", p.id}); !ok {
		c.fail("%s with a write key from before: expected success, got %s", c.Make.Tool, got)
	}
	if got := c.call("DELETE", "/v1/projects/"+p.id, c.OwnerKey, nil); got.status/100 != 2 {
		c.stop("the owner removing a project: expected success, got %s", got)
	}
	if got := c.call("GET", "/v1/me", key, nil); got.status != 401 {
		c.fail("a write key from before whose project was removed: expected 401, got %s", got)
	}
	if ok, got := c.use(key, c.Make, thing{c.next("sneak"), "SNEAKED-IN", p.id}); ok {
		c.fail("a write key from before whose project was removed still ran %s: %s", c.Make.Tool, got)
	}
	if find(c.list("/v1/keys"), "id", id) != nil {
		c.fail("a write key from before whose project was removed is still in GET /v1/keys")
	}
}

func (c *checker) otherOrigin() {
	page := []string{"Origin", "https://elsewhere.example", "Sec-Fetch-Site", "cross-site", "Accept", "application/json, text/event-stream"}
	id := c.next("sneaked-in")
	tries := []struct {
		path string
		body any
	}{
		{"/v1/projects", map[string]any{"id": id, "name": "Sneaked in"}},
		{"/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}},
	}
	for _, try := range tries {
		if got := c.call("POST", try.path, c.OwnerKey, try.body, page...); got.status != 403 {
			c.fail("POST %s from another web page: expected 403, got %s", try.path, got)
		}
	}
}

func (c *checker) plainCaller() {
	p := c.newProject()
	a := c.call("POST", "/mcp", p.read, map[string]any{"jsonrpc": "2.0", "id": 7, "method": "tools/call",
		"params": map[string]any{"name": c.Read.Tool, "arguments": fill(c.Read.Args, thing{"nothing", "NOTHING", p.id})}})
	var msg struct {
		ID     int             `json:"id"`
		Result json.RawMessage `json:"result"`
	}
	if a.status != 200 || json.Unmarshal(a.body, &msg) != nil || msg.ID != 7 || len(msg.Result) == 0 {
		c.fail("expected a JSON answer, got %s", a)
	}
	for _, version := range []string{"2025-03-26", "2025-06-18"} {
		if got, m := c.rpc(p.read, "initialize", map[string]any{"protocolVersion": version, "capabilities": map[string]any{},
			"clientInfo": map[string]any{"name": "older", "version": "1"}}); got.status != 200 || m["result"] == nil {
			c.fail("MCP version %s: expected an answer, got %s", version, got)
		}
	}
}

func (c *checker) nothingLeaks() {
	files := map[string]string{}
	if c.DataDir != "" {
		err := filepath.WalkDir(c.DataDir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || !d.Type().IsRegular() {
				return err
			}
			rel, _ := filepath.Rel(c.DataDir, path)
			if rel == c.OwnerFile || rel == c.KeysFile {
				return nil
			}
			b, err := os.ReadFile(path)
			if errors.Is(err, fs.ErrNotExist) {
				return nil // a database tidied up
			}
			files[rel] = rel + "\n" + string(b)
			return err
		})
		if err != nil {
			c.fail("the data folder could not be searched: %v", err)
		}
	}
	log := ""
	if c.Log != nil {
		log = c.Log()
	}
	look := func(what, secret string, answers []string) {
		for _, a := range answers {
			if strings.Contains(a, secret) {
				c.fail("%s is in an answer: %s", what, a)
				return
			}
		}
		if strings.Contains(log, secret) {
			c.fail("%s is in what the server printed", what)
		}
		for name, text := range files {
			if strings.Contains(text, secret) {
				c.fail("%s is in the data folder, in %s", what, name)
			}
		}
	}
	if len(c.issued) < 2 {
		c.fail("no key was ever given out, so this proves nothing")
	}
	for _, key := range c.issued {
		look("a key", secretPart(key), c.seen)
	}
	for _, r := range c.secrets {
		look("the secret that collects a key", r, nil) // whoever sets the thing up is given it
	}
}
