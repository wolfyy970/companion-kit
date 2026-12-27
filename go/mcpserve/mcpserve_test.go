package mcpserve

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	_ "modernc.org/sqlite"

	"github.com/wolfyy970/companion-kit/go/access"
)

// store is an app's, with nobody in it yet.
func store(t *testing.T) *access.Store {
	t.Helper()
	name := filepath.Join(t.TempDir(), "app.db")
	db, err := sql.Open("sqlite", name)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	s, err := access.Open(db, access.Config{App: "Notes", Prefix: "nt", KeyFile: name + "-keys"})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func server(t *testing.T) *Server[string] {
	return &Server[string]{
		Name: "notes", Version: "1", Access: store(t),
		Who: func(r *http.Request) (string, error) {
			switch raw, _ := access.Bearer(r); raw {
			case "read", "write":
				return raw, nil
			case "report":
				return "", fmt.Errorf("sees nothing: %w", access.ErrNotAllowed)
			case "broken":
				return "", errors.New("a private detail")
			}
			return "", access.ErrNoKey
		},
		May:          func(who string, t Tool[string]) bool { return t.ReadOnly || who == "write" },
		Says:         func(who string) string { return "You have " + who + "." },
		Instructions: func(string) string { return "This keeps notes." },
		Text:         func(error) string { return "safe words" },
		MaxBody:      1000,
		Tools: []Tool[string]{
			{Name: "look", ReadOnly: true, Input: map[string]any{"type": "object"}, Run: func(_ context.Context, who string, args json.RawMessage) (any, error) {
				return map[string]any{"who": who, "args": args}, nil
			}},
			{Name: "change", Input: map[string]any{"type": "object"}, Run: func(context.Context, string, json.RawMessage) (any, error) {
				return nil, errors.New("a private detail")
			}},
			{Name: "taken", Input: map[string]any{"type": "object"}, Run: func(context.Context, string, json.RawMessage) (any, error) {
				return map[string]string{"by": "someone"}, errors.New("a private detail")
			}},
		},
	}
}

func call(t *testing.T, body string, headers ...string) (int, map[string]any) {
	r := httptest.NewRequest("POST", "/mcp", strings.NewReader(body))
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	server(t).ServeHTTP(rec, r)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out) // nil when it is not JSON
	return rec.Code, out
}

func TestWhatCallersHaveAlwaysSent(t *testing.T) {
	as := func(who string) []string { return []string{"Authorization", "Bearer " + who} }
	for _, c := range []struct {
		what, body string
		headers    []string
		status     int
		has        string // somewhere in the answer
	}{
		{"no key", `{}`, nil, 401, "-32001"},
		{"a report key", `{}`, as("report"), 403, "sees nothing"},
		{"a key that can't be looked up", `{}`, as("broken"), 500, "could not be checked"},
		{"a tool with no arguments", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look"}}`, as("read"), 200, `"args":{}`},
		{"a tool with null arguments", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look","arguments":null}}`, as("read"), 200, `"args":{}`},
		{"a content type of its own", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, append(as("read"), "Content-Type", "text/plain"), 200, `"result":{}`},
		{"a tool it may not use", `{"jsonrpc":"2.0","id":"abc","method":"tools/call","params":{"name":"change"}}`, as("read"), 403, `"id":"abc"`},
		{"why it may not use it", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"change"}}`, as("read"), 403, "change needs WRITE access. You have read."},
		{"a tool nobody has", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nothing"}}`, as("write"), 200, "-32602"},
		{"a tool that fails", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"change"}}`, as("write"), 200, `"structuredContent":{"error":"safe words"}`},
		{"a tool that fails and says more", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"taken"}}`, as("write"), 200, `"structuredContent":{"by":"someone"}`},
		{"a handshake without params", `{"jsonrpc":"2.0","id":1,"method":"initialize"}`, as("read"), 200, `"instructions":"You have read.\n\nThis keeps notes."`},
		{"a notification", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, as("read"), 202, ""},
		{"something that isn't JSON", `hello`, as("read"), 400, ""},
		{"far too much", strings.Repeat(" ", 1001), as("read"), 413, "too large"},
	} {
		status, out := call(t, c.body, c.headers...)
		raw, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		if status != c.status || !strings.Contains(string(raw), c.has) {
			t.Errorf("%s: %d %s, want %d and %s", c.what, status, raw, c.status, c.has)
		}
		if strings.Contains(string(raw), "private") {
			t.Errorf("%s: a private detail got out: %s", c.what, raw)
		}
	}
}

func TestAKeyIsOfferedOnlyItsTools(t *testing.T) {
	for who, want := range map[string]int{"read": 1, "write": 3} {
		_, out := call(t, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, "Authorization", "Bearer "+who)
		result, _ := out["result"].(map[string]any)
		if tools, _ := result["tools"].([]any); len(tools) != want {
			t.Errorf("%s is offered %d tools, want %d", who, len(tools), want)
		}
	}
}

type withKey struct{ key, agent string }

func (k withKey) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+k.key)
	if k.agent != "" {
		r.Header.Set(access.AgentHeader, k.agent)
	}
	return http.DefaultTransport.RoundTrip(r)
}

// The official client connects as it would to anybody, handshake and all.
func TestTheOfficialClient(t *testing.T) {
	srv := httptest.NewServer(server(t))
	defer srv.Close()
	ctx := t.Context()
	c, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: srv.URL, HTTPClient: &http.Client{Transport: withKey{key: "read"}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	list, err := c.ListTools(ctx, nil)
	if err != nil || len(list.Tools) != 1 || !list.Tools[0].Annotations.ReadOnlyHint {
		t.Fatalf("tools %+v, %v", list, err)
	}
	out, err := c.CallTool(ctx, &mcp.CallToolParams{Name: "look", Arguments: map[string]any{"at": "it"}})
	if err != nil || out.IsError || len(out.Content) != 1 {
		t.Fatalf("look: %+v, %v", out, err)
	}
	out, err = c.CallTool(ctx, &mcp.CallToolParams{Name: "look", Arguments: map[string]any{"at": "a > b & <c>"}})
	if text, _ := out.Content[0].(*mcp.TextContent); err != nil || text == nil || text.Text != `{"args":{"at":"a > b & <c>"},"who":"read"}` {
		t.Errorf("what an agent reads: %+v, %v", out.Content[0], err)
	}
	if _, err := c.CallTool(ctx, &mcp.CallToolParams{Name: "change"}); err == nil {
		t.Error("a read key changed something")
	}
}

// The official client, with the key of all agents in its settings, and then with
// the id that registering gave it.
func TestAnAgentRegistersAndPutsItsIDInItsSettings(t *testing.T) {
	st := store(t)
	_, raw, err := st.AgentKey(access.Read, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(&Server[access.Key]{
		Name: "notes", Version: "1", Access: st, Who: func(r *http.Request) (access.Key, error) {
			k, err := st.Caller(r)
			if err == nil && !k.Sees() {
				t.Error("an agent that has not registered got as far as the app")
			}
			return k, err
		},
		May:  func(k access.Key, t Tool[access.Key]) bool { return t.ReadOnly || k.Changes() },
		Says: st.Says, Instructions: func(access.Key) string { return "This keeps notes." }, Text: error.Error,
		Tools: []Tool[access.Key]{{Name: "look", ReadOnly: true, Input: map[string]any{"type": "object"}, Run: func(_ context.Context, k access.Key, _ json.RawMessage) (any, error) {
			return map[string]string{"as": k.Holder}, nil
		}}},
	})
	defer srv.Close()
	connect := func(agent string) *mcp.ClientSession {
		c, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).Connect(t.Context(), &mcp.StreamableClientTransport{
			Endpoint: srv.URL, HTTPClient: &http.Client{Transport: withKey{raw, agent}},
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close() })
		return c
	}
	tools := func(c *mcp.ClientSession) (names []string) {
		list, err := c.ListTools(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range list.Tools {
			names = append(names, x.Name)
		}
		slices.Sort(names)
		return names
	}
	says := func(c *mcp.ClientSession, name string, args any) string {
		out, err := c.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			return err.Error()
		}
		text, _ := out.Content[0].(*mcp.TextContent)
		return text.Text
	}

	c := connect("")
	if told := c.InitializeResult().Instructions; !strings.Contains(told, "call the tool register") || strings.Contains(told, "keeps notes") {
		t.Errorf("it is told %q", told)
	}
	if got := tools(c); !slices.Equal(got, []string{"register"}) {
		t.Errorf("it is offered %v", got)
	}
	if got := says(c, "register", nil); !strings.Contains(got, `"known_apps":[]`) {
		t.Errorf("looking first: %s", got)
	}
	if got := says(c, "register", map[string]any{"apps": "shop, mail", "agent": "a", "runs_in": "b"}); !strings.Contains(got, "apps must be a list") {
		t.Errorf("wrongly: %s", got)
	}
	if got := says(c, "register", map[string]any{"apps": []any{map[string]string{"name": "Shop"}}, "agent": "a", "runs_in": "b"}); !strings.Contains(got, "needs WRITE access. You have READ access to Notes.") {
		t.Errorf("for an app that isn't there: %s", got)
	}
	if _, err := st.AddProject("shop", "Shop"); err != nil {
		t.Fatal(err)
	}
	who := map[string]any{"apps": []any{map[string]string{"name": "Shop"}}, "agent": "shop-builder", "runs_in": "Codex, the laptop"}
	var me struct{ Agent, Says, Next string }
	if got := says(c, "register", who); json.Unmarshal([]byte(got), &me) != nil || !strings.Contains(me.Says, "as shop-builder, for Shop.") || !strings.Contains(me.Next, "Agent-Id: "+me.Agent) {
		t.Errorf("registering: %s", got)
	}
	c = connect(me.Agent)
	if told := c.InitializeResult().Instructions; !strings.HasPrefix(told, "You have READ access to Notes, as shop-builder") || !strings.HasSuffix(told, "This keeps notes.") {
		t.Errorf("then it is told %q", told)
	}
	if got := tools(c); !slices.Equal(got, []string{"look", "register"}) {
		t.Errorf("then it is offered %v", got)
	}
	if got := says(c, "look", nil); got != `{"as":"shop-builder"}` {
		t.Errorf("and calls as %s", got)
	}

	says(connect(""), "register", who) // somebody set it up again without the id
	if all, err := st.Agents(); err != nil || len(all) != 1 {
		t.Errorf("the owner is shown %+v, %v", all, err)
	}
	if status, out := at(t, srv.URL, raw, `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"look"}}`); status != 403 || !strings.Contains(out, "PUT /v1/me") || !strings.Contains(out, `"id":7`) {
		t.Errorf("a call before registering: %d %s", status, out)
	}

	// Where the protocol has sessions, one that can set no header is known by its.
	const look = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"look"}}`
	const signUp = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"register","arguments":{"apps":["shop"],"agent":"shop-builder","runs_in":"Codex, the laptop"}}}`
	_, one := at(t, srv.URL, raw, `{"jsonrpc":"2.0","id":1,"method":"initialize"}`)
	_, two := at(t, srv.URL, raw, `{"jsonrpc":"2.0","id":1,"method":"initialize"}`)
	if one == "" || one == two {
		t.Errorf("two connections are called %q and %q", one, two)
	}
	at(t, srv.URL, raw, signUp, one)
	if status, out := at(t, srv.URL, raw, look, one); status != 200 || !strings.Contains(out, "shop-builder") {
		t.Errorf("in its session: %d %s", status, out)
	}
	if status, out := at(t, srv.URL, raw, look, two); status != 403 {
		t.Errorf("in another: %d %s", status, out)
	}

	// The owner gives it the write key. Its settings still have the id from before.
	_, write, err := st.AgentKey(access.Write, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	old := me.Agent
	_, three := at(t, srv.URL, write+" "+old, `{"jsonrpc":"2.0","id":1,"method":"initialize"}`)
	if status, out := at(t, srv.URL, write+" "+old, look, three); status != 403 || !strings.Contains(out, "The Agent-Id you send is not one of this key's") {
		t.Errorf("with the write key and the id from the read key: %d %s", status, out)
	}
	at(t, srv.URL, write+" "+old, signUp, three)
	if status, out := at(t, srv.URL, write+" "+old, look, three); status != 200 || !strings.Contains(out, "shop-builder") {
		t.Errorf("when it has registered in its session, with the id from the read key: %d %s", status, out)
	}
	// The newest protocol has no sessions. There it is told what to put right.
	read := raw
	raw = write
	c = connect(old)
	if told := c.InitializeResult().Instructions; !strings.Contains(told, "put that in its place in the settings") {
		t.Errorf("with the write key and the id from the read key it is told %q", told)
	}
	if got := says(c, "register", who); json.Unmarshal([]byte(got), &me) != nil || me.Agent == old || !strings.Contains(me.Next, "Agent-Id: "+me.Agent) {
		t.Errorf("registering with the write key: %s", got)
	}
	if got := says(connect(me.Agent), "look", nil); got != `{"as":"shop-builder"}` {
		t.Errorf("with the id it was given: %s", got)
	}
	raw = read

	// The owner makes a new key. One call with the old one is one try.
	if _, _, err := st.NewAgentKey(access.Read, true, "Owner"); err != nil {
		t.Fatal(err)
	}
	if status, out := at(t, srv.URL, raw, look, one); status != 401 || !strings.Contains(out, "The owner replaced this key on") {
		t.Errorf("with the old key: %d %s", status, out)
	}
	if all, err := st.Agents(); err != nil || !slices.ContainsFunc(all, func(a access.Agent) bool { return a.ID == old && a.Tried == 1 }) {
		t.Errorf("the owner is shown %+v, %v", all, err)
	}
}

// at sends one request. An agent's id may stand behind the key.
func at(t *testing.T, url, key, body string, session ...string) (int, string) {
	t.Helper()
	key, agent, _ := strings.Cut(key, " ")
	r, err := http.NewRequest("POST", url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range session {
		r.Header.Set(sessionHeader, s)
	}
	resp, err := (&http.Client{Transport: withKey{key, agent}}).Do(r)
	if err != nil {
		t.Fatal(err)
	}
	if session == nil && strings.Contains(body, "initialize") {
		return resp.StatusCode, resp.Header.Get(sessionHeader)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, string(raw)
}

func TestRegisterWithoutHTTPServer(t *testing.T) {
	tool := RegisterTool()
	schema, err := json.Marshal(tool.InputSchema)
	if err != nil || tool.Name != "register" || !tool.Annotations.IdempotentHint || !strings.Contains(string(schema), `"apps"`) {
		t.Fatalf("register definition: %+v, %v", tool, err)
	}
	st := store(t)
	k, raw, err := st.AgentKey(access.Read, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	const session = "test-session"
	call := func(key access.Key, args string, failed bool, want string) {
		t.Helper()
		got, err := CallRegister(st, key, session, json.RawMessage(args))
		if err != nil {
			t.Fatal(err)
		}
		text := got.Content[0].(*mcp.TextContent).Text
		if got.IsError != failed || !strings.Contains(text, want) || text != string(got.StructuredContent.(json.RawMessage)) || strings.Contains(text, raw) {
			t.Fatalf("unexpected register result: %s (error: %t)", text, got.IsError)
		}
	}
	call(access.Key{Access: access.Owner}, "", true, `"error"`)
	call(k, "", false, `"known_apps":[]`)
	call(k, `{"agent":42}`, true, "send text")
	const args = `{"apps":[{"name":"Shop"}],"agent":"reader","runs_in":"terminal"}`
	call(k, args, true, "needs WRITE access")
	if _, err := st.AddProject("shop", "Shop"); err != nil {
		t.Fatal(err)
	}
	call(k, args, false, `"agent":"agent_`)
	r := httptest.NewRequest("POST", "/mcp", nil)
	r.Header.Set("Authorization", "Bearer "+raw)
	r.Header.Set(sessionHeader, session)
	if who, err := st.Caller(r); err != nil || who.Holder != "reader" || !slices.Equal(who.Apps, []string{"shop"}) {
		t.Fatalf("session: %+v, %v", who, err)
	}
	if _, _, err := st.NewAgentKey(access.Read, true, "Owner"); err != nil {
		t.Fatal(err)
	}
	call(k, args, true, `"error"`)
}
