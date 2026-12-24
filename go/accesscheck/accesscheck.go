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
	// OwnerFile is where the server leaves the first owner key. Without it, the
	// first owner asks for a key, and Allow is run with {phrase} and {data}.
	OwnerFile string   `json:"owner_file"`
	Allow     []string `json:"allow"`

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
	// ThroughProxy says that this server is started to give keys out through a
	// proxy. Without it, it must not.
	ThroughProxy bool `json:"through_proxy"`
	// Report sends a reading about a thing with the key that Make's answer
	// gives out as report_key_request.
	Report *struct {
		Path string         `json:"path"`
		Body map[string]any `json:"body"`
	} `json:"report"`

	// Without names the parts of the contract this server does not have yet:
	// connect, keys, report. Whatever is not named has to be there.
	Without []string `json:"without"`
}

// Target is a server that is already running.
type Target struct {
	Base     string // its address, with no path
	OwnerKey string
	DataDir  string        // searched for keys that should not be there
	Log      func() string // what the server has printed so far
	// Wait lets time pass, to see a request run out. Without it that is
	// skipped, and the result says so.
	Wait func(time.Duration)
	// Patience is the longest that Wait may take. What takes longer is skipped
	// too. There is no limit when it is zero.
	Patience time.Duration
}

// Result is how one part of the contract went.
type Result struct {
	Part    string
	Failed  []string // what was wrong. Empty when it passed
	Absent  bool     // the profile says the server does not have it yet
	Skipped bool     // there was no way to wait that long
}

type checker struct {
	Profile
	Target
	client *http.Client

	mu      sync.Mutex
	issued  []string // every key this has been given
	secrets []string // every request secret
	seen    []string // every answer that has no business showing a key
	fails   []string
	id      int
	early   []asked // asked first, to see them run out at the end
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
		{"an agent is told at once which access it has", "", c.told},
		{"a refused call says which access it needs", "", c.refusals},
		{"the guide leads from the address to a key", "connect", c.guide},
		{"a report key reports on its one thing, and nothing else", "report", c.reportKey},
		{"a replaced or removed key stops at the next call", "", c.stoppedKeys},
		{"no key, or a wrong one, is refused", "", c.wrongKeys},
		{"a key is collected once, by whoever asked, after the owner allows it", "connect", c.requests},
		{"the owner is shown who asks, and for what", "connect", c.shownRequests},
		{"the owner is shown every key, whose it is and what it may do", "keys", c.shownKeys},
		{"one project can't pass for another", "connect", c.lookalikes},
		{"only an owner can allow another owner", "connect", c.ownerRequest},
		{"a web page can't ask for a key", "connect", c.webPage},
		{"keys are not given out through a proxy unless the server is told to", "connect", c.proxy},
		{"the last owner key can't be removed", "keys", c.lastOwner},
		{"another web page is refused", "", c.otherOrigin},
		{"a caller that sends no Accept header and no handshake is answered", "", c.plainCaller},
		{"one address can't take every waiting place", "connect", c.flood},
		{runsOut, "connect", c.expired},
		{reportRunsOut, "report", c.reportExpired},
		{"guessing is slowed down", "connect", c.guesses},         // it shuts this address out for a while
		{"no key is shown, logged or stored", "", c.nothingLeaks}, // last, to cover the rest
	}
	if c.has("connect") && t.Wait != nil {
		c.askEarly()
	}
	var out []Result
	for _, part := range parts {
		if part.needs != "" && slices.Contains(p.Without, part.needs) {
			out = append(out, Result{Part: part.name, Absent: true})
			continue
		}
		if c.tooLong(part.name) {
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
	runsOut       = "a request runs out, allowed or not"
	reportRunsOut = "a report key that nobody collects in ten minutes is not given out"

	requestLife = 24 * time.Hour
	reportLife  = 10 * time.Minute
)

// tooLong reports whether a part is one that waits, and there is no way to.
func (c *checker) tooLong(part string) bool {
	wait := map[string]time.Duration{runsOut: requestLife, reportRunsOut: reportLife}[part]
	return wait > 0 && (c.Wait == nil || c.Patience > 0 && wait > c.Patience)
}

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
	if key != "" {
		auth = "Bearer " + key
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

// newProject adds a project with a read and a write key.
func (c *checker) newProject() project {
	p := project{id: c.next("project")}
	a := c.send("POST", "/v1/projects", "Bearer "+c.OwnerKey, map[string]any{"id": p.id, "name": strings.ToUpper(p.id)})
	var both struct {
		Read  string `json:"read_key"`
		Write string `json:"write_key"`
	}
	if !a.into(&both) {
		c.stop("the owner adding a project: expected success, got %s", a)
	}
	if !c.has("keys") {
		if both.Read == "" || both.Write == "" {
			c.stop("a server without /v1/keys gives a project's keys as it is added")
		}
		p.read, p.write = c.gave(both.Read), c.gave(both.Write)
		return p
	}
	p.read, p.readID = c.newKey("read", p.id, "Reader")
	p.write, p.writeID = c.newKey("write", p.id, "Writer")
	return p
}

type made struct {
	Key string `json:"key"`
	ID  string `json:"id"`
}

func (c *checker) newKey(access, project, holder string) (key, id string) {
	a := c.send("POST", "/v1/keys", "Bearer "+c.OwnerKey, map[string]any{"access": access, "project": project, "holder": holder})
	var m made
	if !a.into(&m) || m.Key == "" || m.ID == "" {
		c.stop("the owner making a %s key: expected {id, key}, got status %d", access, a.status)
	}
	return c.gave(m.Key), m.ID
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
		{"POST", "/v1/projects", map[string]any{"id": "sneaked-in", "name": "Sneaked in"}},
		{"DELETE", "/v1/projects/" + victim.id, nil},
		{"DELETE", "/v1/projects/" + p.id, nil},
	}
	if c.has("keys") {
		tries = append(tries,
			attempt{"GET", "/v1/keys", nil},
			attempt{"POST", "/v1/keys", map[string]any{"access": "owner", "holder": "Sneak"}},
			attempt{"POST", "/v1/keys", map[string]any{"access": "write", "project": p.id, "holder": "Sneak"}},
			attempt{"POST", "/v1/keys/" + victim.writeID + "/replace", nil},
			attempt{"DELETE", "/v1/keys/" + victim.writeID, nil})
	} else {
		tries = append(tries, attempt{"POST", "/v1/projects/" + p.id + "/keys", map[string]any{"access": "write"}})
	}
	if c.has("connect") {
		tries = append(tries, attempt{"GET", "/v1/requests", nil})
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
		"how to ask for a key":                                     c.Base + "/v1/connect",
		"how to collect it":                                        c.Base + "/v1/connect/key",
		"how an agent sees which access it was given":              c.Base + "/v1/me",
		"where the tools are":                                      c.Base + "/mcp",
		"under which name to ask the owner for a key it can't get": env,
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
	for _, path := range []string{"/v1/projects", "/v1/keys", "/v1/requests"} {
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

	path, body := "/v1/projects/"+p.id+"/keys", any(map[string]any{"access": "write"})
	if c.has("keys") {
		path, body = "/v1/keys/"+p.writeID+"/replace", nil
	}
	a := c.send("POST", path, "Bearer "+c.OwnerKey, body)
	var fresh made
	if !a.into(&fresh) || fresh.Key == "" {
		c.stop("the owner replacing a key: expected {key}, got status %d", a.status)
	}
	c.gave(fresh.Key)
	c.dead("a replaced key", p.write, session)
	if got := c.call("GET", "/v1/projects", p.read, nil); got.status != 200 {
		c.fail("replacing one key stopped another: %s", got)
	}
	if ok, got := c.use(fresh.Key, c.Make, thing{c.next("thing"), "MADE-WITH-THE-NEW-KEY", p.id}); !ok {
		c.fail("the new key does not work: %s", got)
	}

	if c.has("keys") {
		_, session := c.handshake(p.read)
		if got := c.call("DELETE", "/v1/keys/"+p.readID, c.OwnerKey, nil); got.status/100 != 2 {
			c.fail("the owner removing a key: expected success, got %s", got)
		}
		c.dead("a removed key", p.read, session)
	}
	_, session = c.handshake(fresh.Key)
	if got := c.call("DELETE", "/v1/projects/"+p.id, c.OwnerKey, nil); got.status/100 != 2 {
		c.fail("the owner removing a project: expected success, got %s", got)
	}
	c.dead("a removed project's key", fresh.Key, session)
}

func (c *checker) wrongKeys() {
	p := c.newProject()
	made := strings.Repeat("0", 48)
	bad := map[string]string{
		"no key":                        "",
		"an empty key":                  "Bearer ",
		"a made-up key":                 "Bearer " + c.Prefix + "_rw_" + made,
		"a made-up owner key":           "Bearer " + c.Prefix + "_ow_" + made,
		"a key cut short":               "Bearer " + p.write[:len(p.write)-1],
		"a key with a letter added":     "Bearer " + p.write + "0",
		"a read key labelled write":     "Bearer " + c.Prefix + "_rw_" + secretPart(p.read),
		"a write key labelled owner":    "Bearer " + c.Prefix + "_ow_" + secretPart(p.write),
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

type asked struct {
	Request   string `json:"request"`
	Phrase    string `json:"phrase"`
	ExpiresIn int    `json:"expires_in"`
	Interval  int    `json:"interval"`
}

func (c *checker) ask(body map[string]any) asked {
	a := c.send("POST", "/v1/connect", "", body)
	var r asked
	if !a.into(&r) || len(r.Request) < 32 || r.Phrase == "" || r.ExpiresIn <= 0 || r.Interval <= 0 {
		c.stop("POST /v1/connect: expected {request, phrase, expires_in, interval}, got status %d", a.status)
	}
	c.secrets = append(c.secrets, r.Request)
	return r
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

// waiting finds a request in the owner's list by its phrase.
func (c *checker) waiting(phrase string) string {
	r := find(c.list("/v1/requests"), "phrase", phrase)
	if r.text("id") == "" {
		c.stop("the owner is not shown the request with the phrase the asker was given")
	}
	return r.text("id")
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

// waitsADay goes by what the server says, since few can wait to see it.
func (c *checker) waitsADay(what string, shown entry, r asked) {
	if r.ExpiresIn != int(requestLife.Seconds()) {
		c.fail("%s: expires_in is %d, expected a day", what, r.ExpiresIn)
	}
	from, _ := time.Parse(time.RFC3339, shown.text("asked_at")) // isTime says when it is none
	until, _ := time.Parse(time.RFC3339, shown.text("expires_at"))
	if off := until.Sub(from) - requestLife; off.Abs() > time.Second {
		c.fail("%s: the owner is shown that it waits %s, expected a day", what, until.Sub(from))
	}
}

func (c *checker) shownRequests() {
	there := c.newProject()
	fresh := c.next("fresh")
	for _, want := range []map[string]any{
		{"access": "write", "project": fresh, "project_name": "Fresh one", "new_project": true, "holder": "Agent on a laptop"},
		{"access": "read", "project": there.id, "project_name": strings.ToUpper(there.id), "new_project": false, "holder": "Agent on a server"},
		{"access": "owner", "project": "", "project_name": "", "new_project": false, "holder": "A second Mac"},
	} {
		body := map[string]any{"access": want["access"], "holder": want["holder"]}
		if want["project"] != "" {
			// The name of a project that is there is the owner's, whatever the asker says.
			body["project"], body["name"] = want["project"], "Fresh one"
		}
		r := c.ask(body)
		id := c.waiting(r.Phrase)
		got := find(c.list("/v1/requests"), "id", id)
		what := fmt.Sprintf("a request for %s access in GET /v1/requests", want["access"])
		c.shown(what, got, want)
		c.isTime(what, got, "asked_at")
		c.isTime(what, got, "expires_at")
		c.waitsADay(what, got, r)
		if a := c.reply(c.OwnerKey, id, map[string]any{"allow": true}); a.status/100 != 2 {
			c.stop("allowing it: expected success, got %s", a)
		}
		key, a := c.collect(r.Request)
		if key == "" {
			c.stop("collecting it: expected a key, got %s", a)
		}
		if c.has("keys") {
			if find(c.list("/v1/requests"), "id", id) != nil {
				c.fail("a request that was allowed is still shown as waiting")
			}
			c.shown("the key it gave in GET /v1/keys", find(c.list("/v1/keys"), "holder", want["holder"].(string)),
				map[string]any{"access": want["access"], "project": want["project"], "holder": want["holder"], "older": false})
		}
	}
}

func (c *checker) shownKeys() {
	p := c.newProject()
	th := c.make(p)
	c.call("GET", "/v1/me", p.read, nil)
	for _, want := range []struct{ id, access, holder string }{{p.readID, "read", "Reader"}, {p.writeID, "write", "Writer"}} {
		got := find(c.list("/v1/keys"), "id", want.id)
		what := "a " + want.access + " key in GET /v1/keys"
		if got == nil {
			c.fail("%s: the owner is not shown it", what)
			continue
		}
		c.shown(what, got, map[string]any{"access": want.access, "project": p.id, "holder": want.holder, "older": false})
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

// lookalikes asks under names that a person would take for one that is there.
func (c *checker) lookalikes() {
	const there = "Coop shop"
	id := c.next("lookalike")
	if a := c.call("POST", "/v1/projects", c.OwnerKey, map[string]any{"id": id, "name": there}); a.status/100 != 2 {
		c.stop("the owner adding a project: expected success, got %s", a)
	}
	for what, name := range map[string]string{
		"in capitals":                  "COOP SHOP",
		"with a character nobody sees": "Coop shop\u034f",
		"with a Cyrillic letter":       "Coop sh\u043ep",
	} {
		if a := c.send("POST", "/v1/connect", "", map[string]any{"project": c.next("other"), "name": name, "access": "read", "holder": "x"}); a.status != 400 {
			c.fail("asking under the name of a project that is there, %s: expected 400, got status %d", what, a.status)
		}
	}
	// A name in another alphabet is as good as any.
	r := c.ask(map[string]any{"project": c.next("other"), "name": "\u041c\u0430\u0433\u0430\u0437\u0438\u043d", "access": "read", "holder": "\u7530\u4e2d\u306eMac"})
	c.reply(c.OwnerKey, c.waiting(r.Phrase), map[string]any{"allow": false})

	// Two ask for one id, as different projects. The owner allows the first, and
	// still has the other on the screen.
	id = c.next("contested")
	first := c.ask(map[string]any{"project": id, "name": "Orchard", "access": "write", "holder": "x"})
	second := c.ask(map[string]any{"project": id, "name": "Tannery", "access": "write", "holder": "y"})
	late := c.waiting(second.Phrase)
	if a := c.reply(c.OwnerKey, c.waiting(first.Phrase), map[string]any{"allow": true}); a.status/100 != 2 {
		c.stop("allowing the first of two requests for a new project: expected success, got %s", a)
	}
	if a := c.reply(c.OwnerKey, late, map[string]any{"allow": true}); a.status/100 == 2 {
		c.fail("the owner allowed a new project called Tannery, and that gave access to one called Orchard")
	}
	c.refusal("collecting a request for a new project after another got its id", second.Request, "expired_token")
	if key, a := c.collect(first.Request); key == "" {
		c.fail("collecting the request that added the project: expected a key, got %s", a)
	}
}

var connects = []string{"/v1/connect", "/v1/connect/key"}

func (c *checker) refusesToAsk(what string, headers ...string) {
	for _, path := range connects {
		body := map[string]any{"project": c.next("sneak"), "access": "read", "holder": "x", "request": strings.Repeat("0", 64)}
		if a := c.send("POST", path, "", body, headers...); a.status != 403 {
			c.fail("POST %s %s: expected 403, got status %d", path, what, a.status)
		}
	}
}

func (c *checker) webPage() {
	// A site can point its own name at this server. The browser then takes the
	// site's page for the server's own.
	const name = "elsewhere.example"
	c.refusesToAsk("from a page under a name pointed at the server", "Host", name, "Origin", "http://"+name, "Sec-Fetch-Site", "same-origin")
	c.refusesToAsk("from a page, in an older browser", "Host", name, "Origin", "http://"+name)
	c.refusesToAsk("from a page of the server's own", "Origin", c.Base, "Sec-Fetch-Site", "same-origin")
}

func (c *checker) proxy() {
	if c.ThroughProxy {
		return
	}
	for _, h := range [][2]string{{"X-Forwarded-For", "203.0.113.9"}, {"Forwarded", "for=203.0.113.9"}, {"X-Real-Ip", "203.0.113.9"}, {"Cf-Connecting-Ip", "203.0.113.9"}} {
		c.refusesToAsk("through a proxy that sends "+h[0], h[0], h[1])
	}
}

func (c *checker) flood() {
	const tooMany = 11 // the contract lets one address have ten
	for i := range tooMany {
		a := c.send("POST", "/v1/connect", "", map[string]any{"project": c.next("flood"), "access": "read", "holder": "x"})
		if a.status == 429 {
			if i == 0 {
				c.fail("one address could not ask at all")
			}
			return
		}
		var r asked
		if !a.into(&r) {
			c.stop("asking: expected success or 429, got %s", a)
		}
		c.secrets = append(c.secrets, r.Request)
	}
	c.fail("one address has more than ten requests waiting")
}

// askEarly asks twice before anything else, so that both have run out by the
// end: one the owner answers, and one they don't.
func (c *checker) askEarly() {
	defer func() { _ = recover() }() // the parts that ask say what is wrong
	waiting := c.ask(map[string]any{"project": c.next("early"), "access": "read", "holder": "Too late"})
	allowed := c.ask(map[string]any{"project": c.next("early"), "access": "read", "holder": "Never came back"})
	c.reply(c.OwnerKey, c.waiting(allowed.Phrase), map[string]any{"allow": true})
	c.early = []asked{waiting, allowed}
}

func (c *checker) expired() {
	if len(c.early) != 2 {
		c.stop("nothing could be asked for")
	}
	waiting, allowed := c.early[0], c.early[1]
	id := c.waiting(waiting.Phrase)
	c.Wait(time.Duration(max(waiting.ExpiresIn, allowed.ExpiresIn)+1) * time.Second)
	c.refusal("collecting a request nobody answered in time", waiting.Request, "expired_token")
	c.refusal("collecting an allowed request too late", allowed.Request, "expired_token")
	if find(c.list("/v1/requests"), "id", id) != nil {
		c.fail("the owner is still shown a request that ran out")
	}
	if got := c.reply(c.OwnerKey, id, map[string]any{"allow": true}); got.status/100 == 2 {
		c.fail("the owner could allow a request that ran out")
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

func (c *checker) reply(key, id string, body map[string]any) answer {
	return c.call("POST", "/v1/requests/"+id, key, body)
}

func (c *checker) me(key string) (access, project string) {
	a := c.call("GET", "/v1/me", key, nil)
	var m struct{ Access, Project string }
	if !a.into(&m) {
		c.stop("GET /v1/me: expected {access, project}, got %s", a)
	}
	return m.Access, m.Project
}

func (c *checker) requests() {
	first, second := c.next("asking"), c.next("asking")
	one := c.ask(map[string]any{"project": first, "name": strings.ToUpper(first), "access": "write", "holder": "Agent one"})
	two := c.ask(map[string]any{"project": second, "name": strings.ToUpper(second), "access": "write", "holder": "Agent two"})
	if one.Request == two.Request || one.Phrase == two.Phrase {
		c.fail("two requests at once share their secret or their phrase")
	}
	c.refusal("collecting before the owner answers", one.Request, "authorization_pending")

	if got := c.reply(c.OwnerKey, c.waiting(one.Phrase), map[string]any{"allow": true}); got.status/100 != 2 {
		c.stop("the owner allowing a request: expected success, got %s", got)
	}
	c.refusal("collecting one request after another was allowed", two.Request, "authorization_pending")

	// Several at once: one gets the key.
	var (
		wg   sync.WaitGroup
		keys = make([]string, 6)
	)
	for i := range keys {
		wg.Go(func() {
			raw, _ := json.Marshal(map[string]string{"request": one.Request})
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
	if len(keys) == 0 { // all were too soon after the last try
		if key, a := c.collect(one.Request); key == "" {
			c.stop("collecting an allowed request: expected a key, got %s", a)
		} else {
			keys = []string{key}
		}
	}
	for _, k := range keys {
		c.gave(k)
	}
	if len(keys) > 1 {
		c.fail("collecting an allowed request %d times at once gave %d keys", 6, len(keys))
	}
	if access, project := c.me(keys[0]); access != "write" || project != first {
		c.fail("the key collected is for %s access to %s, expected write access to %s", access, project, first)
	}
	if !strings.HasPrefix(keys[0], c.Prefix+"_rw_") {
		c.fail("a write key starts %s_rw_", c.Prefix)
	}
	c.refusal("collecting a second time", one.Request, "expired_token")

	// The owner may allow less than was asked.
	if got := c.reply(c.OwnerKey, c.waiting(two.Phrase), map[string]any{"allow": true, "access": "read"}); got.status/100 != 2 {
		c.fail("the owner allowing a write request as read: expected success, got %s", got)
	} else if key, a := c.collect(two.Request); key == "" {
		c.fail("collecting a request allowed as read: expected a key, got %s", a)
	} else if access, _ := c.me(key); access != "read" {
		c.fail("a request allowed as read gave a %s key", access)
	} else {
		c.says("read", key)
	}

	no := c.ask(map[string]any{"project": first, "access": "read", "holder": "Agent three"})
	id := c.waiting(no.Phrase)
	if got := c.reply(c.OwnerKey, id, map[string]any{"allow": true, "access": "write"}); got.status/100 == 2 {
		c.fail("a read request was allowed as write")
	}
	if got := c.reply(c.OwnerKey, id, map[string]any{"allow": false}); got.status/100 != 2 {
		c.fail("the owner refusing a request: expected success, got %s", got)
	}
	c.refusal("collecting after the owner refused", no.Request, "access_denied")
	c.refusal("collecting with a made-up request", strings.Repeat("0", 64), "expired_token")

	// With text/plain the answer is the key and nothing else.
	plain := c.ask(map[string]any{"project": first, "access": "read", "holder": "Agent four"})
	c.reply(c.OwnerKey, c.waiting(plain.Phrase), map[string]any{"allow": true})
	if a := c.send("POST", "/v1/connect/key", "", map[string]any{"request": plain.Request}, "Accept", "text/plain"); a.status != 200 {
		c.fail("collecting as plain text: expected 200, got %s", a)
	} else if access, _ := c.me(c.gave(string(a.body))); access != "read" {
		c.fail("the plain-text answer is not just the key")
	}
}

func (c *checker) ownerRequest() {
	p := c.newProject()
	r := c.ask(map[string]any{"access": "owner", "holder": "Another Mac"})
	id := c.waiting(r.Phrase)
	for who, key := range map[string]string{"a read key": p.read, "a write key": p.write, "no key": ""} {
		want := 403
		if key == "" {
			want = 401
		}
		if got := c.reply(key, id, map[string]any{"allow": true}); got.status != want {
			c.fail("allowing an owner with %s: expected %d, got %s", who, want, got)
		}
	}
	c.refusal("collecting an owner key nobody could allow", r.Request, "authorization_pending")
	if got := c.reply(c.OwnerKey, id, map[string]any{"allow": true}); got.status/100 != 2 {
		c.stop("an owner allowing another: expected success, got %s", got)
	}
	key, a := c.collect(r.Request)
	if key == "" {
		c.stop("collecting an owner key: expected a key, got %s", a)
	}
	if got := c.call("GET", "/v1/keys", key, nil); got.status != 200 {
		c.fail("the new owner key does not do what an owner's does: %s", got)
	}
}

func (c *checker) lastOwner() {
	a := c.call("GET", "/v1/keys", c.OwnerKey, nil)
	var keys []struct{ ID, Access string }
	if !a.into(&keys) {
		c.stop("GET /v1/keys: expected a list, got %s", a)
	}
	me := c.call("GET", "/v1/me", c.OwnerKey, nil)
	var mine struct{ ID string }
	if !me.into(&mine) || mine.ID == "" {
		c.stop("GET /v1/me: expected the key's id, got %s", me)
	}
	for _, k := range keys {
		if k.Access == "owner" && k.ID != mine.ID {
			if got := c.call("DELETE", "/v1/keys/"+k.ID, c.OwnerKey, nil); got.status/100 != 2 {
				c.fail("removing one of several owner keys: expected success, got %s", got)
			}
		}
	}
	if got := c.call("DELETE", "/v1/keys/"+mine.ID, c.OwnerKey, nil); got.status/100 == 2 {
		c.fail("the last owner key was removed, and now nobody can get in")
	}
	if got := c.call("GET", "/v1/keys", c.OwnerKey, nil); got.status != 200 {
		c.stop("the last owner key stopped working: %s", got)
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
	if c.has("connect") {
		tries = append(tries, struct {
			path string
			body any
		}{"/v1/connect", map[string]any{"project": id, "access": "write", "holder": "A web page"}})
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
			if rel == c.OwnerFile {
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
	look := func(what, secret string) {
		for _, a := range c.seen {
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
		look("a key", secretPart(key))
	}
	for _, r := range c.secrets {
		look("the secret that collects a key", r)
	}
}
