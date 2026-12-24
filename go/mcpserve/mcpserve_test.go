package mcpserve

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/wolfyy970/companion-kit/go/access"
)

func server() *Server[string] {
	return &Server[string]{
		Name: "notes", Version: "1",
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

func call(body string, headers ...string) (int, map[string]any) {
	r := httptest.NewRequest("POST", "/mcp", strings.NewReader(body))
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	server().ServeHTTP(rec, r)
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
		status, out := call(c.body, c.headers...)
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
		_, out := call(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, "Authorization", "Bearer "+who)
		result, _ := out["result"].(map[string]any)
		if tools, _ := result["tools"].([]any); len(tools) != want {
			t.Errorf("%s is offered %d tools, want %d", who, len(tools), want)
		}
	}
}

type withKey struct{ key string }

func (k withKey) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+k.key)
	return http.DefaultTransport.RoundTrip(r)
}

// The official client connects as it would to anybody, handshake and all.
func TestTheOfficialClient(t *testing.T) {
	srv := httptest.NewServer(server())
	defer srv.Close()
	ctx := t.Context()
	c, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: srv.URL, HTTPClient: &http.Client{Transport: withKey{"read"}},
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
